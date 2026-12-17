"""Run from the evals directory with python -m runner --help."""

import argparse
import json
import os
from contextlib import closing, nullcontext
from pathlib import Path

import httpx

from .access import (
    CONTROL,
    KNOWLEDGE,
    TEMPLATES,
    Login,
    pod_url,
    verify_corpus,
)
from .catalog import BENCHMARKS, prepare
from .compare import compare
from .download import digest
from .execution import DATA, cases, emit, report, run, save
from .models import MODELS
from .session import FredSession
from .tracing import exporter, settings_for_run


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
    sub.add_parser("compare").add_argument("directories", type=Path, nargs="+")
    sub.add_parser("report").add_argument("directory", type=Path)
    sub.add_parser(
        "export-langfuse",
        help="Publish saved prompts, documents, tool exchanges, answers and grades to Langfuse",
    ).add_argument("directory", type=Path)
    for name in ("index", "run"):
        cmd = sub.add_parser(name)
        if name == "index":
            group = cmd.add_mutually_exclusive_group()
            group.add_argument(
                "--benchmark",
                choices=[
                    name
                    for name, entry in BENCHMARKS.items()
                    if entry.requirements.library
                ],
            )
            group.add_argument(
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
    cmd.add_argument("--model", choices=MODELS, default="small")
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
                    library=b.requirements.library,
                    pack=b.requirements.fixed_pack,
                    default=b.requirements.default_case is None,
                    default_case=b.requirements.default_case,
                )
                for b in BENCHMARKS.values()
            ]
        )
        return 0
    if args.op == "compare":
        emit(compare(args.directories))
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
            if args.case or args.benchmark:
                available = cases(
                    [args.case] if args.case else None, benchmark=args.benchmark
                )
                key = args.case or next(iter(available))
                if key not in available or not available[key][1].requirements.library:
                    p.error("Select a case that uses a team library")
                case = available[key][0]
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
