# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Exercise the real extraction child without inheriting pytest's imported models."""

import json
import os
import subprocess  # nosec B404: starts only this environment's Python interpreter
import sys
from dataclasses import asdict
from pathlib import Path

import pytest
import yaml

from knowledge_flow_worker.features.manager_processing.contracts import StageModels
from knowledge_flow_worker.features.scheduler.extraction_process import ExtractionRequest

_CHILD = """
import json, os, sys
from pytest_socket import disable_socket

disable_socket()
heavy = {"torch", "transformers", "sentence_transformers", "langchain_text_splitters", "paddleocr", "docling"}
from knowledge_flow_worker.features.scheduler.extraction_process import ExtractionRequest, _child_main

class ResultPipe:
    def send(self, outcome):
        print(json.dumps({"outcome": outcome,
            "loaded": sorted({m.split(".")[0] for m in sys.modules if m.split(".")[0] in heavy})}), flush=True)
    def close(self):
        pass

_child_main(ExtractionRequest(**json.load(sys.stdin)), ResultPipe(), os.getppid())
"""


@pytest.mark.parametrize("profile", ["fast", "medium", "rich"])
def test_extraction_child_uses_configured_processors_without_heavy_imports(tmp_path, descriptor, profile):
    worker_root = Path(__file__).resolve().parents[3]
    config = yaml.safe_load((worker_root / "config/configuration_worker.yaml").read_text())
    config["inference_credentials"] = []
    config["observability"] = {"kpi": {"opensearch": {"enabled": False}}}
    config_path = tmp_path / "configuration.yaml"
    config_path.write_text(yaml.safe_dump(config))
    policy = config["processing"]["profiles"][profile]
    descriptor = descriptor.model_copy(
        update={
            "work": descriptor.work.model_copy(update={"profile": profile}),
            "stage": "extraction",
            "profile_settings": policy,
            "models": StageModels(embedding=None, vision=None),
        }
    )
    output = tmp_path / "output"
    output.mkdir()
    (output / "policy.json").write_text(json.dumps(policy))
    source = tmp_path / "test.txt"
    source.write_text("A text document needs no OCR, PDF converter or text splitter.\n")
    request = ExtractionRequest(
        input_path=str(source),
        output_dir=str(output),
        metadata_json=json.dumps({"identity": {"document_uid": str(descriptor.work.document_id), "document_name": source.name}, "source": {"source_type": "push"}}),
        manager_job_json=descriptor.model_dump_json(),
        profile=profile,
        config_file=str(config_path),
    )
    result = subprocess.run(  # nosec B603: fixed interpreter and local script, no shell
        [sys.executable, "-c", _CHILD],
        input=json.dumps(asdict(request)),
        cwd=worker_root,
        env={
            **os.environ,
            "ENV_FILE": str(tmp_path / "absent.env"),
            "MANAGER_DERIVED_ACCESS_KEY": "test",
            "MANAGER_DERIVED_SECRET_KEY": "test",  # pragma: allowlist secret
            "HF_HUB_OFFLINE": "1",
            "PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK": "True",
        },
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, (result.stdout, result.stderr)
    report = json.loads(result.stdout.strip().splitlines()[-1])
    assert report == {"outcome": {"error": None, "permanent": False}, "loaded": []}
    assert (output / "output.md").read_text() == source.read_text()
