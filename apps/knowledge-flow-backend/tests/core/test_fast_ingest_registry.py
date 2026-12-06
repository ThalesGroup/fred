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

import asyncio
import threading
from pathlib import Path

import pytest

from knowledge_flow_backend.core.processors.input.common.image_description_service import NO_DESCRIPTION
from knowledge_flow_backend.core.processors.input.fast_text_processor.base_fast_text_processor import FastTextOptions, FastTextResult
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_doc_processor import FastLiteDocProcessor
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_image_processor import FastLiteImageProcessor
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_odt_processor import FastLiteOdtProcessor
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_ppt_processor import FastLitePptProcessor
from knowledge_flow_backend.features.ingestion.ingestion_controller import IngestionController


def test_fast_ingest_default_registry_covers_supported_attachment_types() -> None:
    controller = object.__new__(IngestionController)

    registry = controller._build_fast_text_registry()

    for ext in [
        ".pdf",
        ".docx",
        ".doc",
        ".odt",
        ".pptx",
        ".ppt",
        ".csv",
        ".txt",
        ".md",
        ".xlsx",
        ".xls",
        ".xlsm",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".bmp",
        ".svg",
        ".webp",
        ".ico",
    ]:
        assert ext in registry, f"missing fast-ingest processor for {ext}"


def test_fast_ingest_default_registry_maps_legacy_office_formats() -> None:
    """Legacy .doc/.ppt attachments must route to their LibreOffice-backed fast processors."""
    controller = object.__new__(IngestionController)

    registry = controller._build_fast_text_registry()

    assert registry[".doc"] is FastLiteDocProcessor
    assert registry[".ppt"] is FastLitePptProcessor
    assert registry[".odt"] is FastLiteOdtProcessor


@pytest.mark.asyncio
async def test_svg_fast_extraction_uses_dedicated_workers(monkeypatch) -> None:
    controller = object.__new__(IngestionController)
    controller._svg_fast_slots = asyncio.Semaphore(2)
    processor = FastLiteImageProcessor()
    worker_names: list[str] = []

    def extract(file_path: Path, options: FastTextOptions | None = None, *, keep_preview: bool = False) -> FastTextResult:
        worker_names.append(threading.current_thread().name)
        return FastTextResult(document_name=file_path.name, page_count=1, total_chars=0, truncated=False, text="", extras={})

    monkeypatch.setattr(controller, "_get_fast_text_processor", lambda _filename: processor)
    monkeypatch.setattr(processor, "extract", extract)

    await controller._extract_fast_text("diagram.svg", Path("diagram.svg"), FastTextOptions())

    assert len(worker_names) == 1 and worker_names[0].startswith("svg-fast")


@pytest.mark.asyncio
async def test_busy_svg_workers_index_markup_facts_without_vision(tmp_path: Path, monkeypatch) -> None:
    controller = object.__new__(IngestionController)
    controller._svg_fast_slots = asyncio.Semaphore(0)
    processor = FastLiteImageProcessor()
    path = tmp_path / "plan.svg"
    path.write_text('<svg xmlns="http://www.w3.org/2000/svg"><title>Floor plan</title></svg>')

    def unexpected_vision(_path: Path) -> str:
        raise AssertionError("vision should not run when SVG admission expires")

    monkeypatch.setattr(controller, "_get_fast_text_processor", lambda _filename: processor)
    monkeypatch.setattr(processor._image_description, "prepare_png", unexpected_vision)
    monkeypatch.setattr("knowledge_flow_backend.features.ingestion.ingestion_controller._SVG_FAST_ADMISSION_TIMEOUT_S", 0.01)

    result = await controller._extract_fast_text(path.name, path, FastTextOptions(), keep_image_preview=True)

    assert "Texts: Floor plan" in result.text
    assert result.text.endswith(NO_DESCRIPTION)
    assert result.preview_image is None


@pytest.mark.asyncio
async def test_cancelled_svg_request_keeps_worker_slot_until_completion(monkeypatch) -> None:
    controller = object.__new__(IngestionController)
    controller._svg_fast_slots = asyncio.Semaphore(2)
    processor = FastLiteImageProcessor()
    started = threading.Event()
    finish = threading.Event()

    def extract(file_path: Path, options: FastTextOptions | None = None, *, keep_preview: bool = False) -> FastTextResult:
        started.set()
        finish.wait(timeout=5)
        return FastTextResult(document_name=file_path.name, page_count=1, total_chars=0, truncated=False, text="", extras={})

    monkeypatch.setattr(controller, "_get_fast_text_processor", lambda _filename: processor)
    monkeypatch.setattr(processor, "extract", extract)
    task = asyncio.create_task(controller._extract_fast_text("diagram.svg", Path("diagram.svg"), FastTextOptions()))
    try:
        assert await asyncio.to_thread(started.wait, 1)
        task.cancel()
        await asyncio.sleep(0.01)
        assert not task.done()
        assert controller._svg_fast_slots._value == 1
    finally:
        finish.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert controller._svg_fast_slots._value == 2
