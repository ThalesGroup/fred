# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Native table boundaries survive notes, hidden cells and recalculation."""

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.worksheet.table import Table, TableColumn

from knowledge_flow_worker.core.processors.input.excel_processor.excel_processor import ExcelProcessor


@pytest.mark.parametrize("recalc", [False, True])
def test_native_table_excludes_adjacent_note_and_totals(tmp_path, monkeypatch, recalc):
    wb = Workbook()
    ws = wb.active
    ws.title = "Records"
    ws.append(["Review this workbook before using it"])
    ws.append(["Record", "Owner", "Amount"])
    ws.append(["R-01", "Ada", 10])
    ws.append(["R-02", "Sam", 20])
    ws.append(["Total", None, 30])
    ws.add_table(Table(displayName="RecordsTable", ref="A2:C5", totalsRowCount=1))
    path = tmp_path / "source.xlsx"
    wb.save(path)

    def recalculate(source):
        # Model LibreOffice losing the declaration while preserving cell values.
        converted = load_workbook(source)
        converted.active.tables.clear()
        destination = tmp_path / "recalc"
        destination.mkdir()
        target = destination / "source.xlsx"
        converted.save(target)
        return str(target)

    monkeypatch.setattr(
        "knowledge_flow_worker.core.processors.input.excel_processor.excel_processor.recalc_with_libreoffice",
        recalculate,
    )
    processor = ExcelProcessor()
    processor.recalc = recalc
    extractor = processor._build_extractor(str(path))
    summary = extractor.extract()[0]
    assert len(summary.tables) == 1
    table = summary.tables[0]
    assert table.id == "Records.t1"
    assert table.plage == "A2:C4"
    assert list(table.df.columns) == ["Record", "Owner", "Amount"]
    assert table.df["Record"].tolist() == ["R-01", "R-02"]
    assert {r.bbox for r in summary.residuals} == {(0, 0, 0, 0), (4, 0, 4, 2)}


@pytest.mark.parametrize("header_rows", [0, 1])
def test_native_columns_survive_hidden_header_and_column(tmp_path, header_rows):
    wb = Workbook()
    ws = wb.active
    if header_rows:
        ws.append(["Record", "Internal"])
        ws.row_dimensions[1].hidden = True
    ws.append(["R-01", "hidden"])
    ws.append(["R-02", "hidden"])
    ws.column_dimensions["B"].hidden = True
    ws.add_table(
        Table(
            displayName="RecordsTable",
            ref=f"A1:B{2 + header_rows}",
            headerRowCount=header_rows,
            tableColumns=[TableColumn(id=1, name="Record"), TableColumn(id=2, name="Internal")],
        )
    )
    path = tmp_path / "source.xlsx"
    wb.save(path)
    processor = ExcelProcessor()
    processor.recalc = False
    summary = processor._build_extractor(str(path)).extract()[0]
    assert len(summary.tables) == 1
    assert summary.tables[0].df.to_dict("list") == {"Record": ["R-01", "R-02"]}


def test_native_table_rejects_unbounded_ranges(make_extractor):
    extractor = make_extractor([{"name": "Records", "cells": {"A1": "Record", "A2": "R-01"}}])
    extractor.wb_formulas["Records"].add_table(Table(displayName="RecordsTable", ref="A:C"))
    with pytest.raises(ValueError, match="must have a bounded cell range"):
        extractor.extract()


def test_rejected_heuristic_table_does_not_count_as_extracted(make_extractor):
    extractor = make_extractor(
        [
            {
                "name": "Records",
                "cells": {
                    "A1": "Note",
                    "A2": "Record",
                    "B2": "Owner",
                    "A3": "R-01",
                    "B3": "Ada",
                },
            }
        ]
    )
    summary = extractor.extract()[0]
    assert summary.tables == []
    assert summary.coverage == 0


def test_native_table_rejects_an_unbounded_column_range(make_extractor):
    extractor = make_extractor([{"name": "Records", "cells": {"A1": "Record", "B1": "Owner", "A2": "R-01", "B2": "Ada"}}])
    # openpyxl permits whole-column declarations, which cannot delimit records.
    extractor.wb_formulas["Records"].add_table(Table(displayName="RecordsTable", ref="A:B"))
    grid, structure = extractor.a2_load_and_capture("Records")
    with pytest.raises(ValueError, match="must have a bounded cell range"):
        extractor.a3_detect_tables("Records", grid, structure)
