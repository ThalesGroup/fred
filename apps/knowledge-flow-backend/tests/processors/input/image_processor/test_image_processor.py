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

import base64
import io
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from knowledge_flow_backend.core.processors.input.common.image_describer import (
    IMAGE_DESCRIPTION_UNAVAILABLE,
    VISION_ATTACHMENT_PROMPT_V1,
)
from knowledge_flow_backend.core.processors.input.common.image_description_service import (
    DESCRIPTION_LIMITS,
    DESCRIPTION_MAX_CHARS,
    DESCRIPTION_TRUNCATED,
    NO_DESCRIPTION,
)
from knowledge_flow_backend.core.processors.input.image_processor.image_processor import ImageProcessor

_IMAGE_MODULE = "knowledge_flow_backend.core.processors.input.common.image_description_service"


def _image_bytes(format: str = "PNG") -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (32, 32), "red").save(buffer, format=format)
    return buffer.getvalue()


def _convert(tmp_path: Path, name: str = "Nvidia_logo.png", data: bytes | None = None, processor: ImageProcessor | None = None) -> str:
    image_path = tmp_path / name
    image_path.write_bytes(data if data is not None else _image_bytes())
    result = (processor or ImageProcessor()).convert_file_to_markdown(image_path, tmp_path / "out" / name, document_uid=None)
    return Path(result["md_file"]).read_text(encoding="utf-8")


def _use_vision(monkeypatch, description: str = "A green logo.", build_delay: float = 0) -> tuple[list[str], list[int]]:
    sent: list[str] = []
    builds: list[int] = []

    class FakeDescriber:
        def describe(self, data_url: str) -> str:
            sent.append(data_url)
            return description

    def build(_configuration, system_prompt):
        assert system_prompt == VISION_ATTACHMENT_PROMPT_V1
        time.sleep(build_delay)
        builds.append(1)
        return FakeDescriber()

    monkeypatch.setattr(f"{_IMAGE_MODULE}.get_configuration", lambda: SimpleNamespace(vision_model=object()))
    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", build)
    return sent, builds


def test_image_processor_keeps_filename_and_marks_unknown_without_vision(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(f"{_IMAGE_MODULE}.get_configuration", lambda: SimpleNamespace(vision_model=None))

    markdown = _convert(tmp_path)

    assert "# Nvidia_logo" in markdown
    assert "**Filename**: Nvidia_logo.png" in markdown
    assert "**Type**: Image" in markdown
    assert NO_DESCRIPTION in markdown
    assert "Vision summary" not in markdown
    assert "Search for" not in markdown


def test_image_processor_indexes_detailed_vision_description(tmp_path: Path, monkeypatch) -> None:
    sent, _ = _use_vision(monkeypatch, "Title: Revenue. Bars: 2024 = 10, 2025 = 15.")

    markdown = _convert(tmp_path, "chart.png")

    assert len(sent) == 1 and sent[0].startswith("data:image/png;base64,")
    assert markdown.index("# chart") < markdown.index(DESCRIPTION_LIMITS) < markdown.index("## Vision summary")
    assert "Bars: 2024 = 10, 2025 = 15." in markdown
    assert NO_DESCRIPTION not in markdown


@pytest.mark.parametrize("name,format", [("photo.jpg", "JPEG"), ("animation.gif", "GIF"), ("icon.ico", "ICO"), ("capture.webp", "WEBP")])
def test_corpus_raster_formats_are_sent_as_png(tmp_path: Path, monkeypatch, name: str, format: str) -> None:
    sent, _ = _use_vision(monkeypatch)

    markdown = _convert(tmp_path, name, _image_bytes(format))

    assert "A green logo." in markdown
    assert len(sent) == 1
    preview = base64.b64decode(sent[0].split(",", 1)[1])
    artifact = tmp_path / "out" / name / "image-preview.png"
    if format == "JPEG":
        assert not artifact.exists()
    else:
        assert artifact.read_bytes() == preview
    with Image.open(io.BytesIO(preview)) as image:
        assert image.format == "PNG" and image.size == (32, 32)


def test_svg_indexes_exact_facts_and_describes_rendered_png(tmp_path: Path, monkeypatch) -> None:
    sent, _ = _use_vision(monkeypatch, "A labeled floor plan.")
    monkeypatch.setattr(f"{_IMAGE_MODULE}.svg_png_data_url", lambda _path: "data:image/png;base64," + base64.b64encode(_image_bytes()).decode())
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><title>Floor plan</title><text>Exit</text></svg>'

    markdown = _convert(tmp_path, "plan.svg", svg)

    assert "SVG markup facts (exact)" in markdown
    assert "Floor plan" in markdown and "Exit" in markdown
    assert "A labeled floor plan." in markdown
    assert len(sent) == 1 and sent[0].startswith("data:image/png;base64,")
    assert (tmp_path / "out" / "plan.svg" / "image-preview.png").is_file()


@pytest.mark.parametrize("description", ["", IMAGE_DESCRIPTION_UNAVAILABLE])
def test_failed_vision_is_explicit_in_corpus(tmp_path: Path, monkeypatch, description: str) -> None:
    _use_vision(monkeypatch, description)

    markdown = _convert(tmp_path)

    assert NO_DESCRIPTION in markdown
    assert "Vision summary" not in markdown


def test_vision_model_setup_failure_keeps_image_indexable(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(f"{_IMAGE_MODULE}.get_configuration", lambda: SimpleNamespace(vision_model=object()))

    def fail_build(_configuration, _prompt):
        raise ValueError("missing vision credentials")

    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", fail_build)

    markdown = _convert(tmp_path)

    assert "# Nvidia_logo" in markdown
    assert NO_DESCRIPTION in markdown


def test_unreadable_image_is_not_sent_to_vision(tmp_path: Path, monkeypatch) -> None:
    sent, _ = _use_vision(monkeypatch)

    markdown = _convert(tmp_path, "broken.png", b"not an image")

    assert sent == []
    assert NO_DESCRIPTION in markdown


def test_corpus_description_has_the_fast_length_limit(tmp_path: Path, monkeypatch) -> None:
    _use_vision(monkeypatch, "word " * 3000)

    markdown = _convert(tmp_path)

    description = markdown.split("## Vision summary\n\n", 1)[1].rstrip()
    assert len(description) == DESCRIPTION_MAX_CHARS
    assert description.endswith(DESCRIPTION_TRUNCATED)


def test_corpus_processor_builds_one_model_for_concurrent_documents(tmp_path: Path, monkeypatch) -> None:
    sent, builds = _use_vision(monkeypatch, build_delay=0.02)
    processor = ImageProcessor()

    with ThreadPoolExecutor(max_workers=4) as pool:
        markdown = list(pool.map(lambda index: _convert(tmp_path, f"image_{index}.png", processor=processor), range(4)))

    assert len(builds) == 1
    assert len(sent) == 4
    assert all("A green logo." in content for content in markdown)
