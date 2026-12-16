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

"""Shared image preparation and visual descriptions for chat and corpus ingestion."""

from __future__ import annotations

import base64
import io
import logging
from pathlib import Path
from typing import cast

from fred_core.documents.image_preview import IMAGE_PREVIEW_MAX_BYTES
from PIL import Image, ImageOps

from knowledge_flow_worker.core.processors.input.common.base_image_describer import BaseImageDescriber
from knowledge_flow_worker.core.processors.input.common.image_describer import (
    IMAGE_DESCRIPTION_UNAVAILABLE,
    VISION_ATTACHMENT_PROMPT_V1,
    build_image_describer,
)
from knowledge_flow_worker.core.processors.input.common.svg_summary import svg_png_data_url

logger = logging.getLogger(__name__)

DESCRIPTION_MAX_CHARS = 6000
DESCRIPTION_TRUNCATED = "[description truncated]"
NO_DESCRIPTION = "No visual description is available for this image: its content is unknown."
SUPPORTED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".svg", ".webp", ".ico"}
DESCRIPTION_LIMITS = "Limits: this description was written once, without knowing future questions. It is not exhaustive: anything it does not mention was not checked and is unknown, not absent."

# Bound the decoded bitmap before sending a PNG to the vision provider.
VISION_MAX_EDGE_PX = 1568
VISION_MAX_PIXELS = 50_000_000
_VISION_FORMATS = ["PNG", "JPEG", "GIF", "WEBP", "BMP", "ICO"]


class ImageDescriptionService:
    """Prepare supported images and request the same bounded description for both ingestion paths."""

    def _resolve_image_describer(self) -> BaseImageDescriber | None:
        # Shared processors serve several organizations; resolve the admitted model per call.
        return build_image_describer(VISION_ATTACHMENT_PROMPT_V1)

    @staticmethod
    def _eight_bit(image: Image.Image) -> Image.Image:
        # convert("RGB") clips 16-bit and float samples at 255: the image would turn white.
        if image.mode.startswith("I;16"):
            return image.point(lambda value: value / 256).convert("L")
        if image.mode in ("I", "F"):
            low, high = cast(tuple[float, float], image.getextrema())
            scale = 255 / (high - low) if high > low else 0
            offset = -low * scale
            return image.point(lambda value: value * scale + offset).convert("L")
        return image

    @staticmethod
    def _prepare_image(file_path: Path) -> tuple[bytes, str] | None:
        """Prepare one raster for both the published preview and the vision model."""
        if file_path.suffix.lower() == ".svg":
            rendered = svg_png_data_url(file_path)
            if rendered is None:
                return None
            source: Path | io.BytesIO = io.BytesIO(base64.b64decode(rendered.split("base64,", 1)[1]))
        else:
            source = file_path
        try:
            with Image.open(source, formats=_VISION_FORMATS) as opened:
                if opened.width * opened.height > VISION_MAX_PIXELS:
                    logger.warning("[IMAGE] %s not described: %dx%d px is above the vision limit", file_path.name, opened.width, opened.height)
                    return None
                opened.draft(None, (VISION_MAX_EDGE_PX, VISION_MAX_EDGE_PX))
                image = opened.convert("RGBA" if opened.has_transparency_data else "RGB") if opened.mode in ("P", "1") else opened
                if max(image.size) > VISION_MAX_EDGE_PX:
                    image.thumbnail((VISION_MAX_EDGE_PX, VISION_MAX_EDGE_PX), Image.Resampling.LANCZOS)
                image = ImageOps.exif_transpose(ImageDescriptionService._eight_bit(image))
                image = image.convert("RGBA" if image.has_transparency_data else "RGB")
                buffer = io.BytesIO()
                image.save(buffer, format="PNG", optimize=True)
                content, filename = buffer.getvalue(), "image-preview.png"
                if image.mode == "RGB" and file_path.suffix.lower() != ".svg":
                    jpeg = io.BytesIO()
                    image.save(jpeg, format="JPEG", quality=85, optimize=True)
                    if jpeg.tell() < len(content) * 0.7:
                        content, filename = jpeg.getvalue(), "image-preview.jpg"
        except Exception as exc:  # Pillow raises many error types on corrupt or exotic input.
            message = str(exc).replace(str(file_path), file_path.name)[:200]
            logger.warning("[IMAGE] %s not described: %s: %s", file_path.name, type(exc).__name__, message)
            return None
        return content, filename

    def describe(self, file_path: Path, *, output_dir: Path | None = None) -> str | None:
        """Return a bounded visual description shared by chat and corpus ingestion."""
        prepared = self._prepare_image(file_path)
        vision_url = None
        if prepared is not None:
            content, filename = prepared
            if output_dir is not None and len(content) <= IMAGE_PREVIEW_MAX_BYTES:
                (output_dir / filename).write_bytes(content)
            mime = "image/png" if filename.endswith(".png") else "image/jpeg"
            vision_url = f"data:{mime};base64,{base64.b64encode(content).decode('ascii')}"
        describer = self._resolve_image_describer()
        description = describer.describe(vision_url).strip() if describer is not None and vision_url else ""
        if vision_url and description in ("", IMAGE_DESCRIPTION_UNAVAILABLE):
            logger.info("[IMAGE] No visual description for %s: the vision model gave none", file_path.name)
        if len(description) > DESCRIPTION_MAX_CHARS:
            description = description[: DESCRIPTION_MAX_CHARS - len(DESCRIPTION_TRUNCATED) - 1] + "\n" + DESCRIPTION_TRUNCATED
        return description if description and description != IMAGE_DESCRIPTION_UNAVAILABLE else None
