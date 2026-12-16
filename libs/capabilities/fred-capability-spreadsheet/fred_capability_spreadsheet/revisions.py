# Copyright Thales 2026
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

"""Targeted revisions: apply `changes` to the last delivered workbook's request.

Names and row numbers refer to the base, never shifted by earlier changes of the
same call; the result is a whole request that goes through the normal build.
Existing formulas follow rows, columns and sheets like Excel (design.md D10).
"""

from __future__ import annotations

import copy
import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any, cast

from fred_capability_spreadsheet.formulas import (
    FormulaError,
    Node,
    Ref,
    anchor_ranges,
    column_letters,
    column_number,
    emit,
    map_refs,
    parse,
)
from fred_capability_spreadsheet.layout import (
    MAX_COLUMNS,
    MAX_ROWS,
    SpreadsheetInputError,
    address,
)

Spec = dict[str, Any]

OPS = (
    "add_column",
    "remove_column",
    "edit_column",
    "add_rows",
    "remove_rows",
    "edit_rows",
    "edit_cell",
    "rename_sheet",
    "add_sheet",
    "remove_sheet",
    "move_rows",
)
_ALIASES = {
    "add_row": "add_rows",
    "insert_rows": "add_rows",
    "insert_row": "add_rows",
    "remove_row": "remove_rows",
    "delete_rows": "remove_rows",
    "delete_row": "remove_rows",
    "edit_row": "edit_rows",
    "update_rows": "edit_rows",
    "update_row": "edit_rows",
    "delete_column": "remove_column",
    "update_column": "edit_column",
    "update_cell": "edit_cell",
    "set_cell": "edit_cell",
    "delete_sheet": "remove_sheet",
    "move_row": "move_rows",
    "split_sheet": "move_rows",
}
_COLUMN_FIELDS = ("header", "type", "currency", "total", "formula", "width")
_CELL_RE = re.compile(r"^\$?([A-Za-z]{1,3})\$?([0-9]+)$")
NO_BASE = (
    "No file was written: there is no previous workbook in this conversation to "
    "change. Send the whole workbook in sheets."
)


def _is_formula(value: Any) -> bool:
    return isinstance(value, dict) and "formula" in value


def _cell_value(column: dict[str, Any], value: Any) -> Any:
    """null empties the cell; in a formula column that is an explicit `=""`
    override, otherwise the column formula would fill it again."""

    return {"formula": '=""'} if value is None and column.get("formula") else value


class ChangeError(ValueError):
    """One or more changes cannot apply; the message lists each with its fix."""


def normalize_spec(spec: Spec) -> Spec:
    """Full-length rows (formula columns hold null) and no hidden
    fields, so stored bases compare and replay exactly."""

    out = copy.deepcopy(spec)
    out.pop("charts_ignored", None)
    out.pop("changes", None)
    for sheet in out.get("sheets", []):
        columns = sheet.get("columns", [])
        layout = sheet.get("layout")
        if isinstance(layout, dict):
            sheet["layout"] = {key: value for key, value in layout.items() if value}
        if layout is None or (columns and not sheet.get("layout")):
            sheet.pop("layout", None)
        if not columns:
            continue
        holes = [bool(c.get("formula")) for c in columns]
        for column in columns:
            if column.pop("type_inferred", False):
                column.pop("type", None)
            for key in [k for k, v in column.items() if v is None]:
                del column[key]
        rows = []
        for row in sheet.get("rows", []):
            if len(row) != len(columns):
                values = iter(row)
                row = [None if hole else next(values, None) for hole in holes]
            # A formula cell in a formula column overrides it, so it is kept.
            rows.append(
                [
                    None if hole and not _is_formula(v) else v
                    for hole, v in zip(holes, row, strict=True)
                ]
            )
        sheet["rows"] = rows
    return out


@dataclass
class _Sheet:
    """A sheet being rebuilt: base rows keep their base index for addressing."""

    name: str
    base_name: str | None
    columns: list[dict[str, Any]]
    base_columns: list[dict[str, Any]]
    # (base row index or None for a new row, raw values by base column index or
    # a dict header -> value for rows added by this call)
    rows: list[tuple[int | None, list[Any]]]
    has_totals: bool
    layout: Spec | None = None
    removed_rows: set[int] = field(default_factory=set)
    moved_rows: dict[int, str] = field(default_factory=dict)
    edits: dict[int, dict[int, Any]] = field(default_factory=dict)
    removed_columns: set[int] = field(default_factory=set)
    column_edits: dict[int, dict[str, Any]] = field(default_factory=dict)
    added_columns: list[tuple[int | None, dict[str, Any], list[Any] | None]] = field(
        default_factory=list
    )
    added_rows: list[tuple[int | None, list[Any] | dict[str, Any]]] = field(
        default_factory=list
    )
    # Rows moved in by this call: (the sheet they come from, base values).
    incoming: list[tuple[str, list[Any]]] = field(default_factory=list)


class _Errors:
    def __init__(self) -> None:
        self.items: list[str] = []

    def add(self, index: int, op: str, message: str) -> None:
        self.items.append(f"changes[{index}] ({op}): {message}")


def apply_changes(
    base: Spec, changes: list[Any], report: list[str] | None = None
) -> Spec:
    """The request that results from `changes` on `base`, or `ChangeError`.
    `report` receives one line naming the base rows touched, by their label."""

    base = normalize_spec(base)
    errors = _Errors()
    sheets = [_load(s) for s in base["sheets"]]
    by_name = {s.name.casefold(): s for s in sheets}
    renames: dict[str, str] = {}
    removed_sheets: set[str] = set()
    added_sheets: list[tuple[str | None, Spec]] = []
    created: dict[str, _Sheet] = {}
    touched_sheets: dict[str, str] = {}
    if not changes:
        raise ChangeError("No file was written: `changes` is empty.")
    for index, raw in enumerate(changes):
        if not isinstance(raw, dict):
            errors.add(index, "?", "each change is an object with an `op`")
            continue
        change = cast(dict[str, Any], raw)
        op = str(change.get("op", "")).strip().lower().replace("-", "_")
        op = _ALIASES.get(op, op)
        if op not in OPS:
            errors.add(index, op or "?", f"unknown op; use one of {', '.join(OPS)}")
            continue
        try:
            _resolve(
                op,
                change,
                sheets,
                by_name,
                renames,
                removed_sheets,
                added_sheets,
                created,
                touched_sheets,
            )
        except ChangeError as exc:
            errors.add(index, op, str(exc))
    if errors.items:
        raise ChangeError(_refusal(errors.items))
    result = _build(
        base, sheets, renames, removed_sheets, added_sheets, created, errors
    )
    if errors.items:
        raise ChangeError(_refusal(errors.items))
    if normalize_spec(result) == base:
        raise ChangeError(
            "No file was written: these changes leave the workbook exactly as it "
            "is, so nothing changed. Do not tell the user it was changed; send the "
            "change they asked for."
        )
    if report is not None:
        report.extend(_row_report(sheets))
    return result


def _label(sheet: _Sheet, row: int) -> str:
    """Base row number with its first non-formula value, e.g. `row 3 (Voyages)`."""

    if not sheet.base_columns:
        return f"row {row + 1}"
    values = sheet.rows[row][1]
    for index, column in enumerate(sheet.base_columns):
        value = values[index] if index < len(values) else None
        if column.get("formula") or value is None or isinstance(value, dict):
            continue
        text = str(value).strip()
        if text:
            return f"row {row + 2} ({text[:40]})"
        break
    return f"row {row + 2}"


def _row_report(sheets: list[_Sheet]) -> list[str]:
    """The base rows each sheet's changes touched, so the model can catch a row
    number off by one; empty when no row was addressed."""

    parts: list[str] = []
    for sheet in sheets:
        done: list[str] = []
        if sheet.removed_rows:
            done.append(
                "removed "
                + ", ".join(_label(sheet, r) for r in sorted(sheet.removed_rows)[:10])
            )
        if sheet.edits:
            done.append(
                "changed "
                + ", ".join(_label(sheet, r) for r in sorted(sheet.edits)[:10])
            )
        for target in sorted(set(sheet.moved_rows.values())):
            moved = sorted(r for r, t in sheet.moved_rows.items() if t == target)
            done.append(
                f"moved {', '.join(_label(sheet, r) for r in moved[:10])} to '{target}'"
            )
        positions: dict[int | None, int] = {}
        for position, _ in sheet.added_rows:
            positions[position] = positions.get(position, 0) + 1
        for position, count in positions.items():
            rows = f"{count} row{'s' if count > 1 else ''}"
            if position is None:
                done.append(f"added {rows} at the end")
            elif position == -1:
                done.append(f"added {rows} before row 2")
            else:
                done.append(f"added {rows} after {_label(sheet, position)}")
        if done:
            parts.append(f"sheet '{sheet.base_name or sheet.name}': {'; '.join(done)}")
    if not parts:
        return []
    return [
        "rows touched, by row numbers of the previous file: "
        + " · ".join(parts)
        + ". If one is not the row the user meant, fix it with another change."
    ]


def _refusal(items: list[str]) -> str:
    return (
        "No file was written; nothing was applied. Fix these changes and send all "
        "of them again (they apply to the workbook as delivered): " + "; ".join(items)
    )


def _load(spec: Spec) -> _Sheet:
    columns = [dict(c) for c in spec.get("columns", [])]
    return _Sheet(
        name=spec["name"],
        base_name=spec["name"],
        columns=columns,
        base_columns=[dict(c) for c in columns],
        rows=[(i, list(row)) for i, row in enumerate(spec.get("rows", []))],
        has_totals=any(c.get("total") for c in columns) and bool(spec.get("rows")),
        layout=spec.get("layout"),
    )


# --- resolution (against the base) -----------------------------------------------


def _sheet(name: Any, by_name: dict[str, _Sheet], removed: set[str]) -> _Sheet:
    if not isinstance(name, str) or not name.strip():
        raise ChangeError("give `sheet`, the name of a sheet of the workbook")
    found = by_name.get(name.strip().casefold())
    if found is None:
        names = ", ".join(f"'{s.name}'" for s in by_name.values())
        raise ChangeError(f"sheet '{name}' does not exist; the sheets are {names}")
    if found.base_name in removed:
        raise ChangeError(f"sheet '{found.name}' is removed by another change")
    return found


def _column(sheet: _Sheet, header: Any) -> int:
    if not isinstance(header, str) or not header.strip():
        raise ChangeError("give `column`, a column header")
    headers = [str(c.get("header", "")) for c in sheet.base_columns]
    matches = [i for i, h in enumerate(headers) if h.strip() == header.strip()] or [
        i
        for i, h in enumerate(headers)
        if h.strip().casefold() == header.strip().casefold()
    ]
    if not matches:
        known = ", ".join(f"'{h}'" for h in headers)
        raise ChangeError(
            f"sheet '{sheet.name}' has no column '{header}'; its columns are {known}"
        )
    return matches[0]


def _row_range(sheet: _Sheet) -> str:
    count = len(sheet.rows)
    return f"data rows 2 to {count + 1}" if count else "no data rows"


def _rows(sheet: _Sheet, change: dict[str, Any]) -> list[int]:
    """Base row indexes selected by `rows` (file row numbers) or `where`."""

    numbers = change.get("rows", change.get("row"))
    where = change.get("where")
    if isinstance(numbers, list) and any(isinstance(x, dict) for x in numbers):
        raise ChangeError(
            "`rows` holds row numbers, not row objects, e.g. {op: 'edit_rows', "
            "sheet: 'Ventes', rows: [8], values: {'Janvier': {formula: "
            "'=SUM(B2:B7)'}}}"
        )
    if (numbers is None) == (where is None):
        raise ChangeError(
            "select rows with `rows` (row numbers as in the file, the first data "
            "row is 2) or `where` ({column, equals}), one of the two"
        )
    if where is not None:
        if not isinstance(where, dict):
            raise ChangeError("`where` is {column: <header>, equals: <value>}")
        column = _column(sheet, cast(dict[str, Any], where).get("column"))
        wanted = cast(dict[str, Any], where).get("equals")
        found = [
            i for i, row in sheet.rows if i is not None and _equal(row[column], wanted)
        ]
        if not found:
            raise ChangeError(
                f"no row of sheet '{sheet.name}' has {wanted!r} in column "
                f"'{sheet.base_columns[column].get('header')}'"
            )
        return found
    items = numbers if isinstance(numbers, list) else [numbers]
    out: list[int] = []
    for item in items:
        if (
            isinstance(item, bool)
            or not isinstance(item, int | float)
            or int(item) != item
        ):
            raise ChangeError(f"row {item!r} is not a row number")
        index = int(item) - 2
        if not 0 <= index < len(sheet.rows):
            raise ChangeError(
                f"row {int(item)} does not exist; sheet '{sheet.name}' has "
                f"{_row_range(sheet)}"
            )
        out.append(index)
    return out


def _equal(value: Any, wanted: Any) -> bool:
    if isinstance(value, dict) or isinstance(wanted, dict):
        return False
    if isinstance(value, str) and isinstance(wanted, str):
        return value.strip().casefold() == wanted.strip().casefold()
    if isinstance(value, int | float) and isinstance(wanted, int | float):
        return float(value) == float(wanted)
    return str(value).strip().casefold() == str(wanted).strip().casefold()


def _claim(sheet: _Sheet, rows: list[int], what: str) -> None:
    for row in rows:
        if row in sheet.removed_rows or row in sheet.moved_rows:
            raise ChangeError(
                f"row {row + 2} of sheet '{sheet.name}' is already removed or moved "
                f"by another change; it cannot also be {what}"
            )


def _resolve(
    op: str,
    change: dict[str, Any],
    sheets: list[_Sheet],
    by_name: dict[str, _Sheet],
    renames: dict[str, str],
    removed_sheets: set[str],
    added_sheets: list[tuple[str | None, Spec]],
    created: dict[str, _Sheet],
    touched: dict[str, str],
) -> None:
    if op == "add_sheet":
        spec = change.get("sheet")
        if not isinstance(spec, dict):
            spec = {
                k: change[k]
                for k in ("name", "columns", "rows", "layout")
                if k in change
            }
        rows = spec.get("rows")
        if not spec.get("name") or not (
            spec.get("columns")
            or isinstance(spec.get("layout"), dict)
            or (isinstance(rows, list) and any(rows))
        ):
            raise ChangeError(
                "give the new sheet as `sheet` with name and rows. "
                "Add columns for a typed table or layout for formatting."
            )
        name = str(spec["name"])
        if name.strip().casefold() in by_name:
            raise ChangeError(f"sheet '{name}' already exists; choose another name")
        after = change.get("after")
        added_sheets.append((str(after) if after else None, dict(spec)))
        return
    sheet = _sheet(change.get("sheet"), by_name, removed_sheets)
    key = cast(str, sheet.base_name)
    if op in ("remove_sheet", "rename_sheet"):
        previous = touched.get(key)
        if previous:
            raise ChangeError(
                f"sheet '{sheet.name}' is already {previous} by another change"
            )
        if op == "remove_sheet":
            removed_sheets.add(key)
            touched[key] = "removed"
            return
        name = change.get("name", change.get("to"))
        if not isinstance(name, str) or not name.strip():
            raise ChangeError("give `name`, the new sheet name")
        if (
            name.strip().casefold() in by_name
            and by_name[name.strip().casefold()] is not sheet
        ):
            raise ChangeError(f"sheet '{name}' already exists; choose another name")
        renames[key] = name.strip()
        touched[key] = "renamed"
        return
    if sheet.layout is not None:
        if not sheet.base_columns and op == "edit_cell":
            _edit_grid_cell(sheet, change)
            return
        if not sheet.base_columns or op in {
            "add_column",
            "remove_column",
            "add_rows",
            "remove_rows",
            "move_rows",
        }:
            raise ChangeError(
                f"sheet '{sheet.name}' uses a cell layout. For structural edits, "
                "send the whole workbook in sheets with updated layout coordinates."
            )
    if op == "add_column":
        column = change.get("column")
        if not isinstance(column, dict) or not column.get("header"):
            raise ChangeError(
                "give `column`, the new column as in sheets ({header, type, ...})"
            )
        headers = {
            str(c.get("header", "")).strip().casefold() for c in sheet.base_columns
        }
        if str(column["header"]).strip().casefold() in headers:
            raise ChangeError(
                f"column '{column['header']}' already exists; use edit_column to change it"
            )
        after = change.get("after")
        position = None if after is None else _column(sheet, after)
        values = change.get("values")
        if values is not None:
            if not isinstance(values, list) or len(values) != len(sheet.rows):
                raise ChangeError(
                    f"`values` holds one value per data row of sheet '{sheet.name}' "
                    f"({len(sheet.rows)} values, rows 2 to {len(sheet.rows) + 1}), or "
                    "leave it out"
                )
        sheet.added_columns.append((position, dict(column), values))
        return
    if op in ("remove_column", "edit_column"):
        index = _column(sheet, change.get("column"))
        if index in sheet.removed_columns or (
            op == "remove_column" and index in sheet.column_edits
        ):
            raise ChangeError(
                f"column '{sheet.base_columns[index].get('header')}' is already "
                "removed or edited by another change"
            )
        if op == "remove_column":
            sheet.removed_columns.add(index)
            return
        if index in sheet.column_edits:
            raise ChangeError(
                f"column '{sheet.base_columns[index].get('header')}' is edited twice; "
                "merge the two edits"
            )
        edits = {k: change[k] for k in _COLUMN_FIELDS if k in change}
        if not edits:
            raise ChangeError(f"give the fields to change: {', '.join(_COLUMN_FIELDS)}")
        sheet.column_edits[index] = edits
        return
    if op == "add_rows":
        rows = change.get("rows", change.get("values"))
        if isinstance(rows, list) and rows and not isinstance(rows[0], list | dict):
            rows = [rows]
        if not isinstance(rows, list) or not rows:
            raise ChangeError(
                "give `rows`, a list of rows (each a list with one value per column, "
                "or an object {header: value})"
            )
        after = change.get("after")
        position: int | None = None
        if after is not None:
            if isinstance(after, bool) or not isinstance(after, int | float):
                raise ChangeError("`after` is a row number (1 puts the rows first)")
            position = int(after) - 2
            if not -1 <= position < len(sheet.rows):
                raise ChangeError(
                    f"after row {int(after)}: sheet '{sheet.name}' has {_row_range(sheet)}"
                )
        for row in rows:
            if not isinstance(row, list | dict):
                raise ChangeError(
                    "each added row is a list or an object {header: value}"
                )
            sheet.added_rows.append((position, row))
        return
    if op == "edit_cell":
        cell = change.get("cell")
        match = _CELL_RE.match(str(cell or "").strip())
        if not match:
            raise ChangeError("give `cell`, an address such as C5")
        column = column_number(match.group(1)) - 1
        row = int(match.group(2)) - 2
        if column >= len(sheet.base_columns):
            raise ChangeError(
                f"{cell} is outside sheet '{sheet.name}' (columns A to "
                f"{column_letters(len(sheet.base_columns))})"
            )
        if not 0 <= row < len(sheet.rows):
            raise ChangeError(
                f"{cell} is not a data cell; sheet '{sheet.name}' has {_row_range(sheet)}"
            )
        if "value" not in change:
            raise ChangeError("give `value`, the new value (null to empty the cell)")
        base = sheet.base_columns[column]
        value = change["value"]
        if base.get("formula") and not (value is None or _is_formula(value)):
            raise ChangeError(
                f"{cell} is in column '{base.get('header')}', which its formula "
                'fills; give {"formula": "=..."} to override this one cell'
            )
        _claim(sheet, [row], "edited")
        sheet.edits.setdefault(row, {})[column] = _cell_value(base, value)
        return
    if op == "edit_rows":
        rows = _rows(sheet, change)
        values = change.get("values")
        if not isinstance(values, dict) or not values:
            raise ChangeError("give `values`, an object {header: new value}")
        columns = {
            index: _cell_value(sheet.base_columns[index], v)
            for index, v in ((_column(sheet, h), v) for h, v in values.items())
        }
        _claim(sheet, rows, "edited")
        for row in rows:
            sheet.edits.setdefault(row, {}).update(columns)
        return
    if op == "remove_rows":
        rows = _rows(sheet, change)
        _claim(sheet, rows, "removed")
        for row in rows:
            if row in sheet.edits:
                raise ChangeError(f"row {row + 2} is edited by another change")
        sheet.removed_rows.update(rows)
        return
    # move_rows
    rows = _rows(sheet, change)
    _claim(sheet, rows, "moved")
    for row in rows:
        if row in sheet.edits:
            raise ChangeError(
                f"row {row + 2} is edited by another change; move it first, then "
                "edit it in a later request"
            )
    target_name = change.get("to_sheet", change.get("to"))
    if not isinstance(target_name, str) or not target_name.strip():
        raise ChangeError("give `to_sheet`, an existing sheet or the name of a new one")
    target = by_name.get(target_name.strip().casefold())
    if target is sheet:
        raise ChangeError("`to_sheet` is the sheet the rows are already on")
    if target is not None and target.layout is not None:
        raise ChangeError(
            f"sheet '{target.name}' uses a cell layout. Move the rows by sending "
            "the whole workbook in sheets with updated layout coordinates."
        )
    if target is None:
        target = created.get(target_name.strip().casefold())
        if target is None:
            target = _Sheet(
                name=target_name.strip(),
                base_name=None,
                columns=[dict(c) for c in sheet.base_columns],
                base_columns=[dict(c) for c in sheet.base_columns],
                rows=[],
                has_totals=False,
            )
            target.has_totals = any(c.get("total") for c in target.columns)
            created[target_name.strip().casefold()] = target
            touched.setdefault(f"new:{target.name}", cast(str, sheet.base_name))
    else:
        source = [
            str(c.get("header", "")).strip().casefold() for c in sheet.base_columns
        ]
        dest = [
            str(c.get("header", "")).strip().casefold() for c in target.base_columns
        ]
        if sorted(source) != sorted(dest):
            raise ChangeError(
                f"sheet '{target.name}' does not have the same columns as "
                f"'{sheet.name}'; move to a new sheet name, or edit the columns first"
            )
    for row in rows:
        sheet.moved_rows[row] = target.name
        values = sheet.rows[row][1]
        if target.base_columns is not sheet.base_columns:
            order = [
                [
                    str(c.get("header", "")).strip().casefold()
                    for c in sheet.base_columns
                ].index(str(c.get("header", "")).strip().casefold())
                for c in target.base_columns
            ]
            values = [values[i] for i in order]
        target.incoming.append((cast(str, sheet.base_name), values))


def _edit_grid_cell(sheet: _Sheet, change: Spec) -> None:
    try:
        row, column = address(str(change.get("cell", "")))
    except SpreadsheetInputError as exc:
        raise ChangeError(str(exc)) from None
    if row >= MAX_ROWS or column >= MAX_COLUMNS:
        raise ChangeError(
            f"cell is outside the limits of {MAX_ROWS} rows and {MAX_COLUMNS} columns"
        )
    if "value" not in change:
        raise ChangeError("give the new value (null to empty the cell)")
    sheet.edits.setdefault(row, {})[column] = change["value"]


# --- building the result -----------------------------------------------------------


@dataclass
class _Layout:
    """Where each base cell of a sheet ends up (file rows and columns, 1-based)."""

    name: str
    rows: dict[int, int | None]
    last_data_row: int
    new_last_data_row: int
    totals: tuple[int, int | None] | None
    columns: dict[int, int | None]
    moved_to: dict[int, str]


@dataclass
class _Built:
    spec: Spec
    # Result rows (0-based) holding base formulas, with the sheet they come from
    # (another sheet for moved rows); other rows came with this call.
    base_rows: dict[int, str]
    # Result cells and columns whose formula this call sent: written for the
    # result, never remapped.
    fresh_cells: set[tuple[int, int]]
    fresh_columns: set[int]


def _build(
    base: Spec,
    sheets: list[_Sheet],
    renames: dict[str, str],
    removed_sheets: set[str],
    added_sheets: list[tuple[str | None, Spec]],
    created: dict[str, _Sheet],
    errors: _Errors,
) -> Spec:
    layouts: dict[str, _Layout] = {}
    built: dict[str, _Built] = {}
    for sheet in sheets:
        if sheet.base_name in removed_sheets:
            continue
        name = cast(str, sheet.base_name)
        if sheet.base_columns:
            built[name], layouts[name] = _rebuild(sheet, errors)
        else:
            built[name] = _rebuild_grid(sheet, name)
    origins = {target.name: _origin(sheets, target) for target in created.values()}
    for target in created.values():
        built[f"new:{target.name}"] = _Built(
            spec={
                "name": target.name,
                "columns": [dict(c) for c in target.columns],
                "rows": [list(values) for _, values in target.incoming],
            },
            base_rows={i: origins[target.name] for i in range(len(target.incoming))},
            fresh_cells=set(),
            fresh_columns=set(range(len(target.columns))),
        )
    _adjust_formulas(base, built, layouts, renames, removed_sheets, errors)
    order: list[Spec] = []
    for sheet in sheets:
        key = cast(str, sheet.base_name)
        if key in removed_sheets:
            continue
        spec = built[key].spec
        if key in renames:
            spec["name"] = renames[key]
        order.append(spec)
        for target in created.values():
            if origins[target.name] == key:
                order.append(built[f"new:{target.name}"].spec)
    for after, spec in added_sheets:
        names = [s["name"].casefold() for s in order]
        position = len(order)
        if after is not None:
            wanted = renames.get(after, after).casefold()
            if wanted in names:
                position = names.index(wanted) + 1
        order.insert(position, spec)
    result = {k: v for k, v in base.items() if k != "sheets"}
    result["sheets"] = order
    return result


def _origin(sheets: list[_Sheet], target: _Sheet) -> str:
    for sheet in sheets:
        if target.name in sheet.moved_rows.values():
            return cast(str, sheet.base_name)
    return target.name


def _rebuild(sheet: _Sheet, errors: _Errors) -> tuple[_Built, _Layout]:
    base_count = len(sheet.base_columns)
    # Columns: base columns kept in order, new ones after their anchor (or last).
    plan: list[int | tuple[str, int]] = []
    for index in range(base_count):
        if index not in sheet.removed_columns:
            plan.append(index)
        plan.extend(
            ("new", k)
            for k, (pos, _, _) in enumerate(sheet.added_columns)
            if pos == index
        )
    plan.extend(
        ("new", k) for k, (pos, _, _) in enumerate(sheet.added_columns) if pos is None
    )
    columns: list[dict[str, Any]] = []
    column_map: dict[int, int | None] = {i: None for i in range(base_count)}
    fresh_columns: set[int] = set()
    for position, item in enumerate(plan):
        if isinstance(item, int):
            column = dict(sheet.base_columns[item])
            edits = sheet.column_edits.get(item, {})
            for key, value in edits.items():
                if value is None:
                    column.pop(key, None)
                else:
                    column[key] = value
            if edits.get("formula"):
                fresh_columns.add(position)
            column_map[item] = position + 1
        else:
            column = dict(sheet.added_columns[item[1]][1])
            fresh_columns.add(position)
        columns.append(column)

    def materialize(values: list[Any] | dict[str, Any]) -> list[Any]:
        """A row sent by this call, in the result's column order."""

        if isinstance(values, dict):
            by_header = {str(k).strip().casefold(): v for k, v in values.items()}
            known = {str(c.get("header", "")).strip().casefold() for c in columns}
            for header in by_header:
                if header not in known:
                    errors.items.append(
                        f"sheet '{sheet.name}': an added row names column '{header}', "
                        "which the sheet does not have"
                    )
            return [
                by_header.get(str(c.get("header", "")).strip().casefold())
                for c in columns
            ]
        holes = [bool(c.get("formula")) for c in sheet.base_columns]
        if sum(holes) and len(values) == base_count - sum(holes):
            it = iter(values)
            values = [None if hole else next(it) for hole in holes]
        if len(values) != base_count:
            errors.items.append(
                f"sheet '{sheet.name}': an added row has {len(values)} values; give "
                f"one per column ({base_count}), or an object {{header: value}}"
            )
            values = (list(values) + [None] * base_count)[:base_count]
        return [values[item] if isinstance(item, int) else None for item in plan]

    rows: list[list[Any]] = []
    base_rows: dict[int, str] = {}
    fresh_cells: set[tuple[int, int]] = set()
    row_map: dict[int, int | None] = {}

    def add_fresh(values: list[Any] | dict[str, Any]) -> None:
        rows.append(materialize(values))
        fresh_cells.update((len(rows) - 1, c) for c in range(len(columns)))

    for pos, added in sheet.added_rows:
        if pos == -1:
            add_fresh(added)
    key = cast(str, sheet.base_name)
    for base_index, values in sheet.rows:
        assert base_index is not None
        if base_index in sheet.removed_rows or base_index in sheet.moved_rows:
            row_map[base_index + 2] = None
        else:
            out = [values[item] if isinstance(item, int) else None for item in plan]
            r = len(rows)
            for column, value in sheet.edits.get(base_index, {}).items():
                if column_map[column] is not None:
                    out[cast(int, column_map[column]) - 1] = value
                    fresh_cells.add((r, cast(int, column_map[column]) - 1))
            for k, (_, _, column_values) in enumerate(sheet.added_columns):
                if column_values is not None:
                    out[plan.index(("new", k))] = column_values[base_index]
            rows.append(out)
            base_rows[r] = key
            row_map[base_index + 2] = r + 2
        for pos, added in sheet.added_rows:
            if pos == base_index:
                add_fresh(added)
    for pos, added in sheet.added_rows:
        if pos is None:
            add_fresh(added)
    for source, values in sheet.incoming:
        rows.append(materialize(values))
        base_rows[len(rows) - 1] = source
    has_totals = any(c.get("total") for c in columns) and bool(rows)
    base_last = len(sheet.rows) + 1
    totals = None
    if sheet.has_totals:
        totals = (base_last + 1, len(rows) + 2 if has_totals else None)
    layout = _Layout(
        name=sheet.name,
        rows={1: 1, **row_map},
        last_data_row=base_last,
        new_last_data_row=len(rows) + 1,
        totals=totals,
        columns={k + 1: v for k, v in column_map.items()},
        moved_to={k + 2: v for k, v in sheet.moved_rows.items()},
    )
    built = _Built(
        spec={
            "name": sheet.name,
            "columns": columns,
            "rows": rows,
            **({"layout": sheet.layout} if sheet.layout is not None else {}),
        },
        base_rows=base_rows,
        fresh_cells=fresh_cells,
        fresh_columns=fresh_columns,
    )
    return built, layout


def _rebuild_grid(sheet: _Sheet, name: str) -> _Built:
    rows = [list(values) for _, values in sheet.rows]
    for r, edits in sorted(sheet.edits.items()):
        rows.extend([] for _ in range(r + 1 - len(rows)))
        row = rows[r]
        row.extend([None] * (max(edits) + 1 - len(row)))
        for c, value in edits.items():
            row[c] = value
    return _Built(
        spec={"name": sheet.name, "columns": [], "rows": rows, "layout": sheet.layout},
        base_rows=dict.fromkeys(range(len(sheet.rows)), name),
        fresh_cells={(r, c) for r, row in sheet.edits.items() for c in row},
        fresh_columns=set(),
    )


# --- formulas follow the changes -----------------------------------------------------


def _adjust_formulas(
    base: Spec,
    built: dict[str, _Built],
    layouts: dict[str, _Layout],
    renames: dict[str, str],
    removed_sheets: set[str],
    errors: _Errors,
) -> None:
    names = [s["name"] for s in base["sheets"]]
    by_fold = {n.casefold(): n for n in names}
    final_names = {n: renames.get(n, n) for n in names}
    changed_rows = {
        name: {old for old, new in layout.rows.items() if old != new}
        for name, layout in layouts.items()
    }
    for name, layout in layouts.items():
        if layout.totals and layout.totals[0] != layout.totals[1]:
            changed_rows[name].add(layout.totals[0])
    fill_rows = {
        name: max(old - 2 for old, new in layout.rows.items() if new is not None)
        for name, layout in layouts.items()
    }

    def remapper(here: str, template: bool) -> Callable[[Ref], Node]:
        def remap(ref: Ref) -> Node:
            sheet = by_fold.get((ref.sheet or here).casefold(), ref.sheet or here)
            if sheet in removed_sheets:
                raise _Broken(f"it reads sheet '{sheet}', which these changes remove")
            qualified = None if ref.sheet is None else final_names.get(sheet, sheet)
            source = layouts.get(here)
            if (
                template
                and source is not None
                and (sheet != here or (ref.sheet is not None and source.moved_to))
                and not (ref.abs_r1 and ref.abs_r2)
                and (
                    source.moved_to
                    or any(
                        old != new and new is not None
                        for old, new in source.rows.items()
                    )
                    or any(
                        ref.r1 <= row <= ref.r2 + fill_rows.get(here, 0)
                        for row in changed_rows.get(sheet, ())
                    )
                )
            ):
                raise _Broken(
                    f"its relative reference to sheet '{sheet}' cannot follow "
                    "these row changes in a filled-down column"
                )
            layout = layouts.get(sheet)
            if layout is None:
                return replace(ref, sheet=qualified)
            c1, c2 = _map_columns(layout, ref)
            r1, r2 = ref.r1, ref.r2
            if ref.is_range and not (
                template
                and ref.sheet is None
                and ref.r1 == ref.r2 == 2
                and not ref.abs_r1
                and not ref.abs_r2
            ):
                for row in layout.moved_to:
                    if ref.r1 <= row <= ref.r2:
                        _map_row(layout, row, low=True, single=True)
            # A filled-down formula's relative rows follow its own row.
            if not (template and not ref.abs_r1):
                r1 = _map_row(
                    layout, ref.r1, low=True, single=not ref.is_range, bound=ref.r2
                )
            if not (template and not ref.abs_r2):
                r2 = _map_row(
                    layout, ref.r2, low=False, single=not ref.is_range, bound=ref.r1
                )
            return replace(ref, sheet=qualified, c1=c1, c2=c2, r1=r1, r2=r2)

        return remap

    for key, item in built.items():
        spec = item.spec
        here = key if not key.startswith("new:") else ""
        for position, column in enumerate(spec["columns"]):
            text = column.get("formula")
            if position in item.fresh_columns or not isinstance(text, str):
                continue
            where = f"the formula of column '{column.get('header')}' of sheet '{spec['name']}'"
            column["formula"] = _rewrite(
                text, names, remapper(here, True), where, errors, template=True
            )
        for r, row in enumerate(spec["rows"]):
            origin = item.base_rows.get(r)
            if origin is None:
                continue
            for c, value in enumerate(row):
                if (r, c) in item.fresh_cells or not isinstance(value, dict):
                    continue
                text = cast(dict[str, Any], value).get("formula")
                if not isinstance(text, str):
                    continue
                where = (
                    f"the formula in sheet '{spec['name']}', cell "
                    f"{column_letters(c + 1)}{r + 1 + bool(spec['columns'])}"
                )
                moved = origin != here
                row[c] = {
                    "formula": _rewrite(
                        text,
                        names,
                        remapper(origin, False),
                        where,
                        errors,
                        qualify=origin if moved else None,
                    )
                }


class _Broken(Exception):
    pass


def _rewrite(
    text: str,
    names: list[str],
    remap: Callable[[Ref], Node],
    where: str,
    errors: _Errors,
    *,
    template: bool = False,
    qualify: str | None = None,
) -> str:
    try:
        node = parse(text, names)
    except FormulaError:
        return text  # the build reports it with its location
    if template:
        node = anchor_ranges(node)
    if qualify is not None:
        node = map_refs(
            node, lambda ref: ref if ref.sheet else replace(ref, sheet=qualify)
        )
    try:
        return emit(map_refs(node, remap))
    except _Broken as exc:
        errors.items.append(
            f"{where} ({text.strip()}) would break: {exc}; edit or remove that "
            "formula in the same changes"
        )
        return text


def _map_columns(layout: _Layout, ref: Ref) -> tuple[int, int]:
    if not ref.is_range:
        new = layout.columns.get(ref.c1, ref.c1)
        if new is None:
            raise _Broken(
                f"it reads column {column_letters(ref.c1)} of sheet '{layout.name}', "
                "which these changes remove"
            )
        return new, new
    kept = [layout.columns.get(c, c) for c in range(ref.c1, ref.c2 + 1)]
    kept_cols = [c for c in kept if c is not None]
    if not kept_cols:
        raise _Broken(
            f"it reads columns {column_letters(ref.c1)} to {column_letters(ref.c2)} of "
            f"sheet '{layout.name}', which these changes remove"
        )
    return min(kept_cols), max(kept_cols)


def _map_row(
    layout: _Layout, row: int, *, low: bool, single: bool, bound: int | None = None
) -> int:
    if row in layout.moved_to:
        raise _Broken(
            f"it reads row {row} of sheet '{layout.name}', which these changes move "
            f"to '{layout.moved_to[row]}'"
        )
    if layout.totals and row == layout.totals[0]:
        if layout.totals[1] is None:
            raise _Broken(
                f"it reads the totals row of sheet '{layout.name}', which goes"
            )
        return layout.totals[1]
    if row == 1 or row > layout.last_data_row:
        return (
            row if row == 1 else row - layout.last_data_row + layout.new_last_data_row
        )
    mapped = layout.rows.get(row)
    if mapped is not None:
        # A range that ended on the last data row follows rows appended after it.
        if not low and row == layout.last_data_row and not single:
            return layout.new_last_data_row
        return mapped
    if single:
        raise _Broken(
            f"it reads row {row} of sheet '{layout.name}', which these changes remove"
        )
    # A removed end row: the range shrinks to the nearest surviving row, as Excel.
    step = 1 if low else -1
    probe = row
    while 2 <= probe <= layout.last_data_row and (
        bound is None or (probe <= bound if low else probe >= bound)
    ):
        if layout.rows.get(probe) is not None:
            return cast(int, layout.rows[probe])
        if probe in layout.moved_to:
            raise _Broken(
                f"it reads row {probe} of sheet '{layout.name}', which these changes "
                f"move to '{layout.moved_to[probe]}'"
            )
        probe += step
    raise _Broken(f"every row it reads on sheet '{layout.name}' is removed")


# --- what the model sees after a delivery --------------------------------------------

SUMMARY_LIMIT = 600


def describe(sheets: list[tuple[str, list[str], int, bool]]) -> str:
    """One bounded line: each sheet's headers and row range, for later `changes`."""

    parts = []
    for name, headers, data_rows, has_totals in sheets:
        if not headers:
            parts.append(f"'{name}' free-form grid; rows 1-{data_rows}")
            continue
        rows = f"data rows 2-{data_rows + 1}" if data_rows else "no data rows"
        if has_totals and data_rows:
            rows += f", totals row {data_rows + 2}"
        parts.append(f"'{name}' columns {', '.join(headers)}; {rows}")
    text = "Sheets: " + " · ".join(parts)
    return text if len(text) <= SUMMARY_LIMIT else text[: SUMMARY_LIMIT - 1] + "…"
