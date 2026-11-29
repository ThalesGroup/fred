"""Pull-request image selection against the real manifest and temporary Git histories."""

import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import tomllib

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "select_docker_images.py"
spec = importlib.util.spec_from_file_location("select_docker_images", SCRIPT)
s = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = s
spec.loader.exec_module(s)

MANIFEST = json.loads((ROOT / ".github" / "docker-images.json").read_text())
ALL = {image["name"] for image in MANIFEST["images"]}
KF = "knowledge-flow-backend"
KF_INPUTS = next(image for image in MANIFEST["images"] if image["name"] == KF)[
    "pr_inputs"
]


def built(*changed: str) -> set[str]:
    return {name for name, paths in s.select(MANIFEST, list(changed)).items() if paths}


class SelectionTest(unittest.TestCase):
    def test_agent_base_and_final_are_selected_together(self):
        for path in (
            "images/agent-pod-base/uv.lock",
            "images/agent-pod-base/Dockerfile",
        ):
            self.assertEqual(built(path), {"agent-pod-base", "fred-agents"})

    def test_agent_only_changes_do_not_scan_unchanged_base(self):
        path = "apps/fred-agents/uv.lock"
        self.assertIn("fred-agents", built(path))
        self.assertNotIn("agent-pod-base", built(path))
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "github-output"
            with (
                patch.object(s, "changed_paths", return_value=[path]),
                patch.object(
                    sys,
                    "argv",
                    [str(SCRIPT), "--publish", "false", "--base", "a", "--head", "b"],
                ),
                patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}),
                redirect_stdout(io.StringIO()),
            ):
                self.assertEqual(s.main(), 0)
            lines = output.read_text().splitlines()
            scan = json.loads(
                next(line for line in lines if line.startswith("scan_include=")).split(
                    "=", 1
                )[1]
            )
            self.assertNotIn({"name": "agent-pod-base"}, scan)
            build = json.loads(
                next(line for line in lines if line.startswith("include=")).split(
                    "=", 1
                )[1]
            )
            agent = next(image for image in build if image["name"] == "fred-agents")
            self.assertFalse(agent["base_changed"])

    def test_documentation_builds_nothing(self):
        self.assertEqual(
            built("docs/architecture/03-security.md", "CLAUDE.md"),
            set(),
        )

    def test_markdown_under_apps_is_code(self):
        # The fred-agents pyproject builds with its README, so it is not documentation.
        self.assertEqual(
            built("apps/fred-agents/README.md"),
            ALL
            - {
                KF,
                "knowledge-flow-worker",
                "knowledge-flow-worker-pymupdf",
                "agent-pod-base",
            },
        )

    def test_manager_publishes_the_control_plane_image(self):
        manifest = json.loads(
            (
                Path(__file__).resolve().parents[2] / ".github/docker-images.json"
            ).read_text()
        )
        images = {entry["name"]: entry for entry in manifest["images"]}
        self.assertNotIn("control-plane", images)
        self.assertEqual(images["control-plane-backend"]["context"], ".")
        self.assertEqual(
            images["control-plane-backend"]["dockerfile"],
            "apps/control-plane/dockerfiles/Dockerfile-prod",
        )
        self.assertIn("control-plane-backend", built("apps/control-plane/src/main.rs"))

    def test_frontend_application_builds_only_frontend(self):
        self.assertEqual(
            built("apps/frontend/src/App.tsx", "apps/frontend/package-lock.json"),
            {"frontend"},
        )

    def test_node_baseline_builds_only_frontend(self):
        self.assertEqual(built(".nvmrc"), {"frontend"})

    def test_shared_scanner_change_includes_knowledge_flow_images(self):
        self.assertEqual(built(".github/actions/setup-trivy/action.yml"), ALL)

    def test_npm_package_producer_builds_nothing(self):
        self.assertEqual(built("libs/frontend/ui/src/index.tsx"), set())

    def test_library_outside_knowledge_flow_skips_it(self):
        self.assertEqual(
            built("libs/fred-runtime/pyproject.toml"),
            ALL - {KF, "knowledge-flow-worker", "knowledge-flow-worker-pymupdf"},
        )
        for path in (
            "libs/capabilities/fred-capability-documents/a.py",
            "apps/fred-agents/dockerfiles/Dockerfile-prod",
        ):
            self.assertEqual(
                built(path),
                ALL
                - {
                    KF,
                    "knowledge-flow-worker",
                    "knowledge-flow-worker-pymupdf",
                    "agent-pod-base",
                },
                path,
            )

    def test_knowledge_flow_inputs_build_everything(self):
        for path in (
            "libs/fred-core/fred_core/a.py",
            "libs/fred-pod/pyproject.toml",
            "libs/fred-sdk/fred_sdk/x.py",
            "alembic.ini",
            ".dockerignore",
            ".github/docker-images.json",
        ):
            self.assertEqual(built(path), ALL, path)
        for path in (
            "scripts/download_models.py",
            "developer_tools/benchmarks/pdf_ingestion.py",
            "developer_tools/benchmarks/pdf_image_smoke.py",
        ):
            self.assertEqual(built(path), ALL - {"agent-pod-base"}, path)

    def test_knowledge_consumers_are_selected_independently(self):
        api = built("apps/knowledge-flow-backend/pyproject.toml")
        worker = built("apps/knowledge-flow-worker/pyproject.toml")
        self.assertIn(KF, api)
        self.assertNotIn("knowledge-flow-worker", api)
        self.assertNotIn(KF, worker)
        self.assertTrue(
            {"knowledge-flow-worker", "knowledge-flow-worker-pymupdf"} <= worker
        )
        self.assertTrue(
            {KF, "knowledge-flow-worker", "knowledge-flow-worker-pymupdf"}
            <= built("libs/fred-knowledge/fred_knowledge/configuration.py")
        )

    def test_missing_copy_regression_still_rebuilds(self):
        # Declaring a new local dependency edits a pyproject already in the inputs,
        # so the image builds and an absent COPY fails the check.
        self.assertIn(KF, built("apps/knowledge-flow-backend/pyproject.toml"))
        self.assertIn(KF, built("libs/fred-core/pyproject.toml"))

    def test_unknown_path_falls_back_to_general(self):
        self.assertEqual(
            built("new-top-level/thing.py"),
            ALL
            - {
                KF,
                "knowledge-flow-worker",
                "knowledge-flow-worker-pymupdf",
                "agent-pod-base",
            },
        )

    def test_selection_is_a_union(self):
        self.assertEqual(built("docs/a.md", "apps/frontend/src/a.ts"), {"frontend"})
        self.assertEqual(built("apps/frontend/src/a.ts", "libs/fred-core/a.py"), ALL)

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


class KnowledgeFlowInputsTest(unittest.TestCase):
    """The static list must cover what the image really consumes."""

    project = "apps/knowledge-flow-backend"
    inputs = KF_INPUTS

    def covered(self, path: str) -> bool:
        return any(s.matches(path, p) or s.matches(path + "/x", p) for p in self.inputs)

    def test_every_copy_source_is_an_input(self):
        dockerfile = ROOT / self.project / "dockerfiles/Dockerfile-prod"
        self.assertTrue(self.covered(self.project + "/dockerfiles/Dockerfile-prod"))
        for line in dockerfile.read_text().splitlines():
            if not line.startswith("COPY") or "--from=" in line:
                continue
            sources = [t for t in line.split()[1:-1] if not t.startswith("--")]
            for source in sources:
                path = source.rstrip("/").removesuffix("/.").removesuffix("*")
                self.assertTrue(
                    self.covered(path), f"COPY {source} is not in pr_inputs"
                )

    def test_every_local_dependency_is_an_input(self):
        pending, seen = [ROOT / self.project], set()
        while pending:
            project = pending.pop()
            if project in seen:
                continue
            seen.add(project)
            rel = project.relative_to(ROOT).as_posix()
            self.assertTrue(
                self.covered(rel), f"{rel} is a local dependency missing from pr_inputs"
            )
            sources = tomllib.loads((project / "pyproject.toml").read_text())
            for source in (
                sources.get("tool", {}).get("uv", {}).get("sources", {}).values()
            ):
                if isinstance(source, dict) and "path" in source:
                    pending.append((project / source["path"]).resolve())
        self.assertGreater(len(seen), 1)


class WorkerInputsTest(KnowledgeFlowInputsTest):
    project = "apps/knowledge-flow-worker"
    inputs = next(
        image["pr_inputs"]
        for image in MANIFEST["images"]
        if image["name"] == "knowledge-flow-worker"
    )


class ChangedPathsTest(unittest.TestCase):
    def test_renames_and_deletions_report_both_sides(self):
        with tempfile.TemporaryDirectory() as tmp:

            def git(*args):
                return subprocess.run(
                    ["git", "-C", tmp, *args],
                    check=True,
                    capture_output=True,
                    text=True,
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

        self.assertEqual(
            set(changed), {"docs/moved.md", "libs/fred-core/café.md", "docs/gone.md"}
        )
        self.assertIn(KF, built(*changed))


if __name__ == "__main__":
    unittest.main()
