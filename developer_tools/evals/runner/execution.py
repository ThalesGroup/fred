"""Execute a planned matrix through managed chat and grade its saved artifacts."""

import json
import subprocess
import traceback
from collections import Counter
from pathlib import Path
from time import monotonic

import httpx

from .access import (
    CONTROL,
    TEMPLATES,
    instance,
    verify_corpus,
)
from .catalog import benchmark_for, prepare
from .contracts import Result
from .download import digest
from .knowledge import verify_extraction
from .models import MODEL_FILE, catalog_for, matches_model, run_snapshot
from .template import selection

DATA = Path("runs/data")


def runner_hashes():
    root = Path(__file__).resolve().parents[1]
    hashes = {
        path.relative_to(root).as_posix(): digest(path)
        for package in ("runner", "benchmarks")
        for path in (root / package).rglob("*")
        if path.suffix in {".py", ".yaml"} and not path.name.startswith("test_")
    }
    hashes[MODEL_FILE.name] = digest(MODEL_FILE)
    return hashes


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
    if status in {"model_loop", "approval_limit"}:
        return "fail"
    if status != "completed":
        return status
    if False in checks.values():
        return "fail"
    if not checks or None in checks.values():
        return "review"
    return "pass"


def grade_row(bench, case, answer, outputs, row):
    checks, metrics = bench.implementation.evaluate(case, Result(answer, outputs))
    row["checks"] = checks
    if "decisions_correct" in metrics:
        from .cost import cost

        name = (row.get("selected_model") or {}).get("name")
        usd = cost(name, row.get("usage"), rates=row.get("pricing"))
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
    catalog = catalog_for(args.model)
    extraction_digest = verify_extraction(session.knowledge, catalog)
    target = catalog["profiles"][0]
    profile = target["profile_id"]
    expected = target["model"]["name"]
    library = json.loads(args.library.read_text()) if args.library.exists() else None
    live_documents = verify_corpus(client, args.team, library)
    libraries = []
    if any(m.requirements.library for _, m in selected.values()):
        if not library:
            raise ValueError("Index the retrieval corpus first")
        if library["team"] != args.team or any(
            c["files"] != library["files"]
            for c, m in selected.values()
            if m.requirements.library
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

    snapshot = run_snapshot(args.model, catalog)
    directory.mkdir(parents=True, exist_ok=False)
    save(
        directory / "manifest.json",
        dict(
            revision=git("rev-parse", "HEAD"),
            dirty=bool(git("status", "--porcelain")),
            runner_hashes=runner_hashes(),
            team=args.team,
            profile=profile,
            model_alias=args.model,
            extraction_model_sha256=extraction_digest,
            **snapshot,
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
            team_docs = module.requirements.library
            folder = directory / f"{n:03}-{item['case']}-{item['agent']}"
            row = dict(item, path=folder.name, checks={})
            if "pricing" in snapshot:
                row["pricing"] = snapshot["pricing"]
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
                if result["status"] == "completed" and not matches_model(
                    expected, observed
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
