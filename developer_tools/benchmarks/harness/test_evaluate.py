import asyncio
import tempfile
import unittest
import json
from pathlib import Path

from evaluate import execute, load_case, report, rows, regrade


class EvaluationTest(unittest.TestCase):
    def test_matrix_and_replay(self):
        async def fake(harness, model, prompt, inputs, outputs, events):
            self.assertEqual(
                sorted(p.name for p in inputs.iterdir()), ["a.md", "b.md", "c.md"]
            )
            self.assertFalse(list(outputs.iterdir()))
            if harness == "react":
                raise TimeoutError
            return dict(answer="wrong", status="completed", metrics={})

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "run"
            config = dict(
                cases=["01"],
                harnesses=["react", "deep"],
                model="offline",
                timeout_seconds=5,
            )
            asyncio.run(execute(root, config, [load_case("01")], fake))
            self.assertEqual(
                report(root)["cases"]["01"], dict(react="error", deep="fail")
            )
            attempts = rows(root / "attempts.jsonl")
            (root / "01-deep" / "answer.md").write_text(
                '{"speed_percent":50,"arxiv_id":"2509.04100v1"}'
            )
            regrade(root)
            self.assertEqual(report(root)["cases"]["01"]["deep"], "pass")
            self.assertEqual(report(root)["common_passes"], [])
            manifest = root / "manifest.json"
            data = json.loads(manifest.read_text())
            data["definitions"][0]["fingerprint"] = "changed"
            manifest.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "Case 01 changed"):
                regrade(root)
            self.assertEqual(len(rows(root / "scores.jsonl")), 4)
            self.assertEqual(rows(root / "attempts.jsonl"), attempts)

    def test_reject_path_as_case(self):
        with self.assertRaises(ValueError):
            load_case("../01")
