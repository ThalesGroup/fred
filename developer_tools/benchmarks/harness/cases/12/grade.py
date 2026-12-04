import csv
import re
from pathlib import Path

from office_checks import read_text

EXPECTED = [
    ["INC-24", "triage@example.org", "45"],
    ["INC-25", "index@example.org", "25"],
    ["INC-21", "finance@example.org", "10"],
]


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    try:
        rows = list(
            csv.reader(read_text(outputs / "queue.csv").splitlines(), strict=True)
        )
    except csv.Error:
        rows = []
    memo = read_text(outputs / "handoff.md")
    lines = [line for line in memo.splitlines() if re.search(r"INC-\d+", line)]
    return {
        "header": rows[:1] == [["id", "contact", "minutes_over"]],
        "queue": rows[1:] == EXPECTED,
        "handoff_ids": sorted(re.findall(r"INC-\d+", memo))
        == sorted(row[0] for row in EXPECTED),
        "handoff_contacts": len(lines) == len(EXPECTED)
        and all(
            any(
                ticket in line and re.findall(r"[\w.+-]+@[\w.-]+\w", line) == [contact]
                for line in lines
            )
            for ticket, contact, _ in EXPECTED
        ),
    }
