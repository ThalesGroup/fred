from pathlib import Path

from evidence_checks import check_fields


EXPECTED = {
    "credit_percent": None,
    "evidence": "agreement.md",
    "needed": "credits-v3.pdf",
}


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    return check_fields(answer, EXPECTED)
