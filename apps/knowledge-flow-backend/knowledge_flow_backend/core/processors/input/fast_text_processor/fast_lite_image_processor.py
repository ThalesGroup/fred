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

import io
import logging
from pathlib import Path

from PIL import Image

from knowledge_flow_backend.core.processors.input.common.image_description_service import (
    DESCRIPTION_LIMITS,
    NO_DESCRIPTION,
    SUPPORTED_IMAGE_EXTENSIONS,
    ImageDescriptionService,
)
from knowledge_flow_backend.core.processors.input.common.svg_summary import svg_facts
from knowledge_flow_backend.core.processors.input.fast_text_processor.base_fast_text_processor import (
    BaseFastTextProcessor,
    FastTextOptions,
    FastTextResult,
)

logger = logging.getLogger(__name__)

_PREVIEW_JPEG_QUALITY = 85
_PREVIEW_JPEG_MAX_RATIO = 0.7


class FastLiteImageProcessor(BaseFastTextProcessor):
    """Format a shared image description as a chat attachment for session retrieval."""

    def __init__(self) -> None:
        self._image_description = ImageDescriptionService()

    @staticmethod
    def _fallback_text(file_path: Path) -> str:
        stem = file_path.stem.replace("_", " ").replace("-", " ").strip() or file_path.stem
        ext = file_path.suffix.lower().lstrip(".") or "unknown"
        header = f"Image attachment: {file_path.name}\nTitle: {stem}\nFormat: {ext}\nThis image was attached to the conversation and is available for session-scoped retrieval."
        # Keep exact SVG facts before the bounded model description.
        return f"{header}\n\nSVG markup facts (exact):\n{svg_facts(file_path)}" if ext == "svg" else header

    @staticmethod
    def _preview_image(png: bytes) -> bytes:
        # Every chat turn resends this preview: an opaque photo is several times smaller as JPEG.
        try:
            with Image.open(io.BytesIO(png)) as image:
                if image.mode != "RGB":
                    return png
                buffer = io.BytesIO()
                image.save(buffer, format="JPEG", quality=_PREVIEW_JPEG_QUALITY, optimize=True)
        except Exception as exc:  # Pillow raises many error types on corrupt or exotic input.
            logger.warning("[FAST TEXT][IMAGE] Could not compact image preview: %s", exc)
            return png
        jpeg = buffer.getvalue()
        return jpeg if len(jpeg) < _PREVIEW_JPEG_MAX_RATIO * len(png) else png

    def extract(
        self,
        file_path: Path,
        options: FastTextOptions | None = None,
        *,
        use_vision: bool = True,
        keep_preview: bool = False,
    ) -> FastTextResult:
        """Extract chat text; skip vision after the SVG admission budget expires."""
        _ = options or FastTextOptions()
        if not file_path.exists():
            raise ValueError(f"Image file does not exist: {file_path}")
        if file_path.suffix.lower() not in SUPPORTED_IMAGE_EXTENSIONS:
            raise ValueError(f"Unsupported image format for fast ingest: {file_path.suffix}")
        if file_path.stat().st_size == 0:
            raise ValueError(f"Image file is empty: {file_path}")

        text = self._fallback_text(file_path)
        png = None
        description = None
        if use_vision:
            if keep_preview:
                png = self._image_description.prepare_png(file_path)
                description = self._image_description.describe_png(png, filename=file_path.name)
            else:
                description = self._image_description.describe(file_path)
        if description:
            text = f"{text}\n\n{DESCRIPTION_LIMITS}\n\nVision summary:\n{description}"
        else:
            text = f"{text}\n\n{NO_DESCRIPTION}"

        return FastTextResult(
            document_name=file_path.name,
            page_count=1,
            total_chars=len(text),
            truncated=False,
            text=text,
            extras={"file_type": "image", "extension": file_path.suffix.lower()},
            preview_image=self._preview_image(png) if png and file_path.suffix.lower() != ".svg" else png,
        )
