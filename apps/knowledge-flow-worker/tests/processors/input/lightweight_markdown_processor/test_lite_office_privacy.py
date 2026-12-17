# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import logging
from types import SimpleNamespace

import pytest
from docx import Document

from knowledge_flow_worker.core.processors.input.common.base_input_processor import InputConversionError
from knowledge_flow_worker.core.processors.input.lightweight_markdown_processor.lite_docx_to_md_processor import LiteDocxMarkdownProcessor, LiteDocxToMdProcessor
from knowledge_flow_worker.core.processors.input.lightweight_markdown_processor.lite_pptx_to_md_processor import LitePptxMarkdownProcessor


@pytest.mark.parametrize("fallback", [False, True])
def test_docx_extraction_logs_neither_filename_nor_content(tmp_path, caplog, fallback):
    path = tmp_path / "private-customer-deal.docx"
    document = Document()
    document.add_paragraph("private document contents")
    document.save(path)
    processor = LiteDocxToMdProcessor.__new__(LiteDocxToMdProcessor)
    processor._md = SimpleNamespace(convert=lambda _: SimpleNamespace(text="" if fallback else "private document contents"))
    caplog.set_level(logging.DEBUG)
    result = processor.extract(path)
    assert "private document contents" in result.markdown
    assert "private" not in caplog.text
    assert str(tmp_path) not in caplog.text


@pytest.mark.parametrize("processor_type", [LiteDocxMarkdownProcessor, LitePptxMarkdownProcessor])
def test_office_extraction_error_does_not_log_or_chain_private_details(processor_type, tmp_path, caplog):
    def fail(*args):
        raise ValueError("private-customer-deal: private contents")

    processor = processor_type.__new__(processor_type)
    processor._lite = SimpleNamespace(extract=fail)
    with pytest.raises(InputConversionError) as caught:
        processor.convert_file_to_markdown(tmp_path / "private-customer-deal.docx", tmp_path / "output", "synthetic-document")
    assert "private" not in str(caught.value)
    assert caught.value.__suppress_context__
    assert "private" not in caplog.text
    assert all(record.exc_info is None for record in caplog.records)
