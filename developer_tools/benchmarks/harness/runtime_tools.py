"""Shared input access and text submission for small, trusted benchmark fixtures."""

import json
import subprocess
from pathlib import Path

from langchain_core.tools import BaseTool, tool


def extract(path: Path) -> str:
    if path.suffix.lower() == ".pdf":
        return subprocess.check_output(
            ["pdftotext", "-layout", str(path.resolve()), "-"], timeout=30
        ).decode()
    if path.suffix.lower() == ".xlsx":
        from openpyxl import load_workbook

        workbook = load_workbook(path, read_only=True)
        try:
            return json.dumps(
                {sheet.title: list(sheet.values) for sheet in workbook},
                ensure_ascii=False,
                default=str,
            )
        finally:
            workbook.close()
    return path.read_text(encoding="utf-8")


def fixture_tools(inputs: Path, outputs: Path) -> tuple[BaseTool, ...]:
    # Resolve only files staged by the runner. No model-provided path is opened.
    documents = {
        path.relative_to(inputs).as_posix(): extract(path)
        for path in sorted(inputs.rglob("*"))
        if path.is_file() and path.resolve().is_relative_to(inputs.resolve())
    }

    @tool
    def list_inputs() -> str:
        """List all task filenames and their extracted character counts."""
        return json.dumps({name: len(text) for name, text in documents.items()})

    @tool
    def read_input(filename: str, offset: int = 0) -> str:
        """Read up to 16000 characters from a task file at a zero-based character offset. PDF is extracted text, XLSX is sheet rows."""
        if filename not in documents or offset < 0:
            return "Unknown filename or negative offset. Use list_inputs."
        return documents[filename][offset : offset + 16000]

    @tool
    def search_inputs(query: str) -> str:
        """Find a case-insensitive literal substring in task files. Returns filenames and excerpts."""
        hits = []
        for name, text in documents.items():
            for line in text.splitlines():
                pos = line.casefold().find(query.casefold())
                if pos >= 0:
                    hits.append(f"{name}: {line[max(0, pos - 120) : pos + 200]}")
                    if len(hits) == 25:
                        return "\n".join(hits) + "\nResults limited to 25 matches."
        return "\n".join(hits) or "No matching lines."

    @tool
    def submit_text(filename: str, content: str) -> str:
        """Save or replace one UTF-8 text deliverable (.md, .txt, .csv or .json). Use a plain filename. Binary and encoded office files are unsupported."""
        name = Path(filename)
        if (
            name.name != filename
            or name.suffix.lower() not in {".md", ".txt", ".csv", ".json"}
            or len(filename.encode()) > 240
            or "\x00" in filename
            or len(content.encode()) > 1_000_000
        ):
            return "Invalid text filename, format or size."
        target = outputs / filename
        if target.is_symlink():
            return "Invalid destination."
        target.write_text(content, encoding="utf-8")
        return f"Submitted {filename}"

    return list_inputs, search_inputs, read_input, submit_text
