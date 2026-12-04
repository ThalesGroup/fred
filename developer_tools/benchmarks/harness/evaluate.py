"""Local Fred evaluation. Only run trusted suites, since graders execute Python."""

import argparse
import asyncio
import contextlib
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from collections import Counter
from datetime import datetime, timezone
from statistics import median

import yaml

ROOT = Path(__file__).resolve().parent


def stamp():
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")


def digest(paths):
    hashes = {
        str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(paths)
    }
    return hashlib.sha256(json.dumps(hashes).encode()).hexdigest()


def append(path, row):
    with path.open("a", encoding="utf8") as f:
        print(json.dumps(row, ensure_ascii=False), file=f)


def rows(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def case_dir(key):
    if not isinstance(key, str) or not key.isascii() or not key.isdigit():
        raise ValueError(f"Invalid case id {key!r}")
    return ROOT / "cases" / key


def load_case(key):
    folder = case_dir(key)
    spec = yaml.safe_load((folder / "case.yaml").read_text())
    if spec["id"] != key or not spec["prompt"] or not (folder / "grade.py").is_file():
        raise ValueError(f"Invalid case {key}")
    for name in spec["inputs"] + spec["outputs"]:
        if Path(name).name != name or name in ("", ".", "..", "grade.py", "case.yaml"):
            raise ValueError(f"Invalid file {name!r}")
    spec["fingerprint"] = digest(
        [folder / "case.yaml", *(folder / n for n in spec["inputs"])]
    )
    return spec


def score(root, attempt):
    key = attempt["case"]
    folder = case_dir(key)
    evidence = root / attempt["id"]
    row = dict(
        id=attempt["id"],
        graded_at=stamp(),
        grader=digest(
            [
                folder / "grade.py",
                ROOT / "office_checks.py",
                ROOT / "evidence_checks.py",
            ]
        ),
        verdict=attempt["status"],
        checks={},
    )
    if attempt["status"] != "completed":
        return row
    try:
        grade = runpy.run_path(str(folder / "grade.py"))["grade"]
        checks = grade((evidence / "answer.md").read_text(), evidence / "outputs")
        if (
            not isinstance(checks, dict)
            or not checks
            or not all(isinstance(v, bool) for v in checks.values())
        ):
            raise ValueError("Expected named boolean checks")
        row.update(checks=checks, verdict="pass" if all(checks.values()) else "fail")
    except Exception as exc:
        row.update(verdict="grader_error", error=f"{type(exc).__name__}: {exc}")
    return row


def regrade(root):
    manifest = json.loads((root / "manifest.json").read_text())
    # Validate the entire suite before appending any scores. Some graders also
    # consult their original fixture, e.g. the workbook preservation check.
    for spec in manifest["definitions"]:
        key = spec["id"]
        if load_case(key)["fingerprint"] != spec["fingerprint"]:
            raise ValueError(
                f"Case {key} changed. Restore its recorded definition and inputs before regrading."
            )
    for attempt in rows(root / "attempts.jsonl"):
        append(root / "scores.jsonl", score(root, attempt))


def report(root):
    manifest = json.loads((root / "manifest.json").read_text())
    latest = (
        {s["id"]: s for s in rows(root / "scores.jsonl")}
        if (root / "scores.jsonl").exists()
        else {}
    )
    attempts = (
        {a["id"]: a for a in rows(root / "attempts.jsonl")}
        if (root / "attempts.jsonl").exists()
        else {}
    )
    counts = {}
    matrix = {}
    for case in manifest["cases"]:
        matrix[case] = {}
        for h in manifest["harnesses"]:
            key = f"{case}-{h}"
            verdict = latest.get(key, {}).get(
                "verdict", "ungraded" if key in attempts else "missing"
            )
            counts.setdefault(h, Counter())[verdict] += 1
            matrix[case][h] = verdict
    paired = [
        case
        for case, results in matrix.items()
        if all(v == "pass" for v in results.values())
    ]
    efficiency = {}
    for h in manifest["harnesses"]:
        metrics = [attempts[f"{case}-{h}"]["metrics"] for case in paired]
        tokens = [(m.get("token_usage") or {}).get("total_tokens") for m in metrics]
        efficiency[h] = {
            "median_duration_ms": median(m["duration_ms"] for m in metrics)
            if metrics and all("duration_ms" in m for m in metrics)
            else None,
            "tool_calls": sum(m["tool_calls"] for m in metrics)
            if metrics and all("tool_calls" in m for m in metrics)
            else None,
            "reported_tokens": sum(tokens) if tokens and None not in tokens else None,
        }
    return dict(
        run=str(root),
        model=manifest["model"],
        grading="automatic",
        counts=counts,
        cases=matrix,
        common_passes=paired,
        efficiency_on_common_passes=efficiency,
    )


async def execute(root, config, specs, run):
    root.mkdir(parents=True, exist_ok=False, mode=0o700)

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()

    manifest = dict(
        config,
        schema_version=1,
        started_at=stamp(),
        revision=git("rev-parse", "HEAD"),
        dirty=bool(git("status", "--porcelain")),
        definitions=specs,
        runner=digest(
            [ROOT / name for name in ("evaluate.py", "runtime.py", "runtime_tools.py")]
        ),
    )
    (root / "manifest.json").write_text(json.dumps(manifest, indent=2))
    for spec in specs:
        case = spec["id"]
        for h in config["harnesses"]:
            key = f"{case}-{h}"
            folder = root / key
            inputs = folder / "inputs"
            outputs = folder / "outputs"
            inputs.mkdir(parents=True)
            outputs.mkdir()
            for name in spec["inputs"]:
                shutil.copyfile(case_dir(case) / name, inputs / name)
            print(f"Running {key}", file=sys.stderr, flush=True)
            try:
                async with asyncio.timeout(config["timeout_seconds"]):
                    result = await run(
                        h,
                        config["model"],
                        spec["prompt"],
                        inputs,
                        outputs,
                        folder / "events.jsonl",
                    )
            except Exception as exc:
                result = dict(
                    status="error", error=type(exc).__name__, metrics={}, answer=""
                )
            (folder / "answer.md").write_text(result.pop("answer"))
            attempt = dict(id=key, case=case, harness=h, **result)
            append(root / "attempts.jsonl", attempt)
            verdict = score(root, attempt)
            append(root / "scores.jsonl", verdict)
            print(key, verdict["verdict"], file=sys.stderr, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("report", "regrade"):
        commands.add_parser(name).add_argument("directory", type=Path)
    for name in ("plan", "run"):
        cmd = commands.add_parser(name)
        cmd.add_argument("--experiment", type=Path, default=ROOT / "baseline.yaml")
        cmd.add_argument("--case", action="append", dest="cases")
        cmd.add_argument(
            "--harness", action="append", choices=["react", "deep"], dest="harnesses"
        )
    cmd.add_argument("--directory", type=Path, default=ROOT / "runs" / stamp())
    cmd.add_argument("--env-file", type=Path)
    cmd.add_argument("--key-variable", default="MISTRAL_API_KEY")
    args = parser.parse_args()
    if args.action in ("plan", "run"):
        config = yaml.safe_load(args.experiment.read_text())
        for field in ("cases", "harnesses"):
            config[field] = getattr(args, field) or config[field]
            values = config[field]
            if not values or len(set(values)) != len(values):
                parser.error(f"Expected unique {field}")
        if set(config["harnesses"]) - {"react", "deep"}:
            parser.error("Unknown harness")
        specs = [load_case(k) for k in config["cases"]]
        if args.action == "plan":
            print(json.dumps(dict(config, definitions=specs), indent=2))
            return 0
        if args.env_file:
            from dotenv import dotenv_values

            os.environ["MISTRAL_API_KEY"] = (
                dotenv_values(args.env_file, interpolate=False).get(args.key_variable)
                or ""
            )
        if not os.environ.get("MISTRAL_API_KEY"):
            parser.error("Supply MISTRAL_API_KEY or --env-file and --key-variable")
        if not shutil.which("pdftotext") and any(
            n.endswith(".pdf") for s in specs for n in s["inputs"]
        ):
            parser.error("Install pdftotext for PDF cases")
        sys.path.insert(0, str(ROOT.parent))
        with contextlib.redirect_stdout(sys.stderr):
            from harness.runtime import run

            asyncio.run(execute(args.directory.resolve(), config, specs, run))
    elif args.action == "regrade":
        try:
            regrade(args.directory)
        except ValueError as exc:
            parser.error(str(exc))
    summary = report(args.directory)
    print(json.dumps(summary, indent=2))
    return int(
        any(
            set(c) - {"pass", "fail", "unsupported"} for c in summary["counts"].values()
        )
    )


if __name__ == "__main__":
    raise SystemExit(main())
