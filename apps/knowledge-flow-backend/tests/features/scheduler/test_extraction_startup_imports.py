# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""The extraction child pays its imports on every document, so its startup must
not pull heavy libraries it may never use. A fresh interpreter is required: the
test process itself has long imported all of them.
"""

from __future__ import annotations

import json
import os
import pathlib
import subprocess  # nosec B404: only starts the test's own interpreter
import sys

# Each costs seconds to import; they load when the processor that needs them runs.
HEAVY_MODULES = ("torch", "transformers", "sentence_transformers", "langchain_text_splitters", "paddleocr", "docling")

_CHILD_STARTUP = """
import json, sys
from knowledge_flow_backend.application_context import ApplicationContext
from knowledge_flow_backend.common.config_loader import load_configuration
from knowledge_flow_backend.common.structures import InMemoryVectorStorage
from knowledge_flow_backend.core.processing_pipeline_manager import ProcessingPipelineManager

# The vector store is irrelevant here, and chroma is an optional extra CI also runs without.
config = load_configuration()
config.storage.vector_store = InMemoryVectorStorage(type="in_memory")
ApplicationContext(config)
ProcessingPipelineManager.create_with_default(ApplicationContext.get_instance(), include_output=False)
print(json.dumps(sorted(m for m in sys.modules if m.split(".")[0] in {heavy})))
"""


def test_extraction_child_startup_imports_no_heavy_library():
    backend_root = pathlib.Path(__file__).resolve().parents[3]
    env = {**os.environ, "PYTHONPATH": str(backend_root), "CONFIG_FILE": str(backend_root / "config" / "configuration_test.yaml")}

    result = subprocess.run(  # nosec B603: fixed interpreter and script
        [sys.executable, "-c", _CHILD_STARTUP.format(heavy=set(HEAVY_MODULES))],
        cwd=backend_root,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    loaded = json.loads(result.stdout.strip().splitlines()[-1])
    assert loaded == [], f"extraction startup imported heavy modules: {loaded}"
