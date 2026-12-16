"""Worker imports and schema must be independent of the HTTP application."""

import subprocess
import sys


def test_worker_import_without_api():
    subprocess.run(
        [
            sys.executable,
            "-I",
            "-c",
            """
import sys
from importlib.abc import MetaPathFinder
class Boundary(MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] == 'knowledge_flow_backend':
            raise AssertionError(f'Worker crossed API boundary: {fullname}')
sys.meta_path.insert(0, Boundary())
from knowledge_flow_worker.main import main
from knowledge_flow_worker.common.structures import Configuration, IngestionWorkerRole
assert callable(main)
assert 'security' not in Configuration.model_json_schema()['properties']
assert {r.value for r in IngestionWorkerRole} == {'common', 'extraction-fast', 'extraction-medium', 'extraction-rich'}
""",
        ],
        check=True,
    )


def test_ocr_dependencies_share_one_opencv_provider(monkeypatch):
    monkeypatch.setenv("HF_HUB_OFFLINE", "1")
    monkeypatch.setenv("TRANSFORMERS_OFFLINE", "1")
    monkeypatch.setenv("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
    subprocess.run(
        [
            sys.executable,
            "-I",
            "-c",
            """
import sys
from importlib.metadata import distributions

def deny_network(event, args):
    if event == 'socket.connect':
        raise AssertionError('OCR import must not connect to a model source')

sys.addaudithook(deny_network)
providers = {dist.metadata['Name'] for dist in distributions()
             if dist.metadata['Name'].lower().startswith('opencv-')}
assert providers == {'opencv-contrib-python'}, providers

import cv2
import numpy as np
from docling.models.utils.hf_model_download import download_hf_model
from docling.utils.model_downloader import download_models
from paddlex.inference.models.utils.model_config import load_model_config
from paddlex.inference.utils.official_models import official_models
from paddleocr import PaddleOCR
from rapidocr import RapidOCR
from paddlex.utils.deps import is_dep_available

assert is_dep_available('opencv-contrib-python')
image = np.zeros((4, 4, 3), dtype=np.uint8)
assert cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).shape == (4, 4)
assert cv2.resize(image, (2, 2)).shape == (2, 2, 3)
""",
        ],
        check=True,
    )
