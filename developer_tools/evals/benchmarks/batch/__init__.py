"""Original synthetic procurement reviews. No private team data or tools."""

import re
from contextlib import closing
from datetime import datetime
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile, ZipInfo

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from runner.artifacts import final_files
from runner.contracts import Config, Evaluation, Result, Task
from runner.download import digest

VERSION = 1

METHOD = """Review every requirement in the attached hotel display procurement register.
The buyer needs one Excel workbook with a sheet named Review. Put the headers
ID, Decision, Evidence, Value in the first row. Include each ID exactly once.

Use only signed statements. A newer signed revision supersedes older ones.
Ignore estimates and missing statements. If neither statement qualifies, report
UNKNOWN with evidence NONE and leave Value blank. If both qualify at the same
revision, use BOTH. If they disagree after unit conversion, report CONFLICT
with evidence BOTH and leave Value blank.

Otherwise record the controlling evidence (A, B or BOTH) and its numeric
value in the requirement's unit, without the unit label. One second is 1000 ms,
one hour is 60 minutes and one GB is 1000 MB. Use PASS when the value meets
the inclusive limit and FAIL otherwise. Return the completed workbook."""

# Metric, limit direction, requirement unit, alternative unit, conversion factor.
MEASURES = (
    ("Cold start", "maximum", "ms", "seconds", 1000),
    ("Channel change", "maximum", "ms", "seconds", 1000),
    ("Offline playback", "minimum", "minutes", "hours", 60),
    ("Support response", "maximum", "minutes", "hours", 60),
    ("Media storage", "minimum", "MB", "GB", 1000),
)


def requirement(index):
    # Independent bytes keep the shorter suite a stable prefix of the longer one.
    bits = sha256(f"hotel-display-v{VERSION}/{index}".encode()).digest()
    key = f"R{index:04d}"
    metric, direction, unit, alternative, factor = MEASURES[bits[0] % len(MEASURES)]
    step = factor // 4
    limit = (4 + bits[1] % 28) * step
    statements = []
    signed = {}
    for i, label in enumerate("AB"):
        offset, rev, status, format_bit = bits[2 + 4 * i : 6 + 4 * i]
        value = limit + (offset % 5 - 2) * step
        revision = 1 + rev % 3
        if status % 8 == 0:
            statements.append("No statement")
            continue
        kind = "Estimate" if status % 8 < 3 else "Signed"
        if kind == "Signed":
            signed[label] = (revision, value)
        amount = (
            f"{value / factor:g} {alternative}" if format_bit % 2 else f"{value} {unit}"
        )
        statements.append(f"{kind} revision {revision}, {amount}")
    row = (key, f"{metric}, {direction} {limit} {unit}", *statements)
    if not signed:
        return row, ("UNKNOWN", "NONE", None)
    latest = max(rev for rev, _ in signed.values())
    current = {label: value for label, (rev, value) in signed.items() if rev == latest}
    if len(set(current.values())) > 1:
        return row, ("CONFLICT", "BOTH", None)
    value = next(iter(current.values()))
    meets = value <= limit if direction == "maximum" else value >= limit
    evidence = "BOTH" if len(current) == 2 else next(iter(current))
    return row, ("PASS" if meets else "FAIL", evidence, value)


def fixture(size, path):
    book = Workbook()
    book.properties.created = datetime(2025, 1, 1)
    sheet = book.active
    sheet.title = "Requirements"
    sheet.append(("ID", "Requirement", "A", "B"))
    for cell, width in zip(sheet[1], (13, 44, 36, 36), strict=True):
        sheet.column_dimensions[cell.column_letter].width = width
        cell.fill = PatternFill("solid", fgColor="19465B")
        cell.font = Font(color="FFFFFF", bold=True)
        cell.alignment = Alignment(vertical="center")
    sheet.row_dimensions[1].height = 22
    sheet.freeze_panes = "B2"
    for index in range(1, size + 1):
        sheet.append(requirement(index)[0])
    sheet.auto_filter.ref = sheet.dimensions
    data = BytesIO()
    book.save(data)
    # openpyxl stamps core.xml on save and zipfile timestamps every member.
    with ZipFile(data) as source, ZipFile(path, "w") as target:
        for name in sorted(source.namelist()):
            content = source.read(name)
            if name == "docProps/core.xml":
                content = re.sub(
                    rb"(<dcterms:modified[^>]*>)[^<]+",
                    rb"\g<1>2025-01-01T00:00:00Z",
                    content,
                )
            target.writestr(ZipInfo(name), content, compress_type=ZIP_DEFLATED)


def prepare(config: Config) -> list[Task]:
    root, keys = config.root, config.keys
    folder = root.resolve() / "batch"
    folder.mkdir(parents=True, exist_ok=True)
    cases = []
    for size in (80, 500):
        path = folder / f"requirements-{size}.xlsx"
        fixture(size, path)
        cases.append(
            dict(
                id=f"batch-{size}",
                prompt=METHOD,
                inputs=[str(path)],
                provenance=dict(
                    benchmark="Fred synthetic hotel display review",
                    # Stable provenance ID used to compare previously saved runs.
                    source="managed/batch.py",
                    version=VERSION,
                    input_sha256=digest(path),
                ),
                metadata=dict(size=size, suffix=".xlsx"),
            )
        )
    if "batch-80-guided" in keys:
        cases.append(guided(cases[0]))
    return cases


def norm(value):
    return str(value or "").strip().upper()


UNCACHED = object()
MAX_ROWS = 5001
MAX_COLUMNS = 50
MAX_BYTES = 16 * 1024 * 1024


class ReviewLimit(Exception):
    """A workbook beyond the local reader's limits needs manual review."""


def sheet_rows(book):
    sheet = next((s for s in book if norm(s.title) == "REVIEW"), None)
    if sheet is None:
        return
    if (sheet.max_row or 0) > MAX_ROWS or (sheet.max_column or 0) > MAX_COLUMNS:
        raise ReviewLimit
    # Writers can omit or understate dimensions. Stream actual rows with a
    # fixed width and stop at the first overflow instead of expanding gaps.
    sheet.reset_dimensions()
    for i, row in enumerate(sheet.iter_rows(max_col=MAX_COLUMNS + 1), start=1):
        if i > MAX_ROWS or row[-1].value is not None:
            raise ReviewLimit
        yield row[:-1]


def read_rows(path):
    with ZipFile(path) as archive:
        if sum(item.file_size for item in archive.infolist()) > MAX_BYTES:
            raise ReviewLimit
    with (
        closing(
            load_workbook(path, read_only=True, data_only=True, keep_links=False)
        ) as cached,
        closing(
            load_workbook(path, read_only=True, data_only=False, keep_links=False)
        ) as raw,
    ):
        pairs = zip(sheet_rows(cached), sheet_rows(raw), strict=True)
        values, formulas = next(pairs, ((), ()))
        if any(
            f.data_type == "f" and v.value is None
            for v, f in zip(values, formulas, strict=True)
        ):
            return None, True
        header = [norm(cell.value) for cell in values]
        fields = ("ID", "DECISION", "EVIDENCE", "VALUE")
        if any(header.count(k) != 1 for k in fields):
            return None, False
        indexes = [header.index(k) for k in fields]
        rows = []
        pending = False
        for values, formulas in pairs:
            if all(cell.value in (None, "") for cell in formulas):
                continue
            row = tuple(
                UNCACHED
                if formulas[i].data_type == "f" and values[i].value is None
                else values[i].value
                for i in indexes
            )
            pending |= UNCACHED in row
            rows.append(row)
        return rows, pending


def metrics(case: dict, outputs: Path) -> dict:
    size = case["metadata"]["size"]
    expected = {
        row[0]: result for row, result in (requirement(i) for i in range(1, size + 1))
    }
    files = final_files(outputs, ".xlsx")
    pending = limited = False
    try:
        rows, pending = read_rows(files[0]) if len(files) == 1 else (None, False)
    except ReviewLimit:
        rows = None
        limited = True
    except (BadZipFile, OSError, KeyError, ValueError, SyntaxError):
        rows = None
    seen = {}
    extra = 0
    for key, decision, evidence, value in rows or []:
        key = norm(key)
        if key not in expected:
            extra += 1
            continue
        seen.setdefault(key, []).append((norm(decision), norm(evidence), value))
    correct = decisions = unknown_correct = 0
    for key, answers in seen.items():
        if len(answers) != 1:
            continue
        decision, evidence, value = answers[0]
        want, source, number = expected[key]
        if decision == want:
            decisions += 1
            valid = (
                value in (None, "")
                if number is None
                else type(value) in (int, float) and value == number
            )
            if evidence == source and valid:
                correct += 1
                unknown_correct += int(want in ("UNKNOWN", "CONFLICT"))
    return dict(
        workbooks=len(files),
        uncached_formula=int(pending),
        reader_limit=int(limited),
        valid_sheet=int(rows is not None),
        expected=size,
        covered=len(seen),
        coverage=len(seen) / size,
        reviewed=sum(
            len(items) == 1 and items[0][0] in ("PASS", "FAIL", "UNKNOWN", "CONFLICT")
            for items in seen.values()
        ),
        missing=size - len(seen),
        duplicates=sum(len(items) - 1 for items in seen.values()),
        unexpected=extra,
        decisions_correct=decisions,
        correct=correct,
        correct_fraction=correct / size,
        uncertain_expected=sum(
            d in ("UNKNOWN", "CONFLICT") for d, _, _ in expected.values()
        ),
        uncertain_correct=unknown_correct,
    )


def grade(case: dict, answer: str, outputs: Path) -> dict[str, bool | None]:
    return evaluate(case, Result(answer, outputs)).checks


def evaluate(task: Task, result: Result) -> Evaluation:
    case, outputs = task, result.outputs
    m = metrics(case, outputs)
    return Evaluation(checks(m), m)


def checks(m):
    if m["workbooks"] > 1:
        return {"select_final_artifact_for_review": None}
    if m["uncached_formula"]:
        return {"review_uncached_formula": None}
    if m["reader_limit"]:
        return {"review_large_workbook": None}
    return dict(
        review_sheet=bool(m["valid_sheet"]),
        all_ids_once=not (m["missing"] or m["duplicates"] or m["unexpected"]),
        decisions=m["decisions_correct"] == m["expected"],
        evidence_and_values=m["correct"] == m["expected"],
        uncertainty=m["uncertain_correct"] == m["uncertain_expected"],
    )


def guided(case):
    """Optional intervention. Only the visible user request changes."""
    if case["id"] != "batch-80":
        raise ValueError("The guided probe uses the 80-row register")
    instruction = """For this review, delegate four independent batches to subagents,
one for each consecutive group of 20 IDs. Give each worker the methodology
and access to its evidence. Ask each to save its results in a separate file
in the shared conversation filesystem and return the path and a short status.
Combine their work into the requested workbook and verify coverage. If a step
is unavailable, explain the limitation and finish as much as possible."""
    return dict(
        case,
        id="batch-80-guided",
        prompt=case["prompt"] + "\n\n" + instruction,
        provenance={
            **case["provenance"],
            "intervention": "Explicit user request for four delegated batches and file handoff",
        },
    )


def validate_replay(case):
    if case["provenance"].get("version") != VERSION:
        raise ValueError("Unsupported batch fixture version")
    if digest(Path(case["inputs"][0])) != case["provenance"]["input_sha256"]:
        raise ValueError("Changed batch input")


def expected_output(case):
    if case["provenance"].get("version") != VERSION:
        raise ValueError("Unsupported batch fixture version")
    return {
        f"R{i:04d}": requirement(i)[1] for i in range(1, case["metadata"]["size"] + 1)
    }
