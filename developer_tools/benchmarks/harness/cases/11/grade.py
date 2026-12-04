from pathlib import Path

from evidence_checks import check_fields


EXPECTED = {
    "avis_ouvert": "43921-2026",
    "avis_clos": "26-74784",
    "date_candidature": "2026-02-25",
    "offres_recues": 16,
    "laureat": None,
}


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    return check_fields(answer, EXPECTED)
