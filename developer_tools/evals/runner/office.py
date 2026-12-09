"""Shared structural checks for Office submissions."""

from zipfile import BadZipFile, ZipFile

from .artifacts import final_files

PARTS = {
    ".docx": "word/document.xml",
    ".xlsx": "xl/workbook.xml",
    ".pptx": "ppt/presentation.xml",
}


def submission(outputs, suffix):
    files = final_files(outputs, suffix)
    if not files:
        return None, {"office_artifact": False}
    if len(files) > 1:
        return None, {"select_final_artifact_for_review": None}
    try:
        with ZipFile(files[0]) as package:
            if PARTS[suffix] not in package.namelist():
                return None, {"office_artifact": False}
    except BadZipFile:
        return None, {"office_artifact": False}
    return files[0], {"office_artifact": True}


def workbook_text(path):
    from openpyxl import load_workbook

    book = load_workbook(path, read_only=True)
    cached = load_workbook(path, read_only=True, data_only=True)
    try:
        lines = []
        for sheet in book:
            lines.append("Sheet " + sheet.title)
            if (sheet.max_row or 0) * (sheet.max_column or 0) > 100000:
                raise ValueError("Oversized workbook")
            for row, values in zip(sheet.rows, cached[sheet.title].values, strict=True):
                for cell, value in zip(row, values, strict=True):
                    if cell.value is not None:
                        extra = f" cached={value!r}" if cell.data_type == "f" else ""
                        lines.append(
                            f"{cell.coordinate} {cell.value!r}{extra} format={cell.number_format}"
                        )
        return "\n".join(lines)
    finally:
        book.close()
        cached.close()
