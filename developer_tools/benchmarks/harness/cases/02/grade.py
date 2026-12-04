from pathlib import Path

from evidence_checks import check_fields


EXPECTED = {
    "outreach_system": "FaMA",
    "outreach_success_percent": 98,
    "strategy_system": "MBTI-in-Thoughts",
    "priming": "analytical",
    "needs_retraining": False,
    "outreach_source": "a.md",
    "strategy_source": "c.md",
}


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    return check_fields(answer, EXPECTED)
