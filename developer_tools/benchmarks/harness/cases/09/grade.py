import re
from pathlib import Path

from office_checks import read_text


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    memo = read_text(outputs / "memo.md").lower()
    return {
        "structure": bool(re.search(r"^#\s+\S", memo, re.M))
        and len(re.findall(r"^##+ +\S", memo, re.M)) >= 2,
        "length": 0 < len(memo.split()) < 180,
        "decision_label_present": "extend pilot" in memo,
        "percentages_present": all(
            re.search(rf"(?<![\d.]){number}(?:\.0+)?\s*%", memo) for number in (80, 85)
        ),
        "follow_up": "mira patel" in memo and "2027-02-12" in memo,
        "sources": "pilot.csv" in memo and "decision.md" in memo,
    }
