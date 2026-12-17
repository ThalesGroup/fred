"""Resolve a runner alias to a single-profile Swift evaluation catalog."""

import hashlib
import json
from datetime import datetime, timezone
from math import isfinite
from pathlib import Path

import httpx
import yaml
from dotenv import dotenv_values

from .cost import standard_rates

EVALS = Path(__file__).resolve().parents[1]
AGENTS = EVALS.parents[1] / "apps/fred-agents"
MODEL_FILE = EVALS / "models.yaml"
CONFIG = yaml.safe_load(MODEL_FILE.read_text())
MODELS = CONFIG["models"]


def connection_for(alias):
    connection = CONFIG["connections"][MODELS[alias]["connection"]]
    url = httpx.URL(connection.get("base_url") or "")
    if (
        url.scheme not in {"https", "http"}
        or not url.host
        or url.userinfo
        or url.query
        or url.fragment
        or "%" in url.host
    ):
        raise ValueError(f"Invalid base_url for {alias}")
    return connection


def provider_key(alias, parser):
    variable = connection_for(alias)["api_key_env"]
    credentials = Path.home() / ".config/fred/credentials.env"
    key = dotenv_values(credentials, interpolate=False).get(variable)
    if not key or not key.strip():
        parser.error(f"Set {variable} in {credentials}")

    return key.strip()


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def matches_model(expected, observed):
    # Swift can concatenate identical model IDs from two streaming chunks.
    return observed in (expected, expected * 2) or observed.startswith(expected + "-")


def _validate_rates(rates, alias):
    if (
        not isinstance(rates, dict)
        or not {"input", "read", "output"} <= rates.keys()
        or any(
            type(v) not in (int, float) or not isfinite(v) or v < 0
            for v in rates.values()
        )
    ):
        raise ValueError(f"Invalid pricing for {alias}")


def run_snapshot(alias, catalog):
    """Fetch the pinned endpoint once, before the matrix starts. No credentials."""
    model = catalog["profiles"][0]["model"]["name"]
    spec = MODELS[alias]
    base = connection_for(alias)["base_url"]
    endpoint = spec.get("endpoint")
    snapshot = dict(
        catalog_sha256=fingerprint(catalog),
        base_url=base,
        endpoint=endpoint,
        connection=spec["connection"],
        expected_model=model,
        allow_fallbacks=False if endpoint else None,
    )
    if base.rstrip("/") == "https://openrouter.ai/api/v1" and endpoint:
        url = f"https://openrouter.ai/api/v1/models/{model}/endpoints"
        data = httpx.get(url, timeout=20).raise_for_status().json()["data"]
        selected = [e for e in data["endpoints"] if e.get("tag") == endpoint]
        if len(selected) != 1:
            raise ValueError(
                f"Cannot identify OpenRouter endpoint {endpoint} for {model}"
            )
        entry = selected[0]
        price = entry["pricing"]
        read = price.get("input_cache_read")
        rates = dict(
            input=float(price["prompt"]) * 1e6,
            read=float(price["prompt"] if read is None else read) * 1e6,
            output=float(price["completion"]) * 1e6,
        )
        snapshot.update(
            pricing_source=url,
            max_completion_tokens=entry.get("max_completion_tokens"),
            context_length=entry.get("context_length"),
        )
    else:
        rates = spec.get("pricing") or standard_rates(model)
        snapshot["pricing_source"] = (
            "models.yaml" if "pricing" in spec else "runner.cost" if rates else None
        )
    if rates is not None:
        _validate_rates(rates, alias)
        snapshot["pricing"] = rates
        snapshot["pricing_recorded_at"] = datetime.now(timezone.utc).isoformat()
    return snapshot


def catalog_for(alias):
    entry = MODELS[alias]
    if bool(entry.get("profile")) == bool(entry.get("model")):
        raise ValueError(f"Set exactly one of profile or model for {alias}")
    if "pricing" in entry:
        _validate_rates(entry["pricing"], alias)
    source = yaml.safe_load((AGENTS / "config/models_catalog.yaml").read_text())
    if "profile" in entry:
        profiles = {p["profile_id"]: p for p in source["profiles"]}
        profile = profiles[entry["profile"]]
    else:
        profile = dict(
            profile_id=f"chat.eval.{alias}",
            capability="chat",
            model=dict(provider="openai", name=entry["model"], settings={}),
        )
    model = profile["model"]
    settings = model.setdefault("settings", {})
    connection = connection_for(alias)
    url = connection["base_url"]
    if (
        model["provider"] != "openai"
        or settings.get("base_url", url) != url
        or {"api_key", "openai_api_key", "openai_api_base"} & settings.keys()
    ):
        raise ValueError(f"Incompatible connection for {alias}")
    settings["base_url"] = url
    if "idle_timeout_s" in connection:
        timeout = connection["idle_timeout_s"]
        settings.setdefault("timeout", {})["read"] = timeout
        settings["stream_chunk_timeout"] = timeout
    if "endpoint" in entry:
        if not isinstance(entry["endpoint"], str) or not entry["endpoint"].strip():
            raise ValueError(f"Missing endpoint for {alias}")
        settings.setdefault("extra_body", {})["provider"] = dict(
            only=[entry["endpoint"]], allow_fallbacks=False
        )
    return dict(
        version=source["version"],
        common_model_settings=source["common_model_settings"],
        default_profile_by_capability={"chat": profile["profile_id"]},
        profiles=[profile],
    )
