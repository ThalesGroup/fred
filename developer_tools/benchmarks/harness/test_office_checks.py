import runpy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from openpyxl import Workbook, load_workbook

CASES = Path(__file__).parent / "cases"


class OfficeChecksTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.out = Path(temp.name)

    def passes(self, case):
        grade = runpy.run_path(str(CASES / case / "grade.py"))["grade"]
        checks = grade("", self.out)
        self.assertTrue(checks)
        self.assertTrue(all(type(value) is bool for value in checks.values()))
        return all(checks.values())

    def test_missing_artifacts(self):
        for case in ("07", "08", "09", "10", "12"):
            with self.subTest(case=case):
                self.assertFalse(self.passes(case))

    def test_edit_preserves_other_values_and_uses_latest_revision(self):
        book = load_workbook(CASES / "07/register.xlsx")
        book.save(self.out / "updated-v2.xlsx")
        self.assertFalse(self.passes("07"))
        for row, owner in enumerate(["Noel Roy", "Rosa Kim", "Noel Roy"], start=2):
            book["Projects"][f"B{row}"] = owner
        book.save(self.out / "updated-v10.xlsx")
        self.assertTrue(self.passes("07"))
        book["Projects"]["C2"] = 0
        book.save(self.out / "updated-v11.xlsx")
        self.assertFalse(self.passes("07"))

    def test_summary_and_variance(self):
        for case, filename, title, rows in [
            (
                "08",
                "regional.xlsx",
                "Summary",
                [
                    ["Region", "Q1", "Q2", "Total"],
                    ["North", 550, 500, 1050],
                    ["South", 200, 0, 200],
                    ["All", 750, 500, 1250],
                ],
            ),
            (
                "10",
                "variance.xlsx",
                "Variance",
                [
                    ["Department", "Budget", "Actual", "Remaining", "Status"],
                    ["Sales", 800, 950, -150, "OVER"],
                    ["Design", 1000, 1000, 0, "OK"],
                    ["Training", 400, 0, 400, "OK"],
                    ["Support", 1500, 800, 700, "OK"],
                    ["Total", 3700, 2750, 950, None],
                ],
            ),
        ]:
            with self.subTest(case=case):
                path = self.out / filename
                path.write_text("invalid workbook")
                self.assertFalse(self.passes(case))
                book = Workbook()
                book.active.title = title
                for row in rows:
                    book.active.append(row)
                book.save(path)
                self.assertTrue(self.passes(case))
                book.active["C2"] = 99
                book.save(path)
                self.assertFalse(self.passes(case))

    def test_memo(self):
        path = self.out / "memo.md"
        text = "# Pilot\n## Extend pilot\n80% falls short of 85%.\n## Review\nMira Patel on 2027-02-12. Sources: decision.md and pilot.csv."
        path.write_text(text)
        self.assertTrue(self.passes("09"))
        path.write_text(text.replace("80%", "180%"))
        self.assertFalse(self.passes("09"))

    def test_handoff(self):
        queue = "id,contact,minutes_over\nINC-24,triage@example.org,45\nINC-25,index@example.org,25\nINC-21,finance@example.org,10\n"
        (self.out / "queue.csv").write_text(queue)
        path = self.out / "handoff.md"
        text = "INC-21 finance@example.org\nINC-24 triage@example.org\nINC-25 index@example.org"
        path.write_text(text)
        self.assertTrue(self.passes("12"))
        path.write_text(text.replace("finance", "triage"))
        self.assertFalse(self.passes("12"))
