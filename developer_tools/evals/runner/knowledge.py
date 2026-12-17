"""Start the isolated evaluation Knowledge Flow API with the selected chat model."""

import argparse
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import uvicorn
import yaml

from .models import AGENTS, MODELS, catalog_for, fingerprint, provider_key

KNOWLEDGE = AGENTS.parent / "knowledge-flow-backend"
CHECK = "/eval/extraction-model"


def _merge(defaults, overrides):
    # Match Swift's nested profile overrides without importing the agent runtime.
    merged = dict(defaults)
    for name, value in overrides.items():
        if isinstance(value, dict) and isinstance(merged.get(name), dict):
            value = _merge(merged[name], value)
        merged[name] = value
    return merged


def extraction_model(catalog):
    # Knowledge Flow invokes the model directly, outside Swift's stream middleware.
    (profile,) = catalog["profiles"]
    model = profile["model"]
    settings = _merge(catalog["common_model_settings"], model["settings"])
    settings.pop("stream_chunk_timeout", None)
    return {**model, "settings": settings}


def verify_extraction(url, catalog):
    expected = fingerprint(extraction_model(catalog))
    response = httpx.get(url.rstrip("/") + CHECK, timeout=10, trust_env=False)
    if response.status_code != 200 or response.json() != expected:
        raise ValueError("Start make knowledge with the same MODEL as the eval pod")
    return expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=MODELS, required=True)
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    model = extraction_model(catalog_for(args.model))
    os.environ["KNOWLEDGE_FLOW_CHAT_API_KEY"] = provider_key(args.model, parser)
    os.chdir(KNOWLEDGE)
    sys.path.insert(0, str(KNOWLEDGE))
    source = Path(os.environ.get("CONFIG_FILE", "config/configuration_prod.yaml"))
    config = yaml.safe_load(source.read_text())
    config["chat_model"] = model
    with TemporaryDirectory(prefix="eval-knowledge-") as directory:
        path = Path(directory) / "configuration.yaml"
        path.write_text(yaml.safe_dump(config))
        os.environ["CONFIG_FILE"] = str(path)
        from knowledge_flow_backend.application_context import ApplicationContext
        from knowledge_flow_backend.main import create_app

        app = create_app()
        active = ApplicationContext.get_instance().configuration

        @app.get(active.app.base_url.rstrip("/") + CHECK, include_in_schema=False)
        def model_digest():
            return fingerprint(active.chat_model.model_dump())

        uvicorn.run(app, host="127.0.0.1", port=args.port or active.app.port)


if __name__ == "__main__":
    main()
