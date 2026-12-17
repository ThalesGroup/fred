"""Resolve a runner alias to a single-profile Swift evaluation catalog."""

from math import isfinite
from pathlib import Path

import httpx
import yaml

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


def matches_model(expected, observed):
    # Swift can concatenate identical model IDs from two streaming chunks.
    return observed in (expected, expected * 2) or observed.startswith(expected + "-")


def catalog_for(alias):
    entry = MODELS[alias]
    if bool(entry.get("profile")) == bool(entry.get("model")):
        raise ValueError(f"Set exactly one of profile or model for {alias}")
    if "pricing" in entry:
        rates = entry["pricing"]
        if not {"input", "read", "output"} <= rates.keys() or any(
            type(v) not in (int, float) or not isfinite(v) or v < 0
            for v in rates.values()
        ):
            raise ValueError(f"Invalid pricing for {alias}")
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
