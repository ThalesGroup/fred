from pathlib import Path

from office_checks import workbook


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    rows = workbook(outputs / "regional.xlsx").get("Summary", [])
    return {
        "schema": len(rows) == 4 and rows[0] == ("Region", "Q1", "Q2", "Total"),
        "north": rows[1:2] == [("North", 550, 500, 1050)],
        "south": rows[2:3] == [("South", 200, 0, 200)],
        "total": rows[3:] == [("All", 750, 500, 1250)],
    }
