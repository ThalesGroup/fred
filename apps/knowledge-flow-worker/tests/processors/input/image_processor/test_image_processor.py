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

import pytest
from PIL import Image

from knowledge_flow_worker.core.processors.input.common.image_describer import (
    IMAGE_DESCRIPTION_UNAVAILABLE,
    VISION_ATTACHMENT_PROMPT_V1,
)
from knowledge_flow_worker.core.processors.input.common.image_description_service import (
    DESCRIPTION_LIMITS,
    DESCRIPTION_MAX_CHARS,
    DESCRIPTION_TRUNCATED,
    NO_DESCRIPTION,
)
from knowledge_flow_worker.core.processors.input.image_processor.image_processor import ImageProcessor

_IMAGE_MODULE = "knowledge_flow_worker.core.processors.input.common.image_description_service"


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

    def build(system_prompt):
        assert system_prompt == VISION_ATTACHMENT_PROMPT_V1
        time.sleep(build_delay)
        builds.append(1)
        return FakeDescriber()

    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", build)
    return sent, builds


def test_image_processor_keeps_filename_and_marks_unknown_without_vision(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", lambda _prompt: None)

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
    with Image.open(io.BytesIO(base64.b64decode(sent[0].split(",", 1)[1]))) as image:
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


@pytest.mark.parametrize("description", ["", IMAGE_DESCRIPTION_UNAVAILABLE])
def test_failed_vision_is_explicit_in_corpus(tmp_path: Path, monkeypatch, description: str) -> None:
    _use_vision(monkeypatch, description)

    markdown = _convert(tmp_path)

    assert NO_DESCRIPTION in markdown
    assert "Vision summary" not in markdown


def test_vision_model_setup_failure_keeps_image_indexable(tmp_path: Path, monkeypatch) -> None:
    def fail_build(_prompt):
        raise ValueError("missing vision credentials")

    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", fail_build)

    with pytest.raises(ValueError, match="missing vision credentials"):
        _convert(tmp_path)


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


def test_shared_processor_resolves_each_documents_admitted_vision(tmp_path: Path, monkeypatch) -> None:
    sent, builds = _use_vision(monkeypatch, build_delay=0.02)
    processor = ImageProcessor()

    with ThreadPoolExecutor(max_workers=4) as pool:
        markdown = list(pool.map(lambda index: _convert(tmp_path, f"image_{index}.png", processor=processor), range(4)))

    assert len(builds) == 4
    assert len(sent) == 4
    assert all("A green logo." in content for content in markdown)


def test_preview_without_model_uses_the_generation_manifest(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from uuid import uuid4

    from knowledge_flow_worker.features.manager_processing.artifacts import Artifacts
    from knowledge_flow_worker.features.manager_processing.contracts import Predecessor

    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", lambda _: None)
    _convert(tmp_path, "photo.png")
    directory = tmp_path / "out" / "photo.png"
    preview = directory / "image-preview.png"
    assert preview.exists()
    descriptor = SimpleNamespace(generation=uuid4(), output_prefix="first/", max_artifacts=10, max_output_bytes=1_000_000, predecessor=None)
    artifacts = Artifacts.__new__(Artifacts)
    objects = {}
    artifacts.put = lambda d, path, item: objects.__setitem__(d.output_prefix + item.path, path.read_bytes())
    manifest = artifacts.publish(descriptor, directory)
    assert {item.path for item in manifest.artifacts} == {"output.md", "image-preview.png"}
    descriptor.predecessor = Predecessor(prefix="first/", manifest=manifest)
    artifacts.read = lambda prefix, item, destination: destination.write_bytes(objects[prefix + item.path])
    restored = tmp_path / "restored"
    restored.mkdir()
    artifacts.restore(descriptor, restored)
    descriptor.generation, descriptor.output_prefix = uuid4(), "second/"
    republished = artifacts.publish(descriptor, restored)
    assert republished.artifacts == manifest.artifacts
    assert objects["second/image-preview.png"] == preview.read_bytes()


@pytest.mark.parametrize("transparent,svg", [(False, False), (True, False), (False, True)])
def test_preview_optimizes_only_opaque_raster(tmp_path, monkeypatch, transparent, svg):
    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", lambda _: None)
    image = Image.effect_noise((800, 600), 80).convert("RGBA" if transparent else "RGB")
    if transparent:
        image.putalpha(127)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    if svg:
        monkeypatch.setattr(f"{_IMAGE_MODULE}.svg_png_data_url", lambda _: "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode())
    name = "source.svg" if svg else "source.png"
    _convert(tmp_path, name, buffer.getvalue() if not svg else b'<svg xmlns="http://www.w3.org/2000/svg"/>')
    previews = list((tmp_path / "out" / name).glob("image-preview.*"))
    assert len(previews) == 1
    assert previews[0].suffix == (".png" if transparent or svg else ".jpg")


def test_preparation_checks_original_pixels_before_jpeg_draft(tmp_path, monkeypatch):
    from knowledge_flow_worker.core.processors.input.common.image_description_service import ImageDescriptionService

    source = tmp_path / "large.jpg"
    Image.new("RGB", (200, 200)).save(source)
    monkeypatch.setattr(f"{_IMAGE_MODULE}.VISION_MAX_PIXELS", 30_000)
    monkeypatch.setattr(f"{_IMAGE_MODULE}.VISION_MAX_EDGE_PX", 20)
    assert ImageDescriptionService._prepare_image(source) is None


def test_preview_exif_orientation_and_long_edge(tmp_path, monkeypatch):
    monkeypatch.setattr(f"{_IMAGE_MODULE}.build_image_describer", lambda _: None)
    image = Image.new("RGB", (2000, 1000), "blue")
    exif = Image.Exif()
    exif[274] = 6
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", exif=exif)
    _convert(tmp_path, "rotated.jpg", buffer.getvalue())
    preview = next((tmp_path / "out" / "rotated.jpg").glob("image-preview.*"))
    with Image.open(preview) as prepared:
        assert prepared.size == (784, 1568)
        assert not prepared.getexif().get(274)


def test_oversize_preview_keeps_the_description(tmp_path, monkeypatch):
    _use_vision(monkeypatch, "Retained description")
    monkeypatch.setattr(f"{_IMAGE_MODULE}.IMAGE_PREVIEW_MAX_BYTES", 10)
    assert "Retained description" in _convert(tmp_path)
    assert not list((tmp_path / "out" / "Nvidia_logo.png").glob("image-preview.*"))
