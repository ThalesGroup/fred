from pathlib import Path

from evidence_checks import check_fields


EXPECTED = {"speed_percent": 50, "arxiv_id": "2509.04100v1"}


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    return check_fields(answer, EXPECTED)
