from pathlib import Path

from office_checks import workbook


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    rows = workbook(outputs / "variance.xlsx").get("Variance", [])
    return {
        "schema": len(rows) == 6
        and rows[0] == ("Department", "Budget", "Actual", "Remaining", "Status"),
        "overspend": rows[1:2] == [("Sales", 800, 950, -150, "OVER")],
        "balanced": rows[2:3] == [("Design", 1000, 1000, 0, "OK")],
        "pending_excluded": rows[3:4] == [("Training", 400, 0, 400, "OK")],
        "refund": rows[4:5] == [("Support", 1500, 800, 700, "OK")],
        "total": rows[5:] == [("Total", 3700, 2750, 950, None)],
    }
