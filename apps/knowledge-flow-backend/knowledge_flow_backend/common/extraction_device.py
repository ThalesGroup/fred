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

import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)


def require_extraction_cuda(probe_model: Path | None = None) -> None:
    """Load CUDA dependencies in this process and require a working device."""
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("The remote extractor requires a working CUDA device")
    # Load PyTorch's CUDA libraries before ONNX Runtime imports its bindings.
    import onnxruntime

    if "CUDAExecutionProvider" not in onnxruntime.get_available_providers():
        raise RuntimeError("The remote extractor requires the ONNX Runtime CUDA provider")
    onnxruntime.preload_dlls()
    torch.empty(1, device="cuda")
    if probe_model is not None:
        session = onnxruntime.InferenceSession(str(probe_model), providers=["CUDAExecutionProvider"])
        if "CUDAExecutionProvider" not in session.get_providers():
            raise RuntimeError("The PDF OCR model could not start a CUDA session")
    os.environ["DOCLING_DEVICE"] = "cuda"
    logger.info("Remote extraction CUDA device: %s", torch.cuda.get_device_name())
