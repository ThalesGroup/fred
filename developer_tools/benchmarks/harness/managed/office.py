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
