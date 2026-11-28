"""Published images may lag behind swift when their inputs have not changed."""

import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SCAN = ROOT / ".claude/skills/vulnerability-scan/scripts/scan.py"
spec = importlib.util.spec_from_file_location("vulnerability_scan", SCAN)
scan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scan)
MANIFEST = json.loads((ROOT / ".github/docker-images.json").read_text())


class PublishedImageRevisionTest(unittest.TestCase):
    def test_agent_build_uses_fresh_local_base(self):
        image = next(image for image in MANIFEST["images"] if image["name"] == "fred-agents")
        base_ref = "fred-trivy-assessment/agent-pod-base:123456789abc"
        with patch.object(scan, "run") as run, patch.object(scan, "inspect_image", return_value={"ref": "agent"}):
            scan.build_image(image, "123456789abcdef", use_cache=False, base_ref=base_ref)
        command = run.call_args.args
        self.assertNotIn("--pull", command)
        self.assertIn(f"BASE_IMAGE={base_ref}", command)

    def test_frontend_build_uses_repository_node_version(self):
        image = next(image for image in MANIFEST["images"] if image["name"] == "frontend")
        with patch.object(scan, "run") as run, patch.object(scan, "inspect_image", return_value={"ref": "frontend"}):
            scan.build_image(image, "123456789abcdef", use_cache=False)
        command = run.call_args.args
        self.assertIn("--pull", command)
        self.assertIn(f"NODE_VERSION={(ROOT / '.nvmrc').read_text().strip()}", command)

    def test_unchanged_image_can_retain_older_revision(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)

            def git(*args: str) -> str:
                return subprocess.run(
                    ["git", "-C", tmp, *args], check=True, capture_output=True, text=True
                ).stdout.strip()

            git("init", "-q", "-b", "swift")
            git("config", "user.email", "t@example.com")
            git("config", "user.name", "t")
            source = repo / "developer_tools/benchmarks/ws_bench.go"
            source.parent.mkdir(parents=True)
            source.write_text("package main\n")
            git("add", ".")
            git("commit", "-q", "-m", "published")
            revision = git("rev-parse", "HEAD")

            note = repo / "docs/note.md"
            note.parent.mkdir(parents=True)
            note.write_text("documentation\n")
            git("add", ".")
            git("commit", "-q", "-m", "documentation")
            scan.verify_published_revision(MANIFEST, "ws-bench", revision, git("rev-parse", "HEAD"), repo)

            source.write_text("package main\n// changed\n")
            git("add", ".")
            git("commit", "-q", "-m", "benchmark source")
            with self.assertRaisesRegex(ValueError, "changed build inputs"):
                scan.verify_published_revision(MANIFEST, "ws-bench", revision, git("rev-parse", "HEAD"), repo)


if __name__ == "__main__":
    unittest.main()
