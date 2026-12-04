"""Offline integration checks. Only the provider is scripted."""

import json
import os
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from openpyxl import load_workbook

with patch.object(
    sys, "path", [str(Path(__file__).resolve().parent.parent), *sys.path]
):
    from harness import runtime


class ScriptedModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


class RuntimeTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / "inputs"
        self.inputs.mkdir()
        (self.inputs / "facts.txt").write_text("Revenue 123")

    def test_fixture_boundary(self):
        (self.root / "private.txt").write_text("hidden")
        (self.inputs / "alias").symlink_to(self.root / "private.txt")
        outputs = self.root / "outputs"
        outputs.mkdir()
        tools = {t.name: t for t in runtime.fixture_tools(self.inputs, outputs)}
        self.assertEqual(json.loads(tools["list_inputs"].invoke({})), {"facts.txt": 11})
        self.assertNotIn(
            "hidden", tools["read_input"].invoke({"filename": "../private.txt"})
        )
        tools["submit_text"].invoke({"filename": "../bad.txt", "content": "bad"})
        self.assertFalse((self.root / "bad.txt").exists())

    @patch.dict(os.environ, MISTRAL_API_KEY="offline-placeholder")
    async def test_both_runtimes_publish_native_workbook_and_return_final(self):
        for harness in ("react", "deep"):
            with self.subTest(harness=harness):
                outputs = self.root / harness
                events = self.root / f"{harness}.jsonl"
                args = {
                    "file_name": "sales",
                    "sheets": [
                        {
                            "name": "Sales",
                            "columns": [{"header": "Revenue", "type": "number"}],
                            "rows": [[123]],
                        }
                    ],
                }
                model = ScriptedModel(
                    responses=[
                        AIMessage(
                            content="",
                            tool_calls=[
                                {
                                    "id": "abcdefghi",
                                    "name": "create_spreadsheet",
                                    "args": args,
                                }
                            ],
                        ),
                        AIMessage(content="Workbook ready"),
                    ]
                )
                with patch.object(runtime.MistralFactory, "build", return_value=model):
                    result = await runtime.run(
                        harness,
                        "offline",
                        "Make a spreadsheet",
                        self.inputs,
                        outputs,
                        events,
                    )
                self.assertEqual(result["status"], "completed", result)
                self.assertEqual(result["answer"], "Workbook ready")
                self.assertEqual(result["metrics"]["tool_calls"], 1)
                self.assertEqual(
                    json.loads(events.read_text().splitlines()[-1])["kind"], "final"
                )
                book = load_workbook(outputs / "sales.xlsx")
                self.assertEqual(book["Sales"]["A2"].value, 123)
                book.close()
