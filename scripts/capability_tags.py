#!/usr/bin/env python3
"""Plan immutable tags for the capability distributions in PYPI_PACKAGES."""

import argparse
import re
import tomllib
from pathlib import Path

from libs_version import ROOT, baseline, git, project, tagged_text


def plan(root: Path, base: str, packages: list[Path]) -> list[str]:
    if base != "initial":
        baseline(root, base)
    head = git(root, "rev-parse", "HEAD")
    existing = set(git(root, "tag", "--list", "fred-capability-*/v*").splitlines())
    missing = []
    for package in packages:
        manifest = package / "pyproject.toml"
        data = project(root / manifest)
        name, version = data["name"], data["version"]
        tag = f"{name}/v{version}"
        if package != Path("libs/capabilities") / str(name) or not re.fullmatch(
            r"fred-capability-[a-z0-9-]+/v5\.[0-9]+\.[0-9]+", tag
        ):
            raise ValueError(f"Invalid capability tag for {manifest}: {tag}")
        if tag not in existing:
            missing.append(tag)
            continue
        if git(root, "cat-file", "-t", f"refs/tags/{tag}") != "tag":
            raise ValueError(f"{tag} must be an annotated tag")
        commit = git(root, "rev-parse", f"refs/tags/{tag}^{{commit}}")
        if commit == head:
            continue
        # An unchanged distribution keeps the tag of its original release.
        if base == "initial" or git(root, "merge-base", commit, base) != commit:
            raise ValueError(f"{tag} already points to another commit: {commit}")
        for ref in (commit, base):
            previous = tagged_text(root, ref, manifest)
            metadata = tomllib.loads(previous)["project"] if previous else {}
            if (metadata.get("name"), metadata.get("version")) != (name, version):
                raise ValueError(f"{tag} conflicts with {manifest} at {ref}")
    return missing


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("packages", nargs="+", type=Path)
    args = parser.parse_args()
    try:
        print(*plan(ROOT, args.base, args.packages))
    except (OSError, KeyError, ValueError) as error:
        parser.error(str(error))
