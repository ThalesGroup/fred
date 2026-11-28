"""Pick Docker images for pull requests and swift branch pushes.

Explicit PR rules select images; empty rules skip paths with no image consumer.
Other known inputs select their consumers, and unknown paths build every image.
Swift pushes use each image's `swift_inputs`; release tags and manual runs
build everything.
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import subprocess
import sys
from pathlib import Path


def matches(path: str, pattern: str) -> bool:
    # "dir/**" covers a whole tree; any other pattern stays at its own depth,
    # so "*.md" means root files only, never apps/x/README.md.
    if pattern.endswith("/**"):
        return path.startswith(pattern[:-2])
    return path.count("/") == pattern.count("/") and fnmatch.fnmatchcase(path, pattern)


def is_test_path(path: str) -> bool:
    parts = path.split("/")
    name = parts[-1]
    return (
        any(part in {"tests", "__tests__"} for part in parts)
        or path == "scripts/check_pdf_dependencies.py"
        or ".test." in name
        or ".spec." in name
        or (name.startswith("test_") and name.endswith(".py"))
        or name.endswith(("_test.py", "_test.go"))
    )


def validate(manifest: dict) -> None:
    names = {image["name"] for image in manifest["images"]}
    for rule in manifest["pr_selection"]["rules"]:
        unknown = set(rule["images"]) - names
        if unknown:
            raise ValueError(f"pr_selection rule {rule['paths']} names unknown images {sorted(unknown)}")


def select(manifest: dict, changed: list[str]) -> dict[str, list[str]]:
    """Map every image name to the changed paths that select it; empty means skipped."""
    selected: dict[str, list[str]] = {image["name"]: [] for image in manifest["images"]}
    inputs = {image["name"]: image.get("pr_inputs", image.get("swift_inputs")) for image in manifest["images"]}
    rules = manifest["pr_selection"]["rules"]
    for path in changed:
        if is_test_path(path):
            continue
        rule = next((r for r in rules if any(matches(path, p) for p in r["paths"])), None)
        consumers = [name for name, own in inputs.items() if own and any(matches(path, p) for p in own)]
        if rule is not None and rule["images"]:
            targets = rule["images"]
        elif consumers:
            targets = consumers
        elif rule is not None:
            targets = []
        else:
            targets = inputs
        for name in targets:
            selected[name].append(path)
    return selected


def select_swift(manifest: dict, changed: list[str]) -> dict[str, list[str]]:
    """Select published images from their build inputs, conservatively on unknown paths."""
    selected = {image["name"]: [] for image in manifest["images"]}
    known = [pattern for image in manifest["images"] for pattern in image.get("swift_inputs", image.get("pr_inputs", []))]
    ignored = [
        pattern
        for rule in manifest["pr_selection"]["rules"]
        if not rule["images"]
        for pattern in rule["paths"]
    ]
    for path in changed:
        if is_test_path(path):
            continue
        consumers = [
            image["name"]
            for image in manifest["images"]
            if image["publish"] and any(matches(path, pattern) for pattern in image.get("swift_inputs", []))
        ]
        if not consumers and any(matches(path, pattern) for pattern in ignored):
            continue
        unknown = not any(matches(path, pattern) for pattern in known)
        for image in manifest["images"]:
            if not image["publish"]:
                continue
            if unknown or any(matches(path, pattern) for pattern in image.get("swift_inputs", [])):
                selected[image["name"]].append(path)
    return selected


def changed_paths(base: str, head: str, repo: str = ".") -> list[str]:
    # Three dots: the PR's own changes against its merge base, so the final head
    # is always checked against the target branch. --no-renames reports a rename
    # as a deletion plus an addition, so both sides are classified. -z keeps
    # non-ASCII paths verbatim instead of C-quoted.
    out = subprocess.run(
        ["git", "-C", repo, "diff", "--name-only", "-z", "--no-renames", f"{base}...{head}"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return [path for path in out.split("\0") if path]


def report(selected: dict[str, list[str]], full_reason: str | None) -> str:
    lines = ["## Docker image selection", ""]
    if full_reason:
        lines += [f"Building every image: {full_reason}.", ""]
    for name, paths in selected.items():
        if full_reason:
            lines.append(f"- **{name}**: selected")
        elif paths:
            shown = ", ".join(f"`{p}`" for p in paths[:5]) + (f" and {len(paths) - 5} more" if len(paths) > 5 else "")
            lines.append(f"- **{name}**: selected by {shown}")
        else:
            lines.append(f"- **{name}**: skipped, no changed path is one of its inputs")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", default=".github/docker-images.json")
    parser.add_argument("--publish", choices=["true", "false"], required=True)
    parser.add_argument("--base", default="")
    parser.add_argument("--head", default="")
    args = parser.parse_args()

    manifest = json.loads(Path(args.manifest).read_text())
    validate(manifest)
    publish = args.publish == "true"
    candidates = [image for image in manifest["images"] if not publish or image["publish"]]

    full_reason = None
    if publish and args.base and args.head:
        if args.base == "0" * 40:
            full_reason = "first swift push"
        else:
            try:
                selected = select_swift(manifest, changed_paths(args.base, args.head))
            except subprocess.CalledProcessError as error:
                full_reason = f"could not diff {args.base}...{args.head} ({error.stderr.strip()})"
    elif publish:
        full_reason = "no verified previous swift publication" if args.head else "tag or manual publish"
    elif not (args.base and args.head):
        full_reason = "not a pull request (manual or base-branch run)"
    else:
        try:
            selected = select(manifest, changed_paths(args.base, args.head))
        except subprocess.CalledProcessError as error:
            full_reason = f"could not diff {args.base}...{args.head} ({error.stderr.strip()})"
    if full_reason:
        selected = {image["name"]: ["*"] for image in candidates}

    # The agent image job builds its base first, including base-only changes.
    if selected.get("agent-pod-base") and not selected.get("fred-agents"):
        selected["fred-agents"] = selected["agent-pod-base"]

    matrix = [
        {
            **{key: image[key] for key in ("name", "context", "dockerfile", "build_args")},
            "scan": image.get("scan", True),
            "base_changed": bool(selected.get("agent-pod-base")) if image["name"] == "fred-agents" else False,
        }
        for image in candidates
        if selected.get(image["name"])
    ]
    scan_matrix = [{"name": image["name"]} for image in matrix if image["scan"]]
    frontend_scan = any(image["name"] == "frontend" for image in scan_matrix)
    summary = report({image["name"]: selected[image["name"]] for image in candidates}, full_reason)
    print(summary)
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as handle:
            handle.write(summary)
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a") as handle:
            build_matrix = [image for image in matrix if image["name"] != "agent-pod-base"]
            handle.write(f"include={json.dumps(build_matrix, separators=(',', ':'))}\n")
            handle.write(f"scan_include={json.dumps(scan_matrix, separators=(',', ':'))}\n")
            handle.write(f"frontend_scan={str(frontend_scan).lower()}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
