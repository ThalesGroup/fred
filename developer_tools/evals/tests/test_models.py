import os
import sys
from pathlib import Path

import httpx
import pytest
import yaml
from fred_runtime.model_routing.catalog import load_model_catalog
from runner import knowledge, models, pod
from runner.cost import cost


def test_stream_identity_allows_exact_duplicate_but_rejects_mixed_models():
    name = "google/gemma-4-26b-a4b-it"
    assert models.matches_model(name, name)
    assert models.matches_model(name, name + name)
    assert models.matches_model(name, name + "-20261217")
    assert not models.matches_model(name, name + "qwen/qwen3.8-27b")
    assert not models.matches_model(name, "")


def test_pod_isolates_the_selected_key_and_route(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("OPENAI_API_KEY", "existing")
    monkeypatch.setenv("FRED_EVAL_POD_PORT", "18000")
    monkeypatch.chdir(tmp_path)
    credentials = tmp_path / ".config/fred/credentials.env"
    credentials.parent.mkdir(parents=True)
    credentials.write_text(
        "OPENROUTER_API_KEY=selected-value\nOPENAI_API_KEY=other-value\n"
    )
    monkeypatch.setattr(sys, "argv", ["pod", "--model", "qwen-or"])

    def serve(app, *, host, port):
        assert host == "127.0.0.1"
        assert port == 18000
        assert os.environ["OPENAI_API_KEY"] == "selected-value"
        path = Path(os.environ["FRED_MODELS_CATALOG_FILE"])
        assert "selected-value" not in path.read_text()
        assert "other-value" not in path.read_text()
        catalog = load_model_catalog(path)
        assert not catalog.discovery
        (profile,) = catalog.to_policy().profiles
        assert profile.model.name == "qwen/qwen3.8-27b"
        assert profile.model.settings["base_url"] == "https://openrouter.ai/api/v1"
        assert profile.model.settings["timeout"]["read"] == 1200
        assert profile.model.settings["stream_chunk_timeout"] == 1200
        assert profile.model.settings["extra_body"]["provider"] == {
            "only": ["near-ai/fp8"],
            "allow_fallbacks": False,
        }

    monkeypatch.setenv("CONFIG_FILE", "./config/configuration_prod.yaml")
    monkeypatch.setattr(
        knowledge.httpx,
        "get",
        lambda *a, **kw: httpx.Response(
            200,
            json=models.fingerprint(
                knowledge.extraction_model(models.catalog_for("qwen-or"))
            ),
        ),
    )
    monkeypatch.setattr(pod.uvicorn, "run", serve)
    with monkeypatch.context() as context:
        context.setattr(pod.os, "environ", os.environ.copy())
        pod.main()


@pytest.mark.parametrize("url", [None, "", "openrouter.ai", "https://key@host/api"])
def test_invalid_destination_fails_before_client_defaults(monkeypatch, url):
    monkeypatch.setitem(models.CONFIG["connections"]["openrouter"], "base_url", url)
    with pytest.raises(ValueError, match="base_url"):
        models.catalog_for("qwen-or")


def test_missing_provider_credential_never_reuses_openai(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("OPENAI_API_KEY", "existing")
    monkeypatch.setattr(sys, "argv", ["pod", "--model", "gemma-or"])
    with pytest.raises(SystemExit, match="2"):
        pod.main()


def test_existing_profiles_and_custom_model(monkeypatch):
    assert (
        models.catalog_for("small")["profiles"][0]["profile_id"] == "chat.mistral.small"
    )
    assert models.catalog_for("sol")["profiles"][0]["model"]["settings"][
        "use_responses_api"
    ]
    entry = yaml.safe_load("connection: mistral\nmodel: another-model")
    monkeypatch.setitem(models.MODELS, "another", entry)
    (profile,) = models.catalog_for("another")["profiles"]
    assert profile["profile_id"] == "chat.eval.another"
    assert profile["model"]["name"] == "another-model"
    assert "extra_body" not in profile["model"]["settings"]
    entry["pricing"] = {"input": 1}
    with pytest.raises(ValueError, match="pricing"):
        models.catalog_for("another")


def test_saved_rates_take_precedence_over_legacy_rates():
    usage = dict(input_tokens=100, cache_read_tokens=20, output_tokens=10)
    rates = dict(input=1, read=0.1, output=2)
    assert cost("gpt-6.2-sol", usage, rates=rates) == pytest.approx(102e-6)
    assert cost("gpt-6.2-sol", usage) == cost("Sol", usage)


def test_snapshot_selects_current_endpoint_and_preserves_rates(monkeypatch):
    alias = "qwen-deepinfra"
    catalog = models.catalog_for(alias)
    price = dict(
        prompt="0.00000015", input_cache_read="0.0000000375", completion="0.000001875"
    )
    entries = [
        dict(tag="near-ai/fp8", pricing={}),
        dict(tag="deepinfra/fp8", pricing=price, max_completion_tokens=235929),
    ]

    def get(url, **opts):
        assert url == "https://openrouter.ai/api/v1/models/qwen/qwen3.8-27b/endpoints"
        return models.httpx.Response(
            200,
            json={"data": {"endpoints": entries}},
            request=models.httpx.Request("GET", url),
        )

    monkeypatch.setattr(models.httpx, "get", get)
    snapshot = models.run_snapshot(alias, catalog)
    assert snapshot["pricing"] == pytest.approx(
        dict(input=0.15, read=0.0375, output=1.875)
    )
    assert snapshot["pricing_recorded_at"]
    assert snapshot["max_completion_tokens"] == 235929
    assert snapshot["endpoint"] == "deepinfra/fp8"
    assert snapshot["allow_fallbacks"] is False
    price["prompt"] = "0.0000002"
    assert models.run_snapshot(alias, catalog)["pricing"]["input"] == pytest.approx(0.2)
    assert snapshot["pricing"]["input"] == pytest.approx(0.15)
    entries.pop()
    with pytest.raises(ValueError, match="endpoint"):
        models.run_snapshot(alias, catalog)


def test_direct_profile_snapshot_is_offline_and_respects_override(monkeypatch):
    catalog = models.catalog_for("small")
    assert models.run_snapshot("small", catalog)["pricing"]["input"] == 0.15
    override = dict(input=3, read=1, output=5)
    monkeypatch.setitem(models.MODELS["small"], "pricing", override)
    assert models.run_snapshot("small", catalog)["pricing"] == override


def test_extraction_rejects_another_endpoint_or_stock_service(monkeypatch):
    catalog = models.catalog_for("qwen-deepinfra")
    timeout = knowledge.extraction_model(catalog)["settings"]["timeout"]
    assert timeout == {**catalog["common_model_settings"]["timeout"], "read": 1200}
    other = knowledge.extraction_model(models.catalog_for("qwen-or"))
    for response in (
        httpx.Response(404),
        httpx.Response(200, json=models.fingerprint(other)),
    ):
        monkeypatch.setattr(knowledge.httpx, "get", lambda *a, **kw: response)
        with pytest.raises(ValueError, match="make knowledge"):
            knowledge.verify_extraction(
                "http://localhost:8111/knowledge-flow/v1", catalog
            )


def test_knowledge_uses_same_profile_and_preserves_embedding_key(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from fastapi import FastAPI
    from fred_core.common import ModelConfiguration

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("OPENAI_API_KEY", "embedding-key")
    monkeypatch.setenv("KNOWLEDGE_FLOW_CHAT_API_KEY", "previous")
    monkeypatch.delenv("CONFIG_FILE", raising=False)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(sys, "path", sys.path.copy())
    monkeypatch.setattr(sys, "argv", ["knowledge", "--model", "deepseek-or"])
    credentials = tmp_path / ".config/fred/credentials.env"
    credentials.parent.mkdir(parents=True)
    credentials.write_text("OPENROUTER_API_KEY=selected-value")
    active = SimpleNamespace(
        app=SimpleNamespace(base_url="/knowledge-flow/v1", port=8111)
    )
    context = SimpleNamespace(
        get_instance=lambda: SimpleNamespace(configuration=active)
    )

    def create():
        path = Path(os.environ["CONFIG_FILE"])
        assert "selected-value" not in path.read_text()
        cfg = yaml.safe_load(path.read_text())
        assert cfg["embedding_model"]["name"] == "mistral-embed"
        active.chat_model = ModelConfiguration.model_validate(cfg["chat_model"])
        return FastAPI()

    def serve(app, *, host, port):
        assert (host, port) == ("127.0.0.1", 8111)
        assert os.environ["OPENAI_API_KEY"] == "embedding-key"
        assert os.environ["KNOWLEDGE_FLOW_CHAT_API_KEY"] == "selected-value"
        target = models.catalog_for("deepseek-or")["profiles"][0]["model"]
        assert active.chat_model.name == target["name"]
        assert (
            active.chat_model.settings["extra_body"] == target["settings"]["extra_body"]
        )
        route = next(
            r for r in app.routes if r.path == active.app.base_url + knowledge.CHECK
        )
        assert route.endpoint() == models.fingerprint(
            knowledge.extraction_model(models.catalog_for("deepseek-or"))
        )

    monkeypatch.setitem(
        sys.modules,
        "knowledge_flow_backend.application_context",
        SimpleNamespace(ApplicationContext=context),
    )
    monkeypatch.setitem(
        sys.modules, "knowledge_flow_backend.main", SimpleNamespace(create_app=create)
    )
    monkeypatch.setattr(knowledge.uvicorn, "run", serve)
    monkeypatch.setattr(knowledge.os, "environ", os.environ.copy())
    knowledge.main()
