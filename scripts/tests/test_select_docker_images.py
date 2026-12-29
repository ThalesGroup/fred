"""Pull-request and Weaver image selection against the real manifest and temporary Git histories."""

import contextlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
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
    def test_documentation_builds_nothing(self):
        self.assertEqual(
            built("docs/architecture/03-security.md", "CLAUDE.md"),
            set(),
        )

    def test_markdown_under_apps_is_code(self):
        # The fred-agents pyproject builds with its README, so it is not documentation.
        self.assertEqual(
            built("apps/fred-agents/README.md"),
            ALL - {KF, "knowledge-flow-worker", "knowledge-flow-worker-pymupdf"},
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
        for path in (
            "libs/fred-runtime/pyproject.toml",
            "libs/capabilities/fred-capability-documents/a.py",
            "apps/fred-agents/dockerfiles/Dockerfile-prod",
        ):
            self.assertEqual(
                built(path),
                ALL - {KF, "knowledge-flow-worker", "knowledge-flow-worker-pymupdf"},
                path,
            )

    def test_knowledge_flow_inputs_build_everything(self):
        for path in (
            "libs/fred-core/fred_core/a.py",
            "libs/fred-pod/pyproject.toml",
            "libs/fred-sdk/fred_sdk/x.py",
            "scripts/download_models.py",
            "developer_tools/benchmarks/pdf_ingestion.py",
            "developer_tools/benchmarks/pdf_image_smoke.py",
            "alembic.ini",
            ".dockerignore",
            ".github/docker-images.json",
        ):
            self.assertEqual(built(path), ALL, path)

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
            ALL - {KF, "knowledge-flow-worker", "knowledge-flow-worker-pymupdf"},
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


class WeaverSelectionTest(unittest.TestCase):
    def setUp(self):
        with patch.object(sys, "path", [str(ROOT / "scripts"), *sys.path]):
            import weaver_images
        self.module = weaver_images
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        self.base, self.head = "a" * 40, "b" * 40
        self.candidates = [image for image in MANIFEST["images"] if image["publish"]]
        self.names = {image["name"] for image in self.candidates}
        self.base_digest = "sha256:" + "1" * 64
        self.image_digest = "sha256:" + "2" * 64
        self.registry = patch.object(
            weaver_images,
            "registry_digest",
            side_effect=lambda ref: (
                self.image_digest if "@" in ref else self.base_digest
            ),
        )
        self.lookup = self.registry.start()
        self.addCleanup(self.registry.stop)
        self.previous = self.plan([], base="")
        self.previous["revision"] = self.base
        self.plan_path = self.directory / "weaver-plan/plan.json"
        self.plan_path.parent.mkdir()
        self.plan_path.write_text(json.dumps(self.previous))
        for name in self.names:
            path = self.directory / f"weaver-image-{name}/{name}.json"
            path.parent.mkdir()
            path.write_text(
                json.dumps(
                    {
                        "revision": self.base,
                        "name": name,
                        "digest": self.image_digest,
                    }
                )
            )

    def plan(self, changed, base=None):
        with contextlib.chdir(ROOT):
            return self.module.publication_plan(
                self.candidates,
                s.select(MANIFEST, changed, weaver=True),
                self.head,
                self.directory,
                self.base if base is None else base,
            )

    def test_selects_only_consumers_and_falls_back_for_unknown_paths(self):
        for path, expected in {
            "apps/frontend/src/App.tsx": {"frontend"},
            "apps/monitor/src/main.rs": {"monitor", "control-plane-backend"},
            "apps/control-plane/Cargo.toml": {"monitor", "control-plane-backend"},
            "apps/control-plane/src/main.rs": {"control-plane-backend"},
            "apps/fred-agents/fred_agents/main.py": {"fred-agents"},
            "apps/knowledge-flow-backend/config/settings.yaml": {KF},
            "apps/knowledge-flow-worker/uv.lock": {
                "knowledge-flow-worker",
                "knowledge-flow-worker-pymupdf",
            },
            "libs/fred-sdk/api.py": {
                "fred-agents",
                KF,
                "knowledge-flow-worker",
                "knowledge-flow-worker-pymupdf",
            },
            "deploy/charts/fred/values.yaml": set(),
            "docs/example.md": set(),
            "new-build-input.txt": self.names,
            ".github/docker-images.json": self.names,
        }.items():
            with self.subTest(path=path):
                plan = self.plan([path])
                self.assertEqual(set(plan["build"]), expected)
                self.assertEqual(set(plan["reused"]), self.names - expected)

    def test_copy_sources_and_bases_of_all_published_images_are_covered(self):
        for image in self.candidates:
            name = image["name"]
            self.assertTrue(self.previous["bases"][name], name)
            dockerfile = image["dockerfile"]
            paths = [dockerfile]
            for line in (ROOT / dockerfile).read_text().splitlines():
                if line.startswith("COPY ") and "--from=" not in line:
                    paths.extend(
                        arg.rstrip("*/")
                        for arg in line.split()[1:-1]
                        if not arg.startswith("--")
                    )
            for path in paths:
                self.assertTrue(
                    s.select(MANIFEST, [path], weaver=True)[name], (name, path)
                )
                if (ROOT / path).is_dir():
                    self.assertTrue(
                        s.select(MANIFEST, [path + "/child"], weaver=True)[name],
                        (name, path),
                    )

    def test_missing_corrupt_or_unrelated_plan_rebuilds_everything(self):
        for contents in (
            "{}",
            "bad json",
            json.dumps(self.previous | {"revision": self.head}),
        ):
            self.plan_path.write_text(contents)
            self.assertEqual(set(self.plan([])["build"]), self.names)
        self.plan_path.unlink()
        self.assertEqual(set(self.plan([])["build"]), self.names)

    def test_workflow_matrix_and_reuse_plan_are_complementary(self):
        plan = self.directory / "plan.json"
        output = self.directory / "outputs"
        cli = [str(SCRIPT), "--publish", "true", "--head", self.head]
        weaver = ["--weaver-plan", str(plan), "--previous", str(self.directory)]
        for options, paths, expected in [
            ([], [], self.names),  # Swift and release tags
            (weaver + ["--base", ""], [], self.names),
            (
                weaver + ["--base", self.base],
                ["apps/frontend/src/App.tsx"],
                {"frontend"},
            ),
            (weaver + ["--base", self.base], ["deploy/charts/fred/values.yaml"], set()),
        ]:
            output.write_text("")
            with (
                self.subTest(options=options, paths=paths),
                contextlib.chdir(ROOT),
                patch.object(sys, "argv", cli + options),
                patch.dict("os.environ", {"GITHUB_OUTPUT": str(output)}, clear=True),
                patch.object(s, "changed_paths", return_value=paths),
                patch.object(subprocess, "run"),
                patch("builtins.print"),
            ):
                self.assertEqual(s.main(), 0)
                matrix = json.loads(output.read_text().splitlines()[0].split("=", 1)[1])
                self.assertEqual({row["name"] for row in matrix}, expected)
                if options:
                    value = json.loads(plan.read_text())
                    self.assertEqual(set(value["build"]), expected)
                    self.assertEqual(set(value["reused"]), self.names - expected)
                else:
                    self.assertFalse(plan.exists())

    def test_unrelated_history_never_reuses_previous_results(self):
        plan = self.directory / "plan.json"
        with (
            contextlib.chdir(ROOT),
            patch.object(
                sys,
                "argv",
                [
                    str(SCRIPT),
                    "--publish",
                    "true",
                    "--head",
                    self.head,
                    "--base",
                    self.base,
                    "--weaver-plan",
                    str(plan),
                    "--previous",
                    str(self.directory),
                ],
            ),
            patch.dict("os.environ", {}, clear=True),
            patch.object(
                subprocess, "run", side_effect=subprocess.CalledProcessError(1, "git")
            ),
            patch("builtins.print"),
        ):
            self.assertEqual(s.main(), 0)
        self.assertEqual(set(json.loads(plan.read_text())["build"]), self.names)

    def test_changed_or_unavailable_bases_and_missing_published_image(self):
        def lookup(ref):
            if "node:" in ref:
                return "sha256:" + "3" * 64
            if "rust:" in ref or "/fred-agents@" in ref:
                return None
            return self.image_digest if "@" in ref else self.base_digest

        self.lookup.side_effect = lookup
        self.assertEqual(
            set(self.plan([])["build"]),
            {"monitor", "control-plane-backend", "frontend", "fred-agents"},
        )

    def test_repeated_reuse_keeps_original_commit_without_old_artifacts(self):
        first = self.plan([])
        self.plan_path.write_text(json.dumps(first))
        for path in self.directory.glob("weaver-image-*/*.json"):
            path.unlink()
        next_plan = self.plan(["apps/frontend/src/app.ts"], base=self.head)
        self.assertEqual(next_plan["build"], ["frontend"])
        self.assertEqual(
            {row["revision"] for row in next_plan["reused"].values()}, {self.base}
        )

    def test_build_and_reuse_must_be_disjoint_and_complete(self):
        plan = self.plan([])
        for bad in (
            plan | {"build": ["frontend"]},
            plan | {"reused": {}},
            plan | {"revision": self.base},
        ):
            self.plan_path.write_text(json.dumps(bad))
            with self.assertRaises(ValueError):
                self.module.read_build(self.directory, self.head, self.names)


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
