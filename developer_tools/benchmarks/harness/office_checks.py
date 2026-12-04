"""Read literal deliverables. Never execute formulas or macros."""

import re
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from openpyxl import load_workbook


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeError):
        return ""


def latest(path: Path) -> Path:
    """Fred appends -vN on revision. Grade the highest matching version."""
    candidates = {1: path}
    for revision in path.parent.glob(f"{path.stem}-v*.xlsx"):
        match = re.fullmatch(r".+-v([1-9][0-9]*)", revision.stem)
        if match and int(match[1]) > 1:
            candidates[int(match[1])] = revision
    return candidates[max(candidates)]


def workbook(path: Path) -> dict[str, list[tuple]]:
    path = latest(path)
    try:
        with ZipFile(path) as archive:
            if sum(entry.file_size for entry in archive.infolist()) > 8_000_000:
                return {}
        book = load_workbook(path, read_only=True, keep_links=False)
        try:
            sheets = {}
            for sheet in book:
                if (sheet.max_row or 0) > 100 or (sheet.max_column or 0) > 32:
                    return {}
                # Excel displays empty strings as blanks. Booleans must not grade as 0 or 1.
                rows = list(sheet.values)
                if any(isinstance(cell, bool) for row in rows for cell in row):
                    return {}
                sheets[sheet.title] = [
                    tuple(None if cell == "" else cell for cell in row) for row in rows
                ]
            return sheets
        finally:
            book.close()
    except (OSError, BadZipFile, ValueError, KeyError):
        return {}
