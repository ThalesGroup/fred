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


"""Validate cell formatting and merges once for both the file and preview."""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from fred_capability_spreadsheet.formulas import column_letters, column_number

MAX_COLUMNS = 50
MAX_ROWS = 5_000
MAX_CELLS = 50_000
TABLE_HEADER_FILL = "#D9D9D9"

Address = Annotated[str, Field(max_length=9)]
Range = Annotated[str, Field(max_length=19)]
Color = Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")]
Style = dict[str, str | int | bool]
Coordinate = tuple[int, int]
_ADDRESS = re.compile(r"\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,3})")
PERCENT_FORMAT = re.compile(r"^0(?:\.(0{1,15}))?%$")
BORDER_STYLES = {"thin": 1, "medium": 2, "dashed": 3, "dotted": 4, "thick": 5}


class SpreadsheetInputError(ValueError):
    """The request cannot become a workbook; the message is shown to the model."""


class CellFormat(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fill: Color | None = None
    font_color: Color | None = None
    font_name: (
        Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9 .-]{0,49}$")] | None
    ) = None
    font_size: Annotated[int, Field(ge=6, le=72)] | None = None
    bold: bool | None = None
    italic: bool | None = None
    underline: bool | None = None
    align: Literal["left", "center", "right"] | None = None
    vertical_align: Literal["top", "center", "bottom"] | None = None
    wrap: bool | None = None
    border: Literal["thin", "medium", "thick", "dashed", "dotted"] | None = None
    border_color: Color | None = None
    number_format: (
        Literal[
            "integer",
            "number",
            "percent",
            "date",
            "text",
            "@",
            "EUR",
            "USD",
            "GBP",
            "CHF",
            "JPY",
            "CNY",
            "CAD",
            "AUD",
        ]
        | Annotated[
            str, StringConstraints(strip_whitespace=True, pattern=PERCENT_FORMAT)
        ]
        | None
    ) = None


class RangeFormat(BaseModel):
    model_config = ConfigDict(extra="forbid")

    range: Range = Field(description="Cell or rectangular A1 range, e.g. A1 or B4:F4.")
    style: CellFormat


class LayoutSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    merges: list[Range] = Field(
        default_factory=list,
        max_length=MAX_CELLS // 2,
        description=(
            "Non-overlapping merged rectangles of at least two cells (for example A1:H1), "
            "including blank merged fields. Only the top-left cell holds a value or formula. "
            "Keep the other cells empty. "
            "An omitted or empty list represents an unmerged grid."
        ),
    )
    formats: list[RangeFormat] = Field(
        default_factory=list,
        max_length=MAX_CELLS,
        description="Static formats by A1 range. Later entries override the fields they set.",
    )
    column_widths: dict[
        Annotated[str, Field(pattern=r"^[A-Za-z]{1,3}$")],
        Annotated[float, Field(ge=1, le=100)],
    ] = Field(
        default_factory=dict,
        max_length=MAX_COLUMNS,
        description="Excel widths in characters, keyed by column letter.",
    )
    row_heights: dict[
        Annotated[int, Field(ge=1, le=MAX_ROWS + 2)],
        Annotated[float, Field(ge=1, le=409)],
    ] = Field(
        default_factory=dict,
        max_length=MAX_ROWS + 2,
        description="Excel heights in points, keyed by row number.",
    )
    autofilter: Range | None = Field(
        default=None,
        description="Optional A1 range on a free-form sheet, including the header row. Keep this range free of merges.",
    )


def address(cell: str) -> Coordinate:
    """Parse an A1 address as (row, column), both zero-based."""
    match = _ADDRESS.fullmatch(cell.strip())
    if not match:
        raise SpreadsheetInputError(f"'{cell}' is not an A1 cell address.")
    return int(match[2]) - 1, column_number(match[1]) - 1


def cell_name(cell: Coordinate) -> str:
    row, col = cell
    return f"{column_letters(col + 1)}{row + 1}"


@dataclass(frozen=True)
class Rectangle:
    top: int
    left: int
    bottom: int
    right: int

    @property
    def anchor(self) -> Coordinate:
        return self.top, self.left

    @property
    def area(self) -> int:
        return (self.bottom - self.top + 1) * (self.right - self.left + 1)

    def coordinates(self) -> Iterator[Coordinate]:
        for row in range(self.top, self.bottom + 1):
            for col in range(self.left, self.right + 1):
                yield row, col

    def intersects(self, other: Rectangle) -> bool:
        return (
            self.top <= other.bottom
            and other.top <= self.bottom
            and self.left <= other.right
            and other.left <= self.right
        )

    def bounds(self) -> tuple[int, int, int, int]:
        return self.top, self.left, self.bottom, self.right

    def a1(self) -> str:
        return f"{cell_name(self.anchor)}:{cell_name((self.bottom, self.right))}"


@dataclass(frozen=True)
class PreparedLayout:
    height: int
    width: int
    column_widths: dict[int, float]
    row_heights: dict[int, float]
    styles: dict[Coordinate, Style]
    merges: list[Rectangle]
    covered: set[Coordinate]
    autofilter: Rectangle | None
    merge_notes: tuple[str, ...] = ()

    def preview(
        self, shown: int, totals: int | None, widths: list[float]
    ) -> dict[str, object]:
        """Emit styles for visible rows and the optional totals row."""
        return {
            "merges": [
                (
                    rect.top + 1,
                    rect.left,
                    min(rect.bottom + 1, shown)
                    if rect.top < shown
                    else rect.bottom + 1,
                    rect.right,
                )
                for rect in self.merges
                if rect.top < shown or rect.top == totals
            ],
            "styles": {
                f"{r + 1}:{c}": _preview_style(style)
                for (r, c), style in self.styles.items()
                if (r < shown or r == totals) and (r, c) not in self.covered
            },
            "column_widths": widths,
            "row_heights": {
                r + 1: height
                for r, height in self.row_heights.items()
                if r < shown or r == totals
            },
        }


def _preview_style(style: Style) -> Style:
    code = style.get("number_format")
    if code in ("text", "@"):
        return {
            key: value for key, value in style.items() if key != "number_format"
        } | {"text_format": True}
    if isinstance(code, str) and (percent := PERCENT_FORMAT.fullmatch(code)):
        return {
            **style,
            "number_format": "percent",
            "number_decimals": len(percent[1] or ""),
        }
    return style


def parse_rectangle(raw: str) -> Rectangle:
    first, sep, last = raw.partition(":")
    top, left = address(first)
    bottom, right = address(last) if sep else (top, left)
    if bottom < top or right < left:
        raise SpreadsheetInputError(f"'{raw}' must run from top-left to bottom-right.")
    return Rectangle(top, left, bottom, right)


def prepare_layout(
    spec: LayoutSpec,
    *,
    height: int,
    width: int,
    table_rows: int = 0,
    cell_budget: int,
    rows_for_merge_repair: Sequence[Sequence[object]] | None = None,
) -> PreparedLayout:
    """Resolve A1 geometry and bound work before expanding any range."""
    merges: list[Rectangle] = []
    merge_notes: list[str] = []
    for raw in spec.merges:
        rect = parse_rectangle(raw)
        if rect.area == 1:
            if rows_for_merge_repair is None:
                raise SpreadsheetInputError(
                    f"Merge '{rect.a1()}' needs at least two cells."
                )
            merge_notes.append(
                f"Skipped merge '{rect.a1()}' because it spans one cell."
            )
        else:
            merges.append(rect)
    rules = [
        (parse_rectangle(rule.range), rule.style.model_dump(exclude_none=True))
        for rule in spec.formats
    ]
    widths = {
        column_number(letters) - 1: value
        for letters, value in spec.column_widths.items()
    }
    # Excel stores a whole-pixel height at 96 DPI.
    heights = {
        r - 1: round(value * 4 / 3) * 0.75 for r, value in spec.row_heights.items()
    }
    autofilter = (
        parse_rectangle(spec.autofilter) if spec.autofilter is not None else None
    )
    if autofilter is not None and table_rows:
        raise SpreadsheetInputError(
            "Columns already define the table's filter. Use layout.autofilter on a free-form sheet."
        )
    rectangles = [
        *(rect for rect, _ in rules),
        *([autofilter] if autofilter else []),
    ]
    base_height = max(
        height,
        max(heights, default=-1) + 1,
        max((rect.bottom + 1 for rect in rectangles), default=1),
    )
    base_width = max(
        width,
        max(widths, default=-1) + 1,
        max((rect.right + 1 for rect in rectangles), default=1),
    )
    layout_height = max(
        base_height, max((rect.bottom + 1 for rect in merges), default=1)
    )
    layout_width = max(base_width, max((rect.right + 1 for rect in merges), default=1))
    if table_rows and (layout_height > height or layout_width > width):
        raise SpreadsheetInputError(
            "Layout ranges must fit inside the table and optional totals row. Use a free-form sheet for a larger layout."
        )
    if not table_rows:
        height, width = layout_height, layout_width
    if (
        width > MAX_COLUMNS
        or (not table_rows and height > MAX_ROWS)
        or height * width > cell_budget
    ):
        raise SpreadsheetInputError(
            f"The layout spans {height} rows by {width} columns. "
            f"Keep it within {MAX_ROWS} rows, {MAX_COLUMNS} columns and {MAX_CELLS} cells per workbook."
        )
    filter_area = (
        Rectangle(0, 0, table_rows - 1, width - 1) if table_rows else autofilter
    )
    merged: set[Coordinate] = set()
    retained: list[Rectangle] = []
    skipped: list[Rectangle] = []
    for rect in merges:
        label = rect.a1()
        if filter_area and rect.intersects(filter_area):
            raise SpreadsheetInputError(
                f"Merge '{label}' intersects a filterable table. Put merged titles outside the filter range."
            )
        occupied: Coordinate | None = None
        for cell in rect.coordinates():
            if cell in merged:
                raise SpreadsheetInputError(
                    f"Merge '{label}' overlaps another merge at {cell_name(cell)}."
                )
            merged.add(cell)
            if (
                rows_for_merge_repair is not None
                and occupied is None
                and cell != rect.anchor
                and _has_value(rows_for_merge_repair, cell)
            ):
                occupied = cell
        if occupied is None:
            retained.append(rect)
        else:
            skipped.append(rect)
            merge_notes.append(
                f"Skipped merge '{label}' to preserve the value or formula in {cell_name(occupied)}."
            )
    for rect in skipped:
        merged.difference_update(rect.coordinates())
    if skipped:
        height = max(
            base_height, max((rect.bottom + 1 for rect in retained), default=1)
        )
        width = max(base_width, max((rect.right + 1 for rect in retained), default=1))
    if sum(rect.area for rect, _ in rules) > max(100, 4 * height * width):
        raise SpreadsheetInputError(
            "Too many overlapping formats. Combine adjacent ranges or remove repeated formatting rules."
        )

    styles: dict[Coordinate, Style] = {}
    for rect, style in rules:
        if style:
            for cell in rect.coordinates():
                styles[cell] = {**styles.get(cell, {}), **style}
    for (row, _), style in styles.items():
        if "fill" in style:
            style.setdefault("font_color", "#000000")
        if "font_color" in style:
            style.setdefault(
                "fill", TABLE_HEADER_FILL if table_rows and row == 0 else "#FFFFFF"
            )
        if "border" in style:
            style.setdefault("border_color", "#000000")
    return PreparedLayout(
        height,
        width,
        widths,
        heights,
        styles,
        retained,
        merged - {rect.anchor for rect in retained},
        autofilter,
        tuple(merge_notes),
    )


def _has_value(rows: Sequence[Sequence[object]], cell: Coordinate) -> bool:
    row, col = cell
    if row >= len(rows) or col >= len(rows[row]):
        return False
    value = rows[row][col]
    return value is not None and (not isinstance(value, str) or bool(value.strip()))
