"""Launch a dedicated local Swift evaluation pod for one model alias."""

import argparse
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn
import yaml

from .knowledge import verify_extraction
from .models import AGENTS, MODELS, catalog_for, provider_key
from .tracing import settings_for_run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=MODELS, required=True)
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    settings = settings_for_run(None) or os.environ
    port = args.port or int(settings.get("FRED_EVAL_POD_PORT", "8000"))
    catalog = catalog_for(args.model)
    key = provider_key(args.model, parser)
    os.chdir(AGENTS)
    config = Path(
        os.environ.setdefault("CONFIG_FILE", "./config/configuration_prod.yaml")
    )
    verify_extraction(
        yaml.safe_load(config.read_text())["ai"]["knowledge_flow_url"], catalog
    )
    with TemporaryDirectory(prefix="eval-pod-") as directory:
        path = Path(directory) / "models.yaml"
        path.write_text(yaml.safe_dump(catalog))
        os.environ.update(
            FRED_MODELS_CATALOG_FILE=str(path),
            FRED_EVAL_MODE="true",
            OPENAI_API_KEY=key,
        )
        uvicorn.run("fred_agents.main:app", host="127.0.0.1", port=port)


if __name__ == "__main__":
    main()
