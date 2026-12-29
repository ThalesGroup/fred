# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Keep the selected Weaver publication separate from each image's source commit."""

import json
import re
import subprocess
from pathlib import Path

DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
REVISION = re.compile(r"[0-9a-f]{40}")


def read_build(directory: Path, revision: str, expected: set[str]) -> tuple[dict, dict]:
    """Resolve the plan and matrix results from one successful Weaver run."""
    plan = json.loads((directory / "weaver-plan/plan.json").read_text())
    reused = plan["reused"]
    built = set(plan["build"])
    if (
        not REVISION.fullmatch(revision)
        or plan["revision"] != revision
        or len(built) != len(plan["build"])
        or built & reused.keys()
        or built | reused.keys() != expected
    ):
        raise ValueError("Invalid Weaver plan or incomplete publication")
    records = dict(reused)
    for name in built:
        path = directory / f"weaver-image-{name}" / f"{name}.json"
        if not path.is_file():
            raise ValueError(f"Missing build result for {name}")
        record = json.loads(path.read_text())
        if record["revision"] != revision:
            raise ValueError(f"Wrong build revision for {name}")
        records[name] = record
    for name, record in records.items():
        if (
            record["name"] != name
            or not DIGEST.fullmatch(record["digest"])
            or not REVISION.fullmatch(record["revision"])
        ):
            raise ValueError(f"Invalid Weaver image record for {name}")
    return records, plan["bases"]


def registry_digest(reference: str) -> str | None:
    try:
        result = subprocess.run(
            ["docker", "buildx", "imagetools", "inspect", reference],
            capture_output=True,
            text=True,
            timeout=30,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    match = re.search(r"^Digest:\s+(sha256:[0-9a-f]{64})$", result.stdout, re.M)
    return match[1] if match else None


def base_images(dockerfile: Path, resolved: dict) -> dict | None:
    """Track external FROM tags, including the Node version passed by the workflow."""
    aliases = set()
    bases = {}
    # A multiline RUN can contain Python imports starting with "from".
    for line in dockerfile.read_text().replace("\\\n", " ").splitlines():
        if not re.match(r"^\s*FROM\s", line, re.I):
            continue
        match = re.fullmatch(r"\s*FROM\s+(\S+)(?:\s+AS\s+(\S+))?\s*", line, re.I)
        if not match:
            return None
        ref, alias = match.groups()
        if ref.lower() not in aliases and ref != "scratch":
            if "$" in ref:
                ref = ref.replace("${NODE_VERSION}", Path(".nvmrc").read_text().strip())
            if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._:/@-]*", ref):
                return None
            if ref not in resolved:
                resolved[ref] = registry_digest(ref)
            if not resolved[ref]:
                return None
            bases[ref] = resolved[ref]
        if alias:
            aliases.add(alias.lower())
    return bases or None


def publication_plan(
    candidates: list[dict],
    selected: dict[str, list[str]],
    revision: str,
    previous: Path,
    base: str,
) -> dict:
    """Only reuse intact, available images whose sources and bases are unchanged."""
    resolved = {}
    bases = {
        image["name"]: base_images(Path(image["dockerfile"]), resolved)
        for image in candidates
    }
    plan = {"revision": revision, "build": [], "reused": {}, "bases": bases}
    records, old_bases = {}, {}
    if base and any(not selected[name] for name in bases):
        try:
            records, old_bases = read_build(previous, base, set(bases))
            if not isinstance(old_bases, dict):
                raise ValueError("Missing base image evidence")
        except (OSError, KeyError, TypeError, ValueError, AttributeError):
            records, old_bases = {}, {}
            print(
                "Previous Weaver evidence unavailable or invalid. Rebuilding all images."
            )
    for name, current in bases.items():
        if not selected[name]:
            if name not in records:
                selected[name].append("no verified previous build")
            elif not current or current != old_bases.get(name):
                selected[name].append("base image changed or unavailable")
            else:
                digest = records[name]["digest"]
                if (
                    registry_digest(f"ghcr.io/thalesgroup/fred-agent/{name}@{digest}")
                    != digest
                ):
                    selected[name].append("published digest unavailable")
        if selected[name]:
            plan["build"].append(name)
        else:
            plan["reused"][name] = records[name]
    return plan
