# Copyright Thales 2025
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
from pathlib import Path

from fred_core.store.vector_search import IMAGE_PREVIEW_ARTIFACT, MAX_IMAGE_PREVIEW_BYTES, NATIVE_IMAGE_EXTENSIONS

from knowledge_flow_backend.core.processors.input.common.base_input_processor import BaseMarkdownProcessor
from knowledge_flow_backend.core.processors.input.common.image_description_service import (
    DESCRIPTION_LIMITS,
    NO_DESCRIPTION,
    SUPPORTED_IMAGE_EXTENSIONS,
    ImageDescriptionService,
)
from knowledge_flow_backend.core.processors.input.common.svg_summary import svg_facts

logger = logging.getLogger(__name__)


class ImageProcessor(BaseMarkdownProcessor):
    """
    Processor for standalone image files ingested into a document library.

    The generated markdown always contains the filename-based title so the image
    stays retrievable by name. When a vision model is configured, a vision
    description is appended so the image content itself becomes searchable. The
    shared image service prepares the same bounded input for the vision model.
    """

    description = "Processes image files into searchable markdown, with a vision description when a vision model is configured."

    def __init__(self) -> None:
        super().__init__()
        self._image_description = ImageDescriptionService()

    def check_file_validity(self, file_path: Path) -> bool:
        """Check if the file is a valid image format."""
        if not file_path.exists():
            logger.warning(f"Image file does not exist: {file_path}")
            return False

        if file_path.suffix.lower() not in SUPPORTED_IMAGE_EXTENSIONS:
            logger.warning(f"Unsupported image format: {file_path.suffix}")
            return False

        # Basic file size check (not empty)
        if file_path.stat().st_size == 0:
            logger.warning(f"Image file is empty: {file_path}")
            return False

        return True

    def extract_file_metadata(self, file_path: Path) -> dict:
        """
        Extract metadata from the image file.
        The filename (without extension) serves as the searchable title.
        """
        # Use the filename without extension as the title/keyword
        image_title = file_path.stem

        metadata = {
            "document_name": file_path.name,
            "title": image_title,  # This will be searchable
            "file_size_bytes": file_path.stat().st_size,
            "file_type": "image",
            "extras": {
                "image.format": file_path.suffix.lower().lstrip("."),
                "image.searchable_name": image_title,
            },
        }

        logger.info(f"Extracted metadata for image: {file_path.name} with title '{image_title}'")
        return metadata

    def convert_file_to_markdown(self, file_path: Path, output_dir: Path, document_uid: str | None) -> dict:
        """
        Generate markdown with image metadata and an available vision description.
        """
        output_dir.mkdir(parents=True, exist_ok=True)
        md_path = output_dir / "output.md"
        image_title = file_path.stem

        # Keep corpus metadata alongside the shared visual description.
        markdown_content = f"""# {image_title}

**Type**: Image
**Format**: {file_path.suffix.lower().lstrip(".")}
**Filename**: {file_path.name}

"""
        if file_path.suffix.lower() == ".svg":
            markdown_content += f"\n## SVG markup facts (exact)\n\n{svg_facts(file_path)}\n"
        if file_path.suffix.lower() in NATIVE_IMAGE_EXTENSIONS:
            description = self._image_description.describe(file_path)
        else:
            preview = self._image_description.prepare_png(file_path)
            if preview and len(preview) <= MAX_IMAGE_PREVIEW_BYTES:
                (output_dir / IMAGE_PREVIEW_ARTIFACT).write_bytes(preview)
            description = self._image_description.describe_png(preview, filename=file_path.name)
        if description:
            markdown_content += f"\n{DESCRIPTION_LIMITS}\n\n## Vision summary\n\n{description}\n"
        else:
            markdown_content += f"\n{NO_DESCRIPTION}\n"

        with open(md_path, "w", encoding="utf-8") as f:
            f.write(markdown_content)

        logger.info(f"Created markdown file for image: {file_path.name}")

        return {"doc_dir": str(output_dir), "md_file": str(md_path), "image_title": image_title}
