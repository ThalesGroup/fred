"""Compare recorded outcomes on matching tasks, keeping repeats and missing cells visible."""

import argparse
import json
from collections import Counter
from pathlib import Path
from statistics import median


def summarize(rows):
    timings = [r["latency_s"] for r in rows if "latency_s" in r]
    usage = [r["usage"] for r in rows if r.get("usage")]
    return {
        "verdicts": dict(Counter(r["verdict"] for r in rows)),
        "median_stream_seconds": median(timings) if timings else None,
        "timed_attempts": len(timings),
        "observed_task_calls": sum(r.get("delegations", 0) for r in rows),
        "parent_usage_attempts": len(usage),
        "parent_tokens": {
            key: sum(u.get(key) or 0 for u in usage)
            for key in (
                "input_tokens",
                "cache_read_tokens",
                "cache_creation_tokens",
                "output_tokens",
            )
        },
    }


def identity(row):
    return tuple(row[k] for k in ("case", "agent", "pack", "repeat"))


def case_signature(case):
    return case["prompt"], case["files"], case["provenance"]


def compare(directories):
    definitions = {}
    table = {}
    runs = []
    for directory in directories:
        manifest = json.loads((directory / "manifest.json").read_text())
        rows = [
            json.loads(line)
            for line in (directory / "results.jsonl").read_text().splitlines()
        ]
        planned_ids = {identity(item) for item in manifest["matrix"]}
        recorded = {identity(row): row for row in rows}
        if (
            len(planned_ids) != len(manifest["matrix"])
            or len(recorded) != len(rows)
            or not recorded.keys() <= planned_ids
        ):
            raise ValueError(f"Duplicate or unexpected attempt in {directory}")
        for case in manifest["cases"]:
            key = case["id"]
            signature = case_signature(case)
            if definitions.setdefault(key, signature) != signature:
                raise ValueError(f"Different task or inputs for {key}")
        agents = {}
        for agent in sorted({x["agent"] for x in manifest["matrix"]}):
            planned = [x for x in manifest["matrix"] if x["agent"] == agent]
            actual = [x for x in rows if x["agent"] == agent]
            label = f"{directory}:{agent}"
            agents[agent] = dict(
                expected=len(planned), recorded=len(actual), **summarize(actual)
            )
            for item in planned:
                cell = table.setdefault(item["case"], {}).setdefault(label, [])
                row = recorded.get(identity(item))
                entry = dict(
                    pack=item["pack"], repeat=item["repeat"], verdict="missing"
                )
                if row:
                    entry.update(
                        {
                            k: row[k]
                            for k in (
                                "verdict",
                                "checks",
                                "metrics",
                                "delegations",
                                "peak_pending_delegations",
                                "latency_s",
                                "path",
                                "model_name",
                                "configuration_limit",
                                "failure_category",
                            )
                            if k in row
                        }
                    )
                cell.append(entry)
        runs.append(
            dict(
                directory=str(directory),
                profile=manifest["profile"],
                revision=manifest["revision"],
                agents=agents,
            )
        )
    return dict(runs=runs, cases=table)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", type=Path, nargs="+")
    print(json.dumps(compare(parser.parse_args().directories), indent=2))
