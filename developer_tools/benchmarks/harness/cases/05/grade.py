from pathlib import Path

from evidence_checks import check_fields


EXPECTED = {"revised_eur": 1208000, "change_eur": -77000}


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    return check_fields(answer, EXPECTED)
