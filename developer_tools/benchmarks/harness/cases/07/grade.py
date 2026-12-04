from pathlib import Path

from office_checks import workbook


def grade(answer: str, outputs: Path) -> dict[str, bool]:
    original = workbook(Path(__file__).with_name("register.xlsx"))
    actual = workbook(outputs / "updated.xlsx")
    rows = actual.get("Projects", [])
    return {
        "owners_preserved": actual.get("Owners") == original["Owners"],
        "other_values_preserved": all(len(row) == 3 for row in rows)
        and [(row[0], row[2]) for row in rows]
        == [(row[0], row[2]) for row in original["Projects"]],
        "owner_lookup": [row[1] for row in rows if len(row) >= 2]
        == ["Owner", "Noel Roy", "Rosa Kim", "Noel Roy", "X9", None],
    }
