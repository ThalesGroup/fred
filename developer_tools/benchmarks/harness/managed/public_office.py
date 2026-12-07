"""Import original office tasks. Only paths in inputs may be sent to Fred."""

import argparse
import json
import math
from pathlib import Path
import tarfile
from urllib.parse import quote
from zipfile import BadZipFile, ZipFile

from openpyxl import load_workbook
from openpyxl.utils.cell import range_boundaries
import pyarrow.parquet as pq
import yaml

from managed.artifacts import final_files
from managed.download import digest, download

SELECTION = Path(__file__).with_suffix(".yaml")
SHEET = "https://huggingface.co/datasets/KAKA22/SpreadsheetBench/resolve/ab0b742b0fc95b946f212d80ac7771b5531272e4"
GDP = "https://huggingface.co/datasets/openai/gdpval/resolve/11e7900cdcac61bc4daf59e65feb238acda98fbf"
GDP_INDEX_SHA256 = "f8422fab9b21d90c0ee5f0659842ab666d418cb8940842918f9f4b0df7ae0202"
ARCHIVE = "spreadsheetbench_verified_400"
PARTS = {
    ".docx": "word/document.xml",
    ".xlsx": "xl/workbook.xml",
    ".pptx": "ppt/presentation.xml",
}


def indexes(root):
    cache = root / "cache"
    archive = download(
        f"{SHEET}/{ARCHIVE}.tar.gz",
        cache / "verified.tar.gz",
        "10ef893dd29cb13ab97143ea787e68cdc9574a13873ab9a54e50b31dc03fc949",
    )
    parquet = download(
        f"{GDP}/data/train-00000-of-00001.parquet",
        cache / "gdp.parquet",
        GDP_INDEX_SHA256,
    )
    with tarfile.open(archive) as source:
        sheets = json.load(source.extractfile(f"{ARCHIVE}/dataset.json"))
    return (
        archive,
        {str(r["id"]): r for r in sheets},
        {r["task_id"]: r for r in pq.read_table(parquet).to_pylist()},
    )


def sheet_case(root, source, key, row):
    case_id = f"spreadsheetbench-{key}"
    folder = root / case_id
    paths = []
    for kind, role in [("init", "inputs"), ("golden", "private")]:
        name = f"1_{key}_{kind}.xlsx"
        path = folder / role / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with source.extractfile(f"{ARCHIVE}/spreadsheet/{key}/{name}") as stream:
            path.write_bytes(stream.read())
        paths.append(path)
    original, golden = paths
    label, _, cells = row["answer_position"].rpartition("!")
    book = load_workbook(golden, read_only=True)
    try:
        sheet = (
            label.strip("'").replace("''", "'")
            or row.get("answer_sheet")
            or book.active.title
        )
        if sheet not in book.sheetnames or None in range_boundaries(cells):
            raise ValueError(f"Unsupported answer range for {key}")
    finally:
        book.close()
    return dict(
        id=case_id,
        prompt=row["instruction"]
        + f"\n\nReturn the completed XLSX workbook. Target range: '{sheet}'!{cells}.",
        inputs=[str(original)],
        provenance=dict(
            benchmark="SpreadsheetBench Verified",
            source=SHEET,
            task_id=key,
            variant=1,
            license="CC-BY-SA-4.0",
            input_sha256=digest(original),
            golden_sha256=digest(golden),
            adaptation="Appended workbook delivery instruction and upstream answer range. Compare target values only.",
        ),
        metadata=dict(golden=str(golden), sheet=sheet, cells=cells),
    )


def gdp_case(root, key, row, hashes):
    case_id = f"gdpval-{key}"
    folder = root / case_id
    rubric = folder / "private" / "rubric.txt"
    rubric.parent.mkdir(parents=True, exist_ok=True)
    rubric.write_text(row["rubric_pretty"], encoding="utf8")
    references = {}
    for remote in row["reference_files"]:
        name = Path(remote).name
        if (
            not remote.startswith("reference_files/")
            or name in references
            or ".." in Path(remote).parts
        ):
            raise ValueError(f"Ambiguous or invalid GDPval reference {remote}")
        references[name] = download(
            f"{GDP}/{quote(remote)}", folder / "inputs" / name, hashes.get(remote)
        )
    suffixes = [Path(s).suffix.lower() for s in row["deliverable_files"]]
    if len(suffixes) != 1 or suffixes[0] not in PARTS:
        raise ValueError(f"{key} needs a custom deliverable check")
    return dict(
        id=case_id,
        prompt=row["prompt"],
        inputs=list(map(str, references.values())),
        provenance=dict(
            benchmark="GDPval",
            source=GDP,
            task_id=key,
            license="Unspecified on dataset card",
            input_sha256={name: digest(path) for name, path in references.items()},
            rubric_sha256=digest(rubric),
        ),
        metadata=dict(rubric=str(rubric), suffix=suffixes[0]),
    )


def prepare(root: Path, selection: Path = SELECTION) -> list[dict]:
    root = root.resolve() / "office"
    choices = yaml.safe_load(selection.read_text())
    archive, sheets, gdp = indexes(root)
    with tarfile.open(archive) as source:
        cases = [
            sheet_case(root, source, str(k), sheets[str(k)])
            for k in choices.get("spreadsheetbench", [])
        ]
    cases.extend(
        gdp_case(root, k, gdp[k], choices.get("reference_sha256", {}))
        for k in choices.get("gdpval", [])
    )
    return cases


def equal(actual, expected):
    if type(actual) in (int, float) and type(expected) in (int, float):
        return math.isclose(actual, expected, rel_tol=1e-9, abs_tol=1e-8)
    return type(actual) is type(expected) and actual == expected


def target_values(path, meta, cached):
    book = load_workbook(path, data_only=cached)
    sheet = book[meta["sheet"]]
    x, y, x2, y2 = range_boundaries(meta["cells"])
    return [
        (cell.value, cell.data_type)
        for row in sheet.iter_rows(min_row=y, max_row=y2, min_col=x, max_col=x2)
        for cell in row
    ]


def compare(path, meta):
    expected = target_values(Path(meta["golden"]), meta, True)
    try:
        actual = target_values(path, meta, True)
        raw = target_values(path, meta, False)
    except (BadZipFile, KeyError, ValueError, OSError):
        return False
    pending = False
    for (value, kind), (_, source_kind), (gold, _) in zip(
        actual, raw, expected, strict=True
    ):
        if source_kind == "f" and value is None:
            pending = True
        elif kind == "e" or not equal(value, gold):
            return False
    return None if pending else True


def grade(case: dict, answer: str, outputs: Path) -> dict[str, bool | None]:
    meta = case["metadata"]
    suffix = meta.get("suffix", ".xlsx")
    files = final_files(outputs, suffix)
    if not files:
        return {"office_artifact": False}
    if len(files) > 1:
        return {"select_final_artifact_for_review": None}
    try:
        with ZipFile(files[0]) as package:
            if PARTS[suffix] not in package.namelist():
                return {"office_artifact": False}
    except BadZipFile:
        return {"office_artifact": False}
    if "rubric" in meta:
        return {"office_artifact": True, "review_official_rubric": None}
    return {"office_artifact": True, "target_values": compare(files[0], meta)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs/data"))
    parser.add_argument("--selection", type=Path, default=SELECTION)
    parser.add_argument("--catalog", action="store_true")
    args = parser.parse_args()
    if args.catalog:
        _, sheets, gdp = indexes(args.root.resolve() / "office")
        for key, row in sheets.items():
            print(
                json.dumps(
                    dict(
                        benchmark="spreadsheetbench",
                        id=key,
                        instruction=row["instruction"],
                        target=row["answer_position"],
                    )
                )
            )
        for key, row in gdp.items():
            print(
                json.dumps(
                    dict(
                        benchmark="gdpval",
                        id=key,
                        prompt=row["prompt"],
                        references=row["reference_files"],
                        outputs=row["deliverable_files"],
                    )
                )
            )
    else:
        print(json.dumps(prepare(args.root, args.selection), indent=2))
