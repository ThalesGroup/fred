"""Launch a dedicated local Swift evaluation pod for one model alias."""

import argparse
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn
import yaml
from dotenv import dotenv_values

from .models import AGENTS, MODELS, catalog_for, connection_for
from .tracing import settings_for_run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=MODELS, required=True)
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    settings = settings_for_run(None) or os.environ
    port = args.port or int(settings.get("FRED_EVAL_POD_PORT", "8000"))
    catalog = catalog_for(args.model)
    variable = connection_for(args.model)["api_key_env"]
    credentials = Path.home() / ".config/fred/credentials.env"
    key = dotenv_values(credentials, interpolate=False).get(variable)
    if not key or not key.strip():
        parser.error(f"Set {variable} in {credentials}")

    os.chdir(AGENTS)
    with TemporaryDirectory(prefix="eval-pod-") as directory:
        path = Path(directory) / "models.yaml"
        path.write_text(yaml.safe_dump(catalog))
        os.environ.update(
            FRED_MODELS_CATALOG_FILE=str(path),
            FRED_EVAL_MODE="true",
            OPENAI_API_KEY=key.strip(),
        )
        os.environ.setdefault("CONFIG_FILE", "./config/configuration_prod.yaml")
        uvicorn.run("fred_agents.main:app", host="127.0.0.1", port=port)


if __name__ == "__main__":
    main()
