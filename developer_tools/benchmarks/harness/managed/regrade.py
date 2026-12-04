"""Replay current local checks on a saved run, preserving original evidence."""

import argparse
import json
import os
from pathlib import Path

from . import batch, public_office, public_retrieval
from .__main__ import report, save, verdict
from .download import digest

GRADERS = {m.__name__: m for m in (batch, public_office, public_retrieval)}


def replay(source: Path, destination: Path):
    manifest = json.loads((source / "manifest.json").read_text())
    cases = {c["id"]: c for c in manifest["cases"]}
    for case in cases.values():
        if (
            case["source"] == batch.__name__
            and case["provenance"].get("version") != batch.VERSION
        ):
            raise ValueError("Unsupported batch fixture version")
        for field in ("golden", "rubric"):
            if (
                field in case["metadata"]
                and digest(Path(case["metadata"][field]))
                != case["provenance"][field + "_sha256"]
            ):
                raise ValueError("Changed reference file for " + case["id"])
        if (
            case["source"] == batch.__name__
            and digest(Path(case["inputs"][0])) != case["provenance"]["input_sha256"]
        ):
            raise ValueError("Changed batch input")
    rows = [
        json.loads(line) for line in (source / "results.jsonl").read_text().splitlines()
    ]
    destination.mkdir(parents=True, exist_ok=False)
    manifest.update(
        replayed_from=str(source.resolve()),
        replay_hashes={p.name: digest(p) for p in Path(__file__).parent.glob("*.py")},
    )
    save(destination / "manifest.json", manifest)
    with (destination / "results.jsonl").open("x") as ledger:
        for row in rows:
            name = row["path"]
            if Path(name).name != name or name in ("", ".", ".."):
                raise ValueError("Invalid attempt path")
            folder = source / name
            if folder.exists():
                (destination / name).symlink_to(
                    folder.resolve(), target_is_directory=True
                )
            if row["verdict"] in ("pass", "fail", "review"):
                case = cases[row["case"]]
                module = GRADERS[case["source"]]
                outputs = folder / "outputs"
                if not outputs.is_dir() or any(
                    not (outputs / f).is_file() for f in row["artifacts"]
                ):
                    raise ValueError("Missing saved outputs for " + name)
                row["original_verdict"] = row["verdict"]
                row["checks"] = module.grade(
                    case, (folder / "answer.md").read_text(), outputs
                )
                if hasattr(module, "metrics"):
                    row["metrics"] = module.metrics(case, outputs)
                row["verdict"] = verdict(row["status"], row["checks"])
            print(json.dumps(row), file=ledger)
    result = report(destination)
    save(destination / "report.json", result)
    return result["by_agent"]


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    print(json.dumps(replay(args.source, args.destination)))
