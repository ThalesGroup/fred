"""SpreadsheetBench Verified import and target-cell grading."""

import json
import math
import tarfile
from pathlib import Path
from zipfile import BadZipFile

from openpyxl import load_workbook
from openpyxl.utils.cell import range_boundaries
from runner.contracts import Config, Evaluation, Result, Task
from runner.download import digest, download, read_selection, verified_reference
from runner.office import submission

SELECTION = Path(__file__).with_name("selection.yaml")
SHEET = "https://huggingface.co/datasets/KAKA22/SpreadsheetBench/resolve/ab0b742b0fc95b946f212d80ac7771b5531272e4"
ARCHIVE = "spreadsheetbench_verified_400"


def indexes(root):
    cache = root / "cache"
    archive = download(
        f"{SHEET}/{ARCHIVE}.tar.gz",
        cache / "verified.tar.gz",
        "10ef893dd29cb13ab97143ea787e68cdc9574a13873ab9a54e50b31dc03fc949",
    )
    with tarfile.open(archive) as source:
        sheets = json.load(source.extractfile(f"{ARCHIVE}/dataset.json"))
    return archive, {str(r["id"]): r for r in sheets}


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


def prepare(config: Config) -> list[Task]:
    root, selection = config.root, config.selection
    root = root.resolve() / "office"
    choices = read_selection(SELECTION) if selection is None else selection
    archive, sheets = indexes(root)
    with tarfile.open(archive) as source:
        cases = [
            sheet_case(root, source, str(k), sheets[str(k)])
            for k in choices.get("spreadsheetbench", [])
        ]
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


def evaluate(task: Task, result: Result) -> Evaluation:
    case, outputs = task, result.outputs
    path, checks = submission(outputs, ".xlsx")
    if path:
        checks["target_values"] = compare(path, case["metadata"])
    return Evaluation(checks, {})


def expected_output(case):

    meta = case["metadata"]
    values = target_values(verified_reference(case, "golden"), meta, True)
    return dict(
        sheet=meta["sheet"],
        cells=meta["cells"],
        values=json.loads(json.dumps(values, default=str)),
    )


def validate_replay(task: Task) -> None:
    verified_reference(task, "golden")
