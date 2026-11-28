"""Pull-request image selection against the real manifest and temporary Git histories."""

import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import tomllib
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "select_docker_images.py"
spec = importlib.util.spec_from_file_location("select_docker_images", SCRIPT)
s = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = s
spec.loader.exec_module(s)

MANIFEST = json.loads((ROOT / ".github" / "docker-images.json").read_text())
ALL = {image["name"] for image in MANIFEST["images"]}
KF = "knowledge-flow-backend"
KF_INPUTS = next(image for image in MANIFEST["images"] if image["name"] == KF)["pr_inputs"]


def built(*changed: str) -> set[str]:
    return {name for name, paths in s.select(MANIFEST, list(changed)).items() if paths}


def published(*changed: str) -> set[str]:
    return {name for name, paths in s.select_swift(MANIFEST, list(changed)).items() if paths}


class SelectionTest(unittest.TestCase):
    def test_agent_base_and_final_are_selected_together(self):
        for path in ("apps/fred-agents/base/uv.lock", "apps/fred-agents/dockerfiles/Dockerfile-base"):
            selected = built(path)
            self.assertIn("agent-pod-base", selected)
            self.assertIn("fred-agents", selected)

    def test_agent_only_changes_do_not_scan_unchanged_base(self):
        path = "apps/fred-agents/uv.lock"
        self.assertEqual(built(path), {"fred-agents"})
        self.assertEqual(built("libs/capabilities/fred-capability-documents/a.py"), {"fred-agents"})
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "github-output"
            with (
                patch.object(s, "changed_paths", return_value=[path]),
                patch.object(sys, "argv", [str(SCRIPT), "--publish", "false", "--base", "a", "--head", "b"]),
                patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}),
                redirect_stdout(io.StringIO()),
            ):
                self.assertEqual(s.main(), 0)
            scan_line = next(line for line in output.read_text().splitlines() if line.startswith("scan_include="))
            self.assertNotIn({"name": "agent-pod-base"}, json.loads(scan_line.split("=", 1)[1]))
            build_line = next(line for line in output.read_text().splitlines() if line.startswith("include="))
            agent = next(image for image in json.loads(build_line.split("=", 1)[1]) if image["name"] == "fred-agents")
            self.assertFalse(agent["base_changed"])

    def test_documentation_builds_nothing(self):
        self.assertEqual(built("docs/swift/rfc/X.md", "CLAUDE.md"), set())

    def test_markdown_under_apps_is_code(self):
        # The fred-agents pyproject builds with its README, so it is not documentation.
        self.assertEqual(built("apps/fred-agents/README.md"), {"fred-agents"})

    def test_frontend_application_builds_only_frontend(self):
        self.assertEqual(built("apps/frontend/src/App.tsx", "apps/frontend/package-lock.json"), {"frontend"})

    def test_node_baseline_builds_only_frontend(self):
        self.assertEqual(built(".nvmrc"), {"frontend"})

    def test_npm_package_producer_builds_nothing(self):
        self.assertEqual(built("libs/frontend/ui/src/index.tsx"), set())

    def test_known_inputs_build_their_consumers(self):
        cases = {
            "libs/fred-sdk/fred_sdk/x.py": {"agent-pod-base", "fred-agents", "control-plane-backend"},
            "libs/fred-runtime/pyproject.toml": {"agent-pod-base", "fred-agents"},
            "libs/capabilities/fred-capability-documents/a.py": {"fred-agents"},
            "apps/control-plane-backend/control_plane_backend/a.py": {"control-plane-backend"},
            "apps/fred-agents/dockerfiles/Dockerfile-prod": {"fred-agents"},
            "developer_tools/benchmarks/ws_bench.go": {"ws-bench"},
            "developer_tools/benchmarks/Dockerfile": {"ws-bench"},
            "developer_tools/benchmarks/.dockerignore": {"ws-bench"},
        }
        for path, expected in cases.items():
            self.assertEqual(built(path), expected, path)

    def test_ws_bench_uses_the_standard_pr_scan(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "github-output"
            with (
                patch.object(s, "changed_paths", return_value=["developer_tools/benchmarks/ws_bench.go"]),
                patch.object(sys, "argv", [str(SCRIPT), "--publish", "false", "--base", "a", "--head", "b"]),
                patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}),
                redirect_stdout(io.StringIO()),
            ):
                self.assertEqual(s.main(), 0)
            scan_line = next(line for line in output.read_text().splitlines() if line.startswith("scan_include="))
            self.assertEqual(json.loads(scan_line.split("=", 1)[1]), [{"name": "ws-bench"}])

    def test_shared_inputs_build_their_consumers(self):
        shared = {"agent-pod-base", "fred-agents", KF, "knowledge-flow-backend-pymupdf", "control-plane-backend"}
        for path in (
            "libs/fred-core/fred_core/a.py",
            "libs/fred-pod/pyproject.toml",
            "alembic.ini",
        ):
            self.assertEqual(built(path), shared, path)
        self.assertEqual(built(".dockerignore"), shared | {"frontend"})
        self.assertEqual(built(".github/docker-images.json"), ALL)
        self.assertEqual(built("apps/knowledge-flow-backend/app/main.py"), {KF, "knowledge-flow-backend-pymupdf"})
        self.assertEqual(built("scripts/download_models.py"), {KF, "knowledge-flow-backend-pymupdf", "frontend"})
        self.assertEqual(built("developer_tools/benchmarks/pdf_ingestion.py"), set())
        self.assertEqual(built("developer_tools/benchmarks/pdf_image_smoke.py"), set())
        self.assertEqual(built("developer_tools/benchmarks/monitor_fds.sh"), set())

    def test_missing_copy_regression_still_rebuilds(self):
        # Declaring a new local dependency edits a pyproject already in the inputs,
        # so the image builds and an absent COPY fails the check.
        self.assertIn(KF, built("apps/knowledge-flow-backend/pyproject.toml"))
        self.assertIn(KF, built("libs/fred-core/pyproject.toml"))

    def test_unknown_path_falls_back_to_general(self):
        self.assertEqual(built("new-top-level/thing.py"), ALL)

    def test_docker_excluded_tests_build_nothing(self):
        for path in (
            "apps/control-plane-backend/tests/test_api.py",
            "libs/fred-core/test_outbound_identity_provider.py",
            "apps/frontend/src/app/userPreferences.test.ts",
            "apps/frontend/scripts/theme-overlay.test.mjs",
            "developer_tools/benchmarks/sse_managed_test.go",
            "scripts/check_pdf_dependencies.py",
        ):
            self.assertEqual(built(path), set(), path)

    def test_selection_is_a_union(self):
        self.assertEqual(built("docs/a.md", "apps/frontend/src/a.ts"), {"frontend"})
        self.assertEqual(built("apps/frontend/src/a.ts", "libs/fred-core/a.py"), ALL - {"ws-bench"})

    def test_rule_naming_an_unknown_image_is_rejected(self):
        broken = json.loads(json.dumps(MANIFEST))
        broken["pr_selection"]["rules"][0]["images"] = ["ghost"]
        with self.assertRaises(ValueError):
            s.validate(broken)

    def test_pattern_depth(self):
        self.assertTrue(s.matches("README.md", "*.md"))
        self.assertFalse(s.matches("apps/x/README.md", "*.md"))
        self.assertTrue(s.matches("docs/a/b/c.md", "docs/**"))
        self.assertFalse(s.matches("docsx/a.md", "docs/**"))


class SwiftSelectionTest(unittest.TestCase):
    def test_capability_changes_do_not_rebuild_base_or_other_apps(self):
        self.assertEqual(published("libs/capabilities/fred-capability-mcp/tool.py"), {"fred-agents"})
        self.assertEqual(published("apps/fred-agents/uv.lock"), {"fred-agents"})

    def test_base_changes_rebuild_agent(self):
        self.assertEqual(published("apps/fred-agents/base/uv.lock"), {"agent-pod-base", "fred-agents"})
        self.assertEqual(published("libs/fred-runtime/fred_runtime/app.py"), {"agent-pod-base", "fred-agents"})
        self.assertEqual(
            published("libs/fred-sdk/fred_sdk/contracts/context.py"),
            {"agent-pod-base", "fred-agents", "control-plane-backend"},
        )

    def test_frontend_and_backend_changes_are_local(self):
        self.assertEqual(published("apps/frontend/src/App.tsx"), {"frontend"})
        self.assertEqual(published("apps/control-plane-backend/control_plane_backend/main.py"), {"control-plane-backend"})
        self.assertEqual(published("apps/knowledge-flow-backend/app/main.py"), {KF, "knowledge-flow-backend-pymupdf"})
        self.assertEqual(published("developer_tools/benchmarks/pdf_ingestion.py"), set())
        self.assertEqual(published("developer_tools/benchmarks/pdf_image_smoke.py"), set())

    def test_ws_bench_sources_publish_only_ws_bench(self):
        for path in (
            "developer_tools/benchmarks/ws_bench.go",
            "developer_tools/benchmarks/go.mod",
            "developer_tools/benchmarks/go.sum",
            "developer_tools/benchmarks/Dockerfile",
            "developer_tools/benchmarks/.dockerignore",
        ):
            self.assertEqual(published(path), {"ws-bench"}, path)
        self.assertEqual(published("developer_tools/benchmarks/monitor_fds.sh"), set())
        self.assertEqual(published("developer_tools/benchmarks/sse_managed_test.go"), set())

    def test_shared_input_and_unknown_path_are_conservative(self):
        self.assertEqual(published("libs/fred-core/fred_core/foo.py"), ALL - {"ws-bench", "frontend"})
        self.assertEqual(published("new-top-level/build.cfg"), ALL)
        self.assertEqual(published("docs/swift/foo.md"), set())
        self.assertEqual(published("libs/frontend/ui/src/index.tsx"), set())
        self.assertEqual(published("scripts/tests/test_select_docker_images.py"), set())
        self.assertEqual(published("apps/control-plane-backend/tests/test_api.py"), set())
        self.assertEqual(published("libs/fred-core/test_outbound_identity_provider.py"), set())
        self.assertEqual(published("apps/frontend/src/app/userPreferences.test.ts"), set())
        self.assertEqual(published("scripts/check_pdf_dependencies.py"), set())


class KnowledgeFlowInputsTest(unittest.TestCase):
    """The static list must cover what the image really consumes."""

    def covered(self, path: str) -> bool:
        return any(s.matches(path, p) or s.matches(path + "/x", p) for p in KF_INPUTS)

    def test_every_copy_source_is_an_input(self):
        dockerfile = ROOT / "apps/knowledge-flow-backend/dockerfiles/Dockerfile-prod"
        self.assertTrue(self.covered("apps/knowledge-flow-backend/dockerfiles/Dockerfile-prod"))
        for line in dockerfile.read_text().splitlines():
            if not line.startswith("COPY") or "--from=" in line:
                continue
            sources = [t for t in line.split()[1:-1] if not t.startswith("--")]
            for source in sources:
                path = source.rstrip("/").removesuffix("/.").removesuffix("*")
                self.assertTrue(self.covered(path), f"COPY {source} is not in pr_inputs")

    def test_every_local_dependency_is_an_input(self):
        pending, seen = [ROOT / "apps/knowledge-flow-backend"], set()
        while pending:
            project = pending.pop()
            if project in seen:
                continue
            seen.add(project)
            rel = project.relative_to(ROOT).as_posix()
            self.assertTrue(self.covered(rel), f"{rel} is a local dependency missing from pr_inputs")
            sources = tomllib.loads((project / "pyproject.toml").read_text())
            for source in sources.get("tool", {}).get("uv", {}).get("sources", {}).values():
                if isinstance(source, dict) and "path" in source:
                    pending.append((project / source["path"]).resolve())
        self.assertGreater(len(seen), 1)


class ChangedPathsTest(unittest.TestCase):
    def test_diff_from_last_success_includes_a_skipped_push(self):
        with tempfile.TemporaryDirectory() as tmp:

            def git(*args):
                return subprocess.run(
                    ["git", "-C", tmp, *args], check=True, capture_output=True, text=True
                ).stdout.strip()

            git("init", "-q", "-b", "main")
            git("config", "user.email", "t@example.com")
            git("config", "user.name", "t")
            (Path(tmp) / "README.md").write_text("base")
            git("add", ".")
            git("commit", "-q", "-m", "last successful publish")
            published_sha = git("rev-parse", "HEAD")

            backend = Path(tmp) / "apps/control-plane-backend/app.py"
            backend.parent.mkdir(parents=True)
            backend.write_text("changed")
            git("add", ".")
            git("commit", "-q", "-m", "unpublished push")

            docs = Path(tmp) / "docs/note.md"
            docs.parent.mkdir(parents=True)
            docs.write_text("docs only")
            git("add", ".")
            git("commit", "-q", "-m", "latest push")

            changed = s.changed_paths(published_sha, git("rev-parse", "HEAD"), repo=tmp)

        self.assertEqual(published(*changed), {"control-plane-backend"})

    def test_renames_and_deletions_report_both_sides(self):
        with tempfile.TemporaryDirectory() as tmp:

            def git(*args):
                return subprocess.run(
                    ["git", "-C", tmp, *args], check=True, capture_output=True, text=True
                ).stdout.strip()

            git("init", "-q", "-b", "main")
            git("config", "user.email", "t@example.com")
            git("config", "user.name", "t")
            for name in ("docs/moved.md", "docs/gone.md"):
                (Path(tmp) / name).parent.mkdir(parents=True, exist_ok=True)
                (Path(tmp) / name).write_text(name * 50)
            git("add", ".")
            git("commit", "-q", "-m", "base")
            base = git("rev-parse", "HEAD")
            (Path(tmp) / "libs/fred-core").mkdir(parents=True)
            # A non-ASCII name must come back verbatim, not C-quoted, to match pr_inputs.
            git("mv", "docs/moved.md", "libs/fred-core/café.md")
            git("rm", "-q", "docs/gone.md")
            git("commit", "-q", "-m", "head")

            changed = s.changed_paths(base, git("rev-parse", "HEAD"), repo=tmp)

        self.assertEqual(set(changed), {"docs/moved.md", "libs/fred-core/café.md", "docs/gone.md"})
        self.assertIn(KF, built(*changed))


if __name__ == "__main__":
    unittest.main()
