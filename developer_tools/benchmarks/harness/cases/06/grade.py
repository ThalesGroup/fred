from pathlib import Path

from evidence_checks import check_fields


EXPECTED = {"shipped": 2100, "returned": 93, "rate_percent": 4.43}


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    return check_fields(answer, EXPECTED)
