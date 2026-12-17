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

from pathlib import Path

import pytest
from fred_core.documents.document_structures import DocumentMetadata, FileInfo, FileType, Identity, SourceInfo, SourceType

from knowledge_flow_worker.core.processing_pipeline import ProcessingPipeline
from knowledge_flow_worker.core.processors.input.common.base_input_processor import BaseMarkdownProcessor, BaseTabularProcessor, InputConversionError
from knowledge_flow_worker.core.processors.output.base_output_processor import BaseOutputProcessor


class FailingMarkdownProcessor(BaseMarkdownProcessor):
    def check_file_validity(self, file_path: Path) -> bool:
        return True

    def extract_file_metadata(self, file_path: Path) -> dict:
        return {"document_name": file_path.name}

    def convert_file_to_markdown(self, file_path: Path, output_dir: Path, document_uid: str | None) -> dict:
        return {
            "status": "error",
            "message": "simulated conversion failure",
            "md_file": None,
        }


class NoPreviewTabularProcessor(BaseTabularProcessor):
    def check_file_validity(self, file_path: Path) -> bool:
        return True

    def extract_file_metadata(self, file_path: Path) -> dict:
        return {"document_name": file_path.name}


class CapturingOutputProcessor(BaseOutputProcessor):
    def __init__(self) -> None:
        self.processed_paths: list[str] = []

    def process(self, file_path: str, metadata: DocumentMetadata) -> DocumentMetadata:
        self.processed_paths.append(file_path)
        return metadata


def _metadata_for(file_name: str) -> DocumentMetadata:
    return DocumentMetadata(
        identity=Identity(document_name=file_name, document_uid="test-doc-uid"),
        source=SourceInfo(source_type=SourceType.PUSH, source_tag="uploads"),
        file=FileInfo(file_type=FileType.PDF),
    )


def test_process_input_raises_when_preview_is_missing(tmp_path: Path):
    input_file = tmp_path / "broken.pdf"
    input_file.write_bytes(b"%PDF-1.4 test")

    output_dir = tmp_path / "output"
    metadata = _metadata_for(input_file.name)
    pipeline = ProcessingPipeline(
        name="test",
        input_processors={".pdf": FailingMarkdownProcessor()},
        output_processors={},
    )

    with pytest.raises(InputConversionError, match="reported status='error'") as caught:
        pipeline.process_input(input_path=input_file, output_dir=output_dir, metadata=metadata)
    assert input_file.name not in str(caught.value)
    assert str(tmp_path) not in str(caught.value)
    assert "simulated conversion failure" not in str(caught.value)


def test_process_input_allows_tabular_processors_without_persisted_preview(tmp_path: Path):
    input_file = tmp_path / "sales.csv"
    input_file.write_text("city,amount\nParis,10\n", encoding="utf-8")

    output_dir = tmp_path / "output"
    metadata = _metadata_for(input_file.name)
    pipeline = ProcessingPipeline(
        name="test",
        input_processors={".csv": NoPreviewTabularProcessor()},
        output_processors={},
    )

    pipeline.process_input(input_path=input_file, output_dir=output_dir, metadata=metadata)

    assert output_dir.exists()
    assert list(output_dir.iterdir()) == []


def test_process_output_uses_input_csv_when_tabular_output_has_no_preview_file(tmp_path: Path):
    input_dir = tmp_path / "input"
    output_dir = tmp_path / "output"
    input_dir.mkdir()
    output_dir.mkdir()

    original_csv = input_dir / "sales.csv"
    original_csv.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    processor = CapturingOutputProcessor()
    pipeline = ProcessingPipeline(
        name="test",
        output_processors={".csv": [processor]},
    )

    pipeline.process_output("sales.csv", output_dir, _metadata_for("sales.csv"))

    assert processor.processed_paths == [str(original_csv.resolve())]
