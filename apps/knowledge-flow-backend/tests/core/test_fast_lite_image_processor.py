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
import logging
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image, ImageFilter, ImageStat

from knowledge_flow_backend.core.processors.input.common.image_describer import (
    IMAGE_DESCRIPTION_UNAVAILABLE,
    VISION_ATTACHMENT_PROMPT_V1,
)
from knowledge_flow_backend.core.processors.input.common.image_description_service import (
    DESCRIPTION_LIMITS,
    DESCRIPTION_MAX_CHARS,
    DESCRIPTION_TRUNCATED,
    NO_DESCRIPTION,
    VISION_MAX_EDGE_PX,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_image_processor import FastLiteImageProcessor

_MODULE = "knowledge_flow_backend.core.processors.input.common.image_description_service"
_ONE_PIXEL_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc`\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _use_vision(monkeypatch, description: str = "A red square.") -> list[str]:
    """Fake vision model: returns the data URLs it was sent."""
    sent: list[str] = []

    class Describer:
        def describe(self, data_url: str) -> str:
            sent.append(data_url)
            return description

    def build(_config, system_prompt=None):
        assert system_prompt == VISION_ATTACHMENT_PROMPT_V1
        return Describer()

    monkeypatch.setattr(f"{_MODULE}.get_configuration", lambda: SimpleNamespace(vision_model=object()))
    monkeypatch.setattr(f"{_MODULE}.build_image_describer", build)
    return sent


def _image_bytes(size: tuple[int, int], fmt: str, mode: str = "RGB", exif_orientation: int = 0) -> bytes:
    exif = Image.Exif()
    if exif_orientation:
        exif[0x0112] = exif_orientation
    buffer = io.BytesIO()
    Image.new(mode, size, "red").save(buffer, format=fmt, exif=exif.tobytes())
    return buffer.getvalue()


def _png_url(size: tuple[int, int] = (40, 30)) -> str:
    return "data:image/png;base64," + base64.b64encode(_image_bytes(size, "PNG")).decode()


def _decoded(data_url: str) -> Image.Image:
    assert data_url.startswith("data:image/png;base64,")
    return Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1])))


def test_fast_lite_image_processor_uses_filename_fallback_without_vision(tmp_path: Path, monkeypatch) -> None:
    image_path = tmp_path / "Screenshot_login_page.png"
    image_path.write_bytes(_ONE_PIXEL_PNG)

    monkeypatch.setattr(f"{_MODULE}.get_configuration", lambda: SimpleNamespace(vision_model=None))

    result = FastLiteImageProcessor().extract(image_path)

    assert result.document_name == "Screenshot_login_page.png"
    assert result.page_count == 1
    assert "Screenshot login page" in result.text
    assert "session-scoped retrieval" in result.text
    assert result.text.endswith(NO_DESCRIPTION)


def test_fast_lite_image_processor_appends_vision_summary_when_available(tmp_path: Path, monkeypatch) -> None:
    image_path = tmp_path / "diagram.png"
    image_path.write_bytes(_ONE_PIXEL_PNG)
    _use_vision(monkeypatch, "There is an image showing a login form and a submit button.")

    text = FastLiteImageProcessor().extract(image_path).text

    assert "login form and a submit button" in text
    # Limits note sits between the header and the description, so truncation never cuts it.
    assert text.index("Image attachment:") < text.index(DESCRIPTION_LIMITS) < text.index("Vision summary:")
    assert NO_DESCRIPTION not in text


def test_failed_vision_says_content_unknown_in_one_log_line(tmp_path: Path, monkeypatch, caplog) -> None:
    image_path = tmp_path / "chart.png"
    image_path.write_bytes(_ONE_PIXEL_PNG)
    _use_vision(monkeypatch, IMAGE_DESCRIPTION_UNAVAILABLE)

    with caplog.at_level(logging.INFO, logger=_MODULE):
        text = FastLiteImageProcessor().extract(image_path).text

    assert text.endswith(NO_DESCRIPTION)
    assert "Vision summary:" not in text and DESCRIPTION_LIMITS not in text
    assert [record.getMessage() for record in caplog.records] == ["[IMAGE] No visual description for chart.png: the vision model gave none"]


@pytest.mark.parametrize(
    ("name", "data", "size", "mode"),
    [
        ("photo.jpg", _image_bytes((4000, 2000), "JPEG"), (VISION_MAX_EDGE_PX, VISION_MAX_EDGE_PX // 2), "RGB"),
        ("icon.png", _image_bytes((40, 30), "PNG", "RGBA"), (40, 30), "RGBA"),  # never upscaled
        ("capture.webp", _image_bytes((200, 100), "WEBP"), (200, 100), "RGB"),
        ("render.png", _image_bytes((VISION_MAX_EDGE_PX + 2, 400), "PNG"), (VISION_MAX_EDGE_PX, 400 * VISION_MAX_EDGE_PX // (VISION_MAX_EDGE_PX + 2)), "RGB"),
        # EXIF orientation survives the early downscale, large or small.
        ("large.jpg", _image_bytes((3200, 1600), "JPEG", exif_orientation=6), (VISION_MAX_EDGE_PX // 2, VISION_MAX_EDGE_PX), "RGB"),
        ("small.jpg", _image_bytes((200, 100), "JPEG", exif_orientation=6), (100, 200), "RGB"),
    ],
)
def test_image_is_sent_as_a_bounded_png(tmp_path: Path, monkeypatch, name: str, data: bytes, size: tuple[int, int], mode: str) -> None:
    image_path = tmp_path / name
    image_path.write_bytes(data)
    sent = _use_vision(monkeypatch)

    text = FastLiteImageProcessor().extract(image_path).text

    image = _decoded(sent[0])
    assert (image.format, image.size, image.mode) == ("PNG", size, mode)
    assert "Vision summary:\nA red square." in text


def test_sixteen_bit_grayscale_keeps_its_tones(tmp_path: Path, monkeypatch) -> None:
    gradient = Image.linear_gradient("L").resize((256, 256)).convert("I").point(lambda value: value * 257).convert("I;16")
    image_path = tmp_path / "xray.png"
    gradient.save(image_path, format="PNG")
    sent = _use_vision(monkeypatch)

    FastLiteImageProcessor().extract(image_path)

    assert 100 < ImageStat.Stat(_decoded(sent[0]).convert("L")).mean[0] < 155


@pytest.mark.parametrize(
    ("name", "data", "log"),
    [
        ("broken.png", b"not an image at all", "broken.png not described: UnidentifiedImageError"),
        ("scan.png", _image_bytes((50, 50), "TIFF"), "scan.png not described: UnidentifiedImageError"),  # not a chat format
        ("poster.png", _image_bytes((9000, 9000), "PNG", "1"), "poster.png not described: 9000x9000 px"),  # refused before decoding
        ("logo.svg", b'<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>', None),  # failed render: never raw markup
    ],
)
def test_image_that_cannot_be_prepared_is_not_sent_to_vision(tmp_path: Path, monkeypatch, caplog, name: str, data: bytes, log: str | None) -> None:
    image_path = tmp_path / name
    image_path.write_bytes(data)
    sent = _use_vision(monkeypatch)
    monkeypatch.setattr(f"{_MODULE}.svg_png_data_url", lambda _path: None)

    with caplog.at_level(logging.INFO, logger=_MODULE):
        text = FastLiteImageProcessor().extract(image_path).text

    assert sent == [] and text.endswith(NO_DESCRIPTION)
    messages = [record.getMessage() for record in caplog.records]
    assert messages == [] if log is None else len(messages) == 1 and log in messages[0]


def test_long_description_is_cut_with_a_marker_inside_the_budget(tmp_path: Path, monkeypatch) -> None:
    image_path = tmp_path / "chart.png"
    image_path.write_bytes(_ONE_PIXEL_PNG)
    _use_vision(monkeypatch, "word " * 3000)

    text = FastLiteImageProcessor().extract(image_path).text

    assert text.endswith(DESCRIPTION_TRUNCATED)
    assert len(text.split("Vision summary:\n", 1)[1]) == DESCRIPTION_MAX_CHARS


def test_svg_summary_puts_facts_first_and_describes_the_rendering(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "plan.svg"
    path.write_text('<svg xmlns="http://www.w3.org/2000/svg"><title>Floor plan</title></svg>')
    sent = _use_vision(monkeypatch, "A floor plan.")
    monkeypatch.setattr(f"{_MODULE}.svg_png_data_url", lambda _path: _png_url())

    text = FastLiteImageProcessor().extract(path).text

    # The rendering goes through the same PNG preparation as any raster image.
    assert len(sent) == 1 and _decoded(sent[0]).size == (40, 30)
    assert text.index("SVG markup facts (exact):\n") < text.index("Texts: Floor plan") < text.index("A floor plan.")


def test_deeply_nested_svg_keeps_its_facts_without_a_description(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "deep.svg"
    path.write_text('<svg xmlns="http://www.w3.org/2000/svg">' + "<g>" * 3000 + "<text>deep</text>" + "</g>" * 3000 + "</svg>")
    sent = _use_vision(monkeypatch)

    text = FastLiteImageProcessor().extract(path).text

    assert "Elements: g 3000" in text and "Texts: deep" in text
    assert sent == [] and text.endswith(NO_DESCRIPTION)


def _photo_bytes(size: tuple[int, int], mode: str = "RGB") -> bytes:
    # Smooth noise plus a gradient: compresses like a photo, unlike a flat test square.
    noise = Image.effect_noise(size, 60).filter(ImageFilter.GaussianBlur(1))
    photo = Image.merge("RGB", (noise, Image.linear_gradient("L").resize(size), noise.transpose(Image.Transpose.FLIP_LEFT_RIGHT)))
    if mode == "RGBA":
        photo.putalpha(128)
    buffer = io.BytesIO()
    photo.save(buffer, format="PNG")
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("name", "data", "preview"),
    [
        ("photo.png", _photo_bytes((3200, 1600)), ("JPEG", (VISION_MAX_EDGE_PX, VISION_MAX_EDGE_PX // 2))),
        ("chart.jpg", _image_bytes((4000, 2000), "JPEG"), ("PNG", (VISION_MAX_EDGE_PX, VISION_MAX_EDGE_PX // 2))),  # flat: JPEG saves too little
        ("logo.png", _photo_bytes((800, 600), "RGBA"), ("PNG", (800, 600))),  # transparency kept
        ("plan.svg", b'<svg xmlns="http://www.w3.org/2000/svg"/>', ("PNG", (800, 600))),  # renders are drawings
        ("poster.png", _image_bytes((9000, 9000), "PNG", "1"), None),
    ],
)
def test_preview_is_kept_even_without_a_vision_model(tmp_path: Path, monkeypatch, caplog, name: str, data: bytes, preview: tuple | None) -> None:
    image_path = tmp_path / name
    image_path.write_bytes(data)
    monkeypatch.setattr(f"{_MODULE}.get_configuration", lambda: SimpleNamespace(vision_model=None))
    monkeypatch.setattr(f"{_MODULE}.svg_png_data_url", lambda _path: "data:image/png;base64," + base64.b64encode(_photo_bytes((800, 600))).decode())

    with caplog.at_level(logging.INFO, logger=_MODULE):
        result = FastLiteImageProcessor().extract(image_path, keep_preview=True)

    if preview is None:
        assert result.preview_image is None
    else:
        assert result.preview_image is not None
        kept = Image.open(io.BytesIO(result.preview_image))
        assert (kept.format, kept.size) == preview
    assert result.text.endswith(NO_DESCRIPTION)
    assert not any("No visual description" in record.getMessage() for record in caplog.records)


def test_describer_gets_a_png_even_when_the_preview_is_a_jpeg(tmp_path: Path, monkeypatch) -> None:
    image_path = tmp_path / "photo.png"
    image_path.write_bytes(_photo_bytes((1200, 800)))
    sent = _use_vision(monkeypatch)

    result = FastLiteImageProcessor().extract(image_path, keep_preview=True)

    assert result.preview_image is not None and result.preview_image.startswith(b"\xff\xd8\xff")
    assert len(sent) == 1 and _decoded(sent[0]).format == "PNG"
