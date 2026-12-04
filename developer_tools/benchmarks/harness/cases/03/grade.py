from pathlib import Path

from evidence_checks import check_fields


EXPECTED = {
    "cap_eur": 172,
    "superseded_cap_eur": 145,
    "authority": "memo.md",
    "reason": "effective_amendment",
}


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    return check_fields(answer, EXPECTED)
