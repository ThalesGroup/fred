"""Run from the harness directory with python -m managed --help."""

import argparse
import json
import os
import subprocess
import traceback
from collections import Counter
from contextlib import closing, nullcontext
from pathlib import Path
from time import monotonic

import httpx

from .catalog import BENCHMARKS, benchmark_for, prepare
from .access import (
    CONTROL,
    KNOWLEDGE,
    pod_url,
    Login,
    TEMPLATES,
    instance,
    verify_corpus,
)
from .download import digest
from .session import FredSession
from .template import selection
from .tracing import exporter, settings_for_run

PROFILES = {"small": "chat.mistral.small", "sol": "chat.openai.gpt-6.2-sol"}
DATA = Path("runs/data")


def runner_hashes():
    root = Path(__file__).parent
    return {
        path.relative_to(root).as_posix(): digest(path)
        for path in root.rglob("*")
        if path.suffix in {".py", ".yaml"} and not path.name.startswith("test_")
    }


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def emit(value):
    print(json.dumps(value), flush=True)


def cases(keys=None, corpus_size=None, benchmark=None):
    return prepare(DATA.resolve(), keys, corpus_size, benchmark=benchmark)


def pack_for(case, mode):
    return benchmark_for(case).pack(case, mode)


def enroll(client, team, agent, pack):
    url = f"{CONTROL}/teams/{team}/agent-instances"
    body = instance(agent, pack)
    existing = client.get(url).raise_for_status().json()
    row = next((x for x in existing if x["display_name"] == body["display_name"]), None)
    if row is None:
        row = client.post(url, json=body).raise_for_status().json()
    config = (
        row.get("capability_config", {}).get("document_access", {}).get("config", {})
    )
    if (
        row["template_id"] != body["template_id"]
        or row["status"] != "enabled"
        or row.get("suspension_reason")
        or row.get("tuning_field_values")
        or set(row["selected_capability_ids"]) != set(body["capability_ids"])
        or not config.get("attachments")
        or not config.get("team_documents")
        or config.get("bind_libraries")
    ):
        raise ValueError("Unexpected or disabled instance")
    return row


def verdict(status, checks):
    if status != "completed":
        return status
    if False in checks.values():
        return "fail"
    if not checks or None in checks.values():
        return "review"
    return "pass"


def grade_row(bench, case, answer, outputs, row):
    checks, metrics = bench.implementation.evaluate(case, answer, outputs)
    row["checks"] = checks
    if "decisions_correct" in metrics:
        from .cost import cost

        model = {"gpt-6.2-sol": "Sol", "mistral-small-latest": "Small"}.get(
            (row.get("selected_model") or {}).get("name")
        )
        usd = cost(model, row.get("usage"))
        correct = metrics["decisions_correct"]
        metrics["estimated_parent_usd_per_correct"] = (
            usd / correct if usd is not None and correct else None
        )
    if metrics:
        row["metrics"] = metrics


def report(directory):
    manifest = json.loads((directory / "manifest.json").read_text())
    rows = [
        json.loads(line)
        for line in (directory / "results.jsonl").read_text().splitlines()
    ]
    return dict(
        profile=manifest["profile"],
        expected=len(manifest["matrix"]),
        recorded=len(rows),
        by_agent={
            a: dict(Counter(r["verdict"] for r in rows if r["agent"] == a))
            for a in TEMPLATES
        },
        attempts=rows,
    )


def run(args, client, session, selected, send=None):
    directory = args.directory
    matrix = [
        dict(case=k, agent=a, pack=pack_for(case, args.packs), repeat=i + 1)
        for i in range(args.repeat)
        for k, (case, _) in selected.items()
        for a in (args.agent or list(TEMPLATES))
    ]
    profile = PROFILES[args.model]
    expected = {"small": "mistral-small-latest", "sol": "gpt-6.2-sol"}[args.model]
    library = json.loads(args.library.read_text()) if args.library.exists() else None
    live_documents = verify_corpus(client, args.team, library)
    libraries = []
    if any(m.library for _, m in selected.values()):
        if not library:
            raise ValueError("Index the retrieval corpus first")
        if library["team"] != args.team or any(
            c["files"] != library["files"] for c, m in selected.values() if m.library
        ):
            raise ValueError(
                "Library team or input hashes differ. Index the selected corpus again."
            )
        libraries = library["ids"]
    templates = (
        {}
        if not any(x["pack"] in ("all", "word_template") for x in matrix)
        else selection(client)
    )
    if templates.get("candidate"):
        raise ValueError("Wait for the platform Word template preparation to settle")
    instances = {(x["agent"], x["pack"]): None for x in matrix}
    for key in instances:
        instances[key] = enroll(client, args.team, *key)
        _, choice = session.resolve_model(
            args.team, instances[key]["agent_instance_id"], profile
        )
        if choice.get("name") != expected:
            raise ValueError("UI profile points to a different model")

    for pack in {p for _, p in instances}:
        configs = [
            row["capability_config"] for (_, p), row in instances.items() if p == pack
        ]
        if any(c != configs[0] for c in configs):
            raise ValueError("Paired agents have different capability settings")

    def git(*cmd):
        return subprocess.check_output(["git", *cmd], text=True).strip()

    directory.mkdir(parents=True, exist_ok=False)
    save(
        directory / "manifest.json",
        dict(
            revision=git("rev-parse", "HEAD"),
            dirty=bool(git("status", "--porcelain")),
            runner_hashes=runner_hashes(),
            team=args.team,
            profile=profile,
            libraries=libraries,
            live_documents=live_documents,
            platform_word_templates=templates.get("active"),
            instances=list(instances.values()),
            matrix=matrix,
            cases=[c for c, _ in selected.values()],
        ),
    )
    export_failed = False
    with (directory / "results.jsonl").open("x") as ledger:
        for n, item in enumerate(matrix):
            case, module = selected[item["case"]]
            team_docs = module.library
            folder = directory / f"{n:03}-{item['case']}-{item['agent']}"
            row = dict(item, path=folder.name, checks={})
            if case["metadata"].get("suffix") == ".docx" and not templates.get(
                "active"
            ):
                config = instances[item["agent"], item["pack"]]["capability_config"][
                    "word_template"
                ]["config"]
                if not config.get("template_library"):
                    row["configuration_limit"] = "No Word template configured"
            start = monotonic()
            try:
                result = session.run(
                    args.team,
                    instances[item["agent"], item["pack"]]["agent_instance_id"],
                    case["prompt"],
                    [] if team_docs else list(map(Path, case["inputs"])),
                    folder,
                    library_ids=libraries if team_docs else [],
                    chat_profile_id=profile,
                    trace_eval=send is not None,
                )
                answer = result.pop("answer")
                row.update(result)
                observed = result.get("model_name") or ""
                if result["status"] == "completed" and not (
                    observed == expected or observed.startswith(expected + "-")
                ):
                    raise ValueError("Unexpected or unverified model: " + observed)
                outputs = folder / "outputs"
                grade_row(module, case, answer, outputs, row)
                row["verdict"] = verdict(result["status"], row["checks"])
            except Exception as exc:
                row.update(verdict="error", error=type(exc).__name__)
                folder.mkdir(exist_ok=True)
                (folder / "error.txt").write_text(traceback.format_exc())
                if isinstance(exc, httpx.HTTPStatusError):
                    row.update(
                        http_status=exc.response.status_code,
                        endpoint=exc.request.url.path,
                    )
                elif isinstance(exc, (ValueError, RuntimeError, TimeoutError)):
                    row["detail"] = str(exc)[:400]
            row["elapsed_s"] = round(monotonic() - start, 3)
            print(json.dumps(row), file=ledger, flush=True)
            emit(row)
            if send and not send(row):
                export_failed = True
    summary = report(directory)
    save(directory / "report.json", summary)
    return int(
        export_failed
        or any(
            r["verdict"]
            in ("error", "execution_error", "collection_error", "execution_interrupted")
            for r in summary["attempts"]
        )
    )


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="op", required=True)
    sub.add_parser(
        "list", help="List benchmark names and team setup without downloading inputs"
    )

    def filters(cmd):
        group = cmd.add_mutually_exclusive_group()
        group.add_argument("--case", action="append")
        group.add_argument("--benchmark", choices=BENCHMARKS)

    filters(sub.add_parser("plan"))
    sub.add_parser("report").add_argument("directory", type=Path)
    sub.add_parser(
        "export-langfuse",
        help="Publish saved prompts, documents, tool exchanges, answers and grades to Langfuse",
    ).add_argument("directory", type=Path)
    for name in ("index", "run"):
        cmd = sub.add_parser(name)
        if name == "index":
            cmd.add_argument(
                "--case",
                help="Index the team library for this case instead of the default retrieval corpus",
            )
        cmd.add_argument("--team", required=True)
        cmd.add_argument("--library", type=Path, default=Path("runs/library.json"))
    cmd.add_argument("directory", type=Path)
    cmd.add_argument(
        "--langfuse",
        action=argparse.BooleanOptionalAction,
        help="Defaults on with ~/.config/fred/langfuse-eval.env. Publish prompts, documents, tool exchanges, answers and grades to Langfuse",
    )
    filters(cmd)
    cmd.add_argument("--agent", choices=TEMPLATES, action="append")
    cmd.add_argument("--model", choices=PROFILES, default="small")
    cmd.add_argument("--packs", choices=["all", "focused"], default="all")
    cmd.add_argument("--repeat", type=int, default=1)
    args = p.parse_args()
    settings = settings_for_run(args.langfuse) if args.op == "run" else None
    if args.op == "export-langfuse":
        failed = False
        with (
            exporter(args.directory, settings_for_run(True)) as send,
            (args.directory / "results.jsonl").open() as rows,
        ):
            for line in rows:
                if not send(json.loads(line)):
                    failed = True
        return int(failed)
    if args.op == "list":
        emit(
            [
                dict(
                    name=b.name,
                    library=b.library,
                    pack=b.fixed_pack,
                    default=b.default_case is None,
                    default_case=b.default_case,
                )
                for b in BENCHMARKS.values()
            ]
        )
        return 0
    if args.op == "report":
        emit(report(args.directory))
        return 0
    if args.op == "plan":
        available = cases(args.case, benchmark=args.benchmark)
        if set(args.case or []) - available.keys():
            p.error("Unknown case")
        emit(
            [
                {k: v for k, v in available[key][0].items() if k != "metadata"}
                for key in args.case or available
            ]
        )
        return 0
    pod = pod_url(settings if settings is not None else os.environ)
    with (
        httpx.Client(auth=(auth := Login(pod)), timeout=180, trust_env=False) as client,
        closing(auth.session),
    ):
        session = FredSession(client, CONTROL, KNOWLEDGE, pod)
        if args.op == "index":
            if args.library.exists():
                p.error("Choose a new --library path")
            verify_corpus(client, args.team, None)
            if args.case:
                available = cases([args.case])
                if args.case not in available or not available[args.case][1].library:
                    p.error("Select a case that uses a team library")
                case = available[args.case][0]
            else:
                case = next(
                    iter(prepare(DATA.resolve(), default_library=True).values())
                )[0]
            files = list(map(Path, case["inputs"]))
            record = dict(
                team=args.team,
                files={f.name: digest(f) for f in files},
                ids=session.index(args.team, files),
            )
            save(args.library, record)
            emit(record)
            return 0
        if args.agent and len(set(args.agent)) != len(args.agent):
            p.error("Use --repeat for multiple attempts per agent")
        corpus_size = None
        if args.library.exists():
            corpus_size = len(json.loads(args.library.read_text())["files"])
        available = cases(args.case, corpus_size, args.benchmark)
        if args.repeat < 1 or set(args.case or []) - available.keys():
            p.error("Invalid repeat or case")
        if args.directory.exists():
            raise FileExistsError(args.directory)
        with (
            exporter(args.directory, settings)
            if settings is not None
            else nullcontext(None) as send
        ):
            return run(
                args,
                client,
                session,
                {k: available[k] for k in args.case or available},
                send,
            )


if __name__ == "__main__":
    raise SystemExit(main())
