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

import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from docx import Document
from fred_core.documents.document_structures import DocumentMetadata
from PIL import Image

from knowledge_flow_backend.core.processors.input.common.base_input_processor import InputValidationError
from knowledge_flow_backend.core.processors.input.docx_markdown_processor import docx_markdown_processor as docx_module
from knowledge_flow_backend.core.processors.input.docx_markdown_processor.docx_markdown_processor import (
    DocxMarkdownProcessor,
)


@pytest.fixture
def processor():
    return DocxMarkdownProcessor()


@pytest.fixture
def samples_path():
    return Path(__file__).parent / "assets"


@pytest.mark.asyncio
async def test_process_docx_file(processor: DocxMarkdownProcessor, samples_path):
    test_docx_path = samples_path / "sample.docx"

    metadata = processor.process_metadata(test_docx_path, [], "uploads")
    assert isinstance(metadata, DocumentMetadata)
    assert metadata.document_uid
    assert metadata.document_name == "sample.docx"

    with tempfile.TemporaryDirectory() as tmpdir:
        output_dir = Path(tmpdir)

        result = processor.convert_file_to_markdown(
            test_docx_path,
            output_dir,
            metadata.document_uid,  # ✅ now access attribute, not dict key
        )

        assert "md_file" in result
        assert output_dir.exists()


def test_metadata_opens_each_docx_once_without_caching(processor, tmp_path, monkeypatch):
    """Concurrent uploads sharing a processor must parse each input once and keep metadata separate."""
    open_document = Mock(wraps=Document)
    monkeypatch.setattr(docx_module, "Document", open_document)

    paths = []
    for title in ("First", "Second"):
        path = tmp_path / f"{title}.docx"
        doc = Document()
        doc.core_properties.title = title
        doc.save(path)
        paths.append(path)

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(processor.process_metadata, path, [], "uploads") for path in paths]
        assert [future.result().title for future in futures] == ["First", "Second"]

    assert open_document.call_count == 2
    assert all(call.args[0].closed for call in open_document.call_args_list)


def test_process_docx_accepts_relationship_defined_main_part(processor, tmp_path):
    """A parser-readable package must also reach Markdown conversion when its main part has another name."""
    original = tmp_path / "original.docx"
    renamed = tmp_path / "renamed.docx"
    doc = Document()
    doc.core_properties.title = "Nonstandard main part"
    doc.add_paragraph("Readable renamed document body")
    doc.save(original)

    with ZipFile(original) as source, ZipFile(renamed, "w", ZIP_DEFLATED) as target:
        for name in source.namelist():
            content = source.read(name)
            if name in ("[Content_Types].xml", "_rels/.rels"):
                content = content.replace(b"word/document.xml", b"word/document2.xml")
            name = name.replace("word/document.xml", "word/document2.xml").replace("word/_rels/document.xml.rels", "word/_rels/document2.xml.rels")
            target.writestr(name, content)

    metadata = processor.process_metadata(renamed, [], "uploads")

    assert metadata.title == "Nonstandard main part"
    result = processor.convert_file_to_markdown(renamed, tmp_path / "output", metadata.document_uid)
    assert "Readable renamed document body" in Path(result["md_file"]).read_text()


@pytest.mark.parametrize("kind", ["not_zip", "incomplete_package", "invalid_xml", "ole"])
def test_invalid_docx_fails_with_logged_actionable_error(processor, tmp_path, caplog, kind):
    path = tmp_path / "broken.docx"
    if kind == "not_zip":
        path.write_bytes(b"not a document")
    elif kind == "ole":
        path.write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 512)
    elif kind == "incomplete_package":
        with ZipFile(path, "w") as package:
            package.writestr("word/document.xml", "<invalid/>")
    else:
        original = tmp_path / "original.docx"
        Document().save(original)
        with ZipFile(original) as source, ZipFile(path, "w") as target:
            for name in source.namelist():
                target.writestr(name, b"<broken" if name == "word/document.xml" else source.read(name))

    with pytest.raises(InputValidationError) as caught:
        processor.process_metadata(path, [], "uploads")

    message = str(caught.value)
    assert "broken.docx" in message
    assert str(tmp_path) not in message
    assert "PDF" in message
    assert "encrypted" in message if kind == "ole" else "damaged" in message
    cause = caught.value.__cause__
    assert cause is not None
    record = next(record for record in caplog.records if record.message == "DOCX metadata extraction failed")
    assert record.exc_info is not None
    assert record.exc_info[1] is cause
    assert record.file_type == "docx"
    assert record.error_type == type(cause).__name__


def test_docx_memory_error_is_reported_without_retry(processor, tmp_path, monkeypatch):
    path = tmp_path / "large.docx"
    path.write_bytes(b"dummy")
    open_document = Mock(side_effect=MemoryError)
    monkeypatch.setattr(docx_module, "Document", open_document)

    with pytest.raises(InputValidationError, match="not enough memory.*Split"):
        processor.process_metadata(path, [], "uploads")

    open_document.assert_called_once()


def test_convert_docx_skips_non_raster_media_in_cv_mode(processor: DocxMarkdownProcessor, tmp_path, monkeypatch):
    cv_dir = tmp_path / "path-without-marker"
    cv_dir.mkdir(parents=True, exist_ok=True)
    input_docx = cv_dir / "profile_cv.docx"
    input_docx.write_text("dummy", encoding="utf-8")
    output_dir = tmp_path / "output"
    document_uid = "doc-test-uid"

    def fake_subprocess_run(cmd, **_kwargs):
        if cmd and cmd[0] == "pandoc":
            md_path = Path(cmd[cmd.index("-o") + 1])
            media_dir = md_path.parent / "media"
            media_dir.mkdir(parents=True, exist_ok=True)

            Image.new("RGB", (214, 33), (0, 174, 199)).save(media_dir / "image1.png")
            (media_dir / "image9.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"></svg>', encoding="utf-8")

            md_path.write_text(
                f'<img src="{md_path.parent}/media/image1.png">\n<img src="{md_path.parent}/media/image9.svg">\n',
                encoding="utf-8",
            )
        return None

    monkeypatch.setattr(docx_module.subprocess, "run", fake_subprocess_run)

    result = processor.convert_file_to_markdown(input_docx, output_dir, document_uid)

    md_path = Path(result["md_file"])
    md_content = md_path.read_text(encoding="utf-8")

    assert md_path.exists()
    assert f"knowledge-flow/v1/markdown/{document_uid}/media/image1.png" in md_content
    assert f"knowledge-flow/v1/markdown/{document_uid}/media/image9.svg" in md_content


def test_convert_docx_skips_svg_for_cv_without_crash(processor: DocxMarkdownProcessor, tmp_path, monkeypatch):
    cv_dir = tmp_path / "path-without-marker"
    cv_dir.mkdir(parents=True, exist_ok=True)
    input_docx = cv_dir / "profile_cv.docx"
    input_docx.write_text("dummy", encoding="utf-8")
    output_dir = tmp_path / "output"
    document_uid = "doc-test-uid"

    def fake_subprocess_run(cmd, **_kwargs):
        if cmd and cmd[0] == "pandoc":
            md_path = Path(cmd[cmd.index("-o") + 1])
            media_dir = md_path.parent / "media"
            media_dir.mkdir(parents=True, exist_ok=True)
            (media_dir / "image9.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"></svg>', encoding="utf-8")
            md_path.write_text(
                f'<img src="{md_path.parent}/media/image9.svg">\n',
                encoding="utf-8",
            )
        return None

    monkeypatch.setattr(docx_module.subprocess, "run", fake_subprocess_run)

    result = processor.convert_file_to_markdown(input_docx, output_dir, document_uid)
    md_content = Path(result["md_file"]).read_text(encoding="utf-8")

    assert f"knowledge-flow/v1/markdown/{document_uid}/media/image9.svg" in md_content
    assert 'image9.svg" alt=' not in md_content


def test_convert_docx_handles_many_image_extensions(processor: DocxMarkdownProcessor, tmp_path, monkeypatch):
    cv_dir = tmp_path / "path-without-marker"
    cv_dir.mkdir(parents=True, exist_ok=True)
    input_docx = cv_dir / "profile_cv.docx"
    input_docx.write_text("dummy", encoding="utf-8")
    output_dir = tmp_path / "output"
    document_uid = "doc-test-uid"

    tested_extensions = [
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".bmp",
        ".webp",
        ".tif",
        ".tiff",
        ".svg",
        ".ico",
        ".avif",
        ".heic",
        ".jp2",
        ".wmf",
        ".emf",
    ]

    def fake_subprocess_run(cmd, **_kwargs):
        if cmd and cmd[0] == "pandoc":
            md_path = Path(cmd[cmd.index("-o") + 1])
            media_dir = md_path.parent / "media"
            media_dir.mkdir(parents=True, exist_ok=True)

            lines = []
            for ext in tested_extensions:
                media_file = media_dir / f"image_{ext[1:]}{ext}"
                if ext == ".svg":
                    media_file.write_text('<svg xmlns="http://www.w3.org/2000/svg"></svg>', encoding="utf-8")
                elif ext in {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff"}:
                    Image.new("RGB", (214, 33), (0, 174, 199)).save(media_file)
                else:
                    media_file.write_bytes(b"not-an-image")
                lines.append(f'<img src="{md_path.parent}/media/{media_file.name}">')

            escaped_emf = media_dir / "research&development's.emf"
            escaped_emf.write_bytes(b"emf")
            lines.append(f'<img src="{media_dir}/research&amp;development&#39;s.emf">')

            bad_emf = media_dir / "broken.emf"
            bad_emf.write_bytes(b"corrupt")
            # A failed conversion keeps the original reference even if another SVG already exists.
            bad_emf.with_suffix(".svg").write_text("<svg/>", encoding="utf-8")
            lines.append(f'<img src="{bad_emf}">')

            bad_jpg = media_dir / "image_bad.jpg"
            bad_jpg.write_bytes(b"corrupt-jpg")
            lines.append(f'<img src="{md_path.parent}/media/{bad_jpg.name}">')

            md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        elif cmd[0] == "emf2svg-conv":
            source = Path(cmd[cmd.index("-i") + 1])
            target = Path(cmd[cmd.index("-o") + 1])
            target.write_text('<svg xmlns="http://www.w3.org/2000/svg"></svg>', encoding="utf-8")
            if source.name == "broken.emf":
                raise subprocess.CalledProcessError(1, cmd)
        return None

    monkeypatch.setattr(docx_module.subprocess, "run", fake_subprocess_run)

    result = processor.convert_file_to_markdown(input_docx, output_dir, document_uid)
    md_content = Path(result["md_file"]).read_text(encoding="utf-8")

    assert f"knowledge-flow/v1/markdown/{document_uid}/media/image_svg.svg" in md_content
    assert f"knowledge-flow/v1/markdown/{document_uid}/media/image_emf.svg" in md_content
    assert f"knowledge-flow/v1/markdown/{document_uid}/media/broken.emf" in md_content
    assert f"knowledge-flow/v1/markdown/{document_uid}/media/research&amp;development&#39;s.svg" in md_content
    assert (output_dir / "media" / "research&development's.svg").is_file()
    assert not (output_dir / "media" / "research&development's.emf").exists()
    assert (output_dir / "media" / "image_emf.svg").is_file()
    assert not (output_dir / "media" / "image_emf.emf").exists()
    assert (output_dir / "media" / "broken.emf").is_file()
    assert not (output_dir / "media" / "broken.emf.svg").exists()
    assert 'alt="1/5 de maitrise"' not in md_content


def test_convert_docx_does_not_enable_cv_mode_when_only_path_contains_cv(processor: DocxMarkdownProcessor, tmp_path, monkeypatch):
    cv_dir = tmp_path / "path-with-cv-marker"
    cv_dir.mkdir(parents=True, exist_ok=True)
    # Filename does not contain "cv" -> CV mode must not be triggered anymore.
    input_docx = cv_dir / "profile.docx"
    input_docx.write_text("dummy", encoding="utf-8")
    output_dir = tmp_path / "output"
    document_uid = "doc-test-uid"

    def fake_subprocess_run(cmd, **_kwargs):
        if cmd and cmd[0] == "pandoc":
            md_path = Path(cmd[cmd.index("-o") + 1])
            media_dir = md_path.parent / "media"
            media_dir.mkdir(parents=True, exist_ok=True)
            # Skill-bar-like image that would normally be annotated in CV mode.
            Image.new("RGB", (214, 33), (0, 174, 199)).save(media_dir / "image1.png")
            md_path.write_text(
                f'<img src="{md_path.parent}/media/image1.png">\n',
                encoding="utf-8",
            )
        return None

    monkeypatch.setattr(docx_module.subprocess, "run", fake_subprocess_run)

    result = processor.convert_file_to_markdown(input_docx, output_dir, document_uid)
    md_content = Path(result["md_file"]).read_text(encoding="utf-8")

    assert f"knowledge-flow/v1/markdown/{document_uid}/media/image1.png" in md_content
    assert 'alt="1/5 de maitrise"' not in md_content
