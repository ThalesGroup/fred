"""Prepare private, anonymous evidence for the three public GDPval tasks."""

import base64
import json
import os
import shutil
import subprocess
import tempfile
from collections import Counter
from pathlib import Path
from urllib.parse import quote
from zipfile import ZipFile

import pyarrow.parquet as pq
import yaml
from openpyxl import load_workbook

from .download import digest, download
from .public_office import GDP, GDP_INDEX_SHA256, SELECTION


def references(root, case):
    key = case["provenance"]["task_id"]
    index = root / "data/office/cache/gdp.parquet"
    if digest(index) != GDP_INDEX_SHA256:
        raise ValueError("Unexpected GDPval revision")
    (row,) = pq.read_table(index, filters=[("task_id", "=", key)]).to_pylist()
    (remote,) = row["deliverable_files"]
    if Path(remote).parts[:1] != ("deliverable_files",) or ".." in Path(remote).parts:
        raise ValueError(remote)
    if row["prompt"] != case["prompt"]:
        raise ValueError("Changed GDPval prompt")
    pins = yaml.safe_load(SELECTION.read_text())["gold_sha256"]
    gold = download(
        GDP + "/" + quote(remote),
        root / "data/office" / case["id"] / "private" / Path(remote).name,
        pins[remote],
    )
    return gold, json.loads(row["rubric_json"])


def text(value):
    return dict(type="input_text", text=value)


def activity_hours(path):
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        rows = iter(book.active.values)
        if tuple(next(rows)) != (
            "Job Role",
            "Service",
            "Activity",
            "Activity Date - Old",
            "Activity Hours",
        ):
            raise ValueError("Unsupported source spreadsheet")
        hours = Counter()
        for _, _, activity, _, value in rows:
            hours[activity] += value
        return text(
            f"Source hours summed across all rows by activity (total {hours.total()}): {dict(hours)}"
        )
    finally:
        book.close()


def cells(path):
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
        return text("\n".join(lines))
    finally:
        book.close()
        cached.close()


def run(*args):
    env = os.environ.copy()
    env.pop("OPENAI_API_KEY", None)
    return subprocess.run(
        args, check=True, capture_output=True, timeout=100, env=env
    ).stdout


def evidence(path, *, preview=False):
    suffix = path.suffix.lower()
    parts = [text("File type " + suffix)]
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        src = folder / ("document" + suffix)
        shutil.copyfile(path, src)
        pdf = src.with_suffix(".pdf")
        if suffix != ".pdf":
            with ZipFile(src) as z:
                if sum(i.file_size for i in z.infolist()) > 64 * 1024**2:
                    raise ValueError("Oversized Office package")
                if any("vbaproject" in n.lower() for n in z.namelist()):
                    raise ValueError("Macro project")
            export = (
                'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}'
                if suffix == ".xlsx"
                else "pdf"
            )
            run(
                "libreoffice",
                "-env:UserInstallation=" + (folder / "profile").as_uri(),
                "--headless",
                "--convert-to",
                export,
                "--outdir",
                tmp,
                src,
            )
        if preview:
            shutil.copyfile(pdf, path.with_suffix(".pdf"))
        if suffix == ".xlsx":
            parts.append(cells(src))
        parts.append(
            text(
                "Rendered text (form feeds separate pages)\n"
                + run("pdftotext", "-layout", pdf, "-").decode()
            )
        )
        run(
            "pdftoppm",
            "-l",
            "33",
            "-scale-to",
            "1280",
            "-jpeg",
            "-jpegopt",
            "quality=90",
            pdf,
            folder / "page",
        )
        pages = sorted(
            folder.glob("page-*.jpg"), key=lambda p: int(p.stem.split("-")[-1])
        )
        if not 1 <= len(pages) <= 32:
            raise ValueError("Expected 1-32 pages")
        for i, page in enumerate(pages, 1):
            parts.extend(
                [
                    text(f"Page {i} of {len(pages)}"),
                    dict(
                        type="input_image",
                        detail="high",
                        image_url="data:image/jpeg;base64,"
                        + base64.b64encode(page.read_bytes()).decode(),
                    ),
                ]
            )
    return parts


def sources(case):
    parts = [text("Original request\n" + case["prompt"])]
    for name in case["inputs"]:
        path = Path(name)
        if digest(path) != case["files"][path.name]:
            raise ValueError("Changed input")
        parts.append(text("Source " + path.name))
        parts.extend(
            [activity_hours(path)] if path.suffix == ".xlsx" else evidence(path)
        )
    return parts
