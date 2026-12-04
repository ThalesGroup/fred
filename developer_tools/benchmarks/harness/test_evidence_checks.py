import json
import runpy
import unittest
from pathlib import Path

from evidence_checks import check_fields


class EvidenceChecksTest(unittest.TestCase):
    def test_case_answers(self):
        for number in ("01", "02", "03", "04", "05", "06", "11"):
            with self.subTest(case=number):
                directory = Path(__file__).parent / "cases" / number
                module = runpy.run_path(str(directory / "grade.py"))
                grade = module["grade"]
                expected = module["EXPECTED"]
                self.assertTrue(all(grade(json.dumps(expected), directory).values()))
                self.assertFalse(any(grade("No answer", directory).values()))
                for key in expected:
                    wrong = {**expected, key: "incorrect"}
                    self.assertFalse(grade(json.dumps(wrong), directory)[key])

    def test_missing_null_and_ambiguous_values(self):
        expected = {"credit": None, "known": False}
        for invalid in (
            '{"known":false}',
            '{"credit":null,"known":0}',
            '{"credit":12,"credit":null,"known":false}',
        ):
            self.assertFalse(all(check_fields(invalid, expected).values()))
        fenced = '```json\n{"known":false,"credit":null}\n```'
        self.assertTrue(all(check_fields(fenced, expected).values()))
