"""Overlay the saved repeat campaign on the local managed trace explorer."""

import json
from functools import cache
from pathlib import Path

from .explorer_html import E, box, fmt, link
from .dashboard_cost import cost

LABELS = {
    "small react": "Small / ReAct / Baseline",
    "small deep": "Small / Deep / Baseline",
    "medium react": "Medium / ReAct / Baseline",
    "medium deep": "Medium / Deep / Baseline",
}


def trace_card(directory, ledger, row):
    trace = directory / "events.jsonl"
    request = directory / "request.json"
    answer = directory / "answer.md"
    events = (
        [json.loads(line) for line in trace.read_text().splitlines()]
        if trace.is_file()
        else []
    )
    results = {e["call_id"]: e for e in events if e["kind"] == "tool_result"}
    times = {call["call_id"]: call for call in row.get("tool_calls", [])}
    parts = ['<div class="repeat-trace"><p>']
    if trace.is_file():
        parts.append(link(trace, "Raw events"))
    parts.append(link(ledger, "Run results") + "</p>")
    parts.extend(
        link(path, path.name)
        for path in sorted((directory / "outputs").rglob("*"))
        if path.is_file() and path.name != "artifacts.json"
    )
    parts.append(
        box(
            "User prompt",
            json.loads(request.read_text())["input"]
            if request.is_file()
            else "No saved request",
        )
    )
    parts.append(
        box(
            "Execution checks and diagnostics",
            {
                k: row[k]
                for k in (
                    "checks",
                    "metrics",
                    "failure_category",
                    "error",
                    "detail",
                    "http_status",
                    "error_kind",
                    "tool_errors",
                    "suspected_tool_errors",
                    "collection_errors",
                    "usage",
                )
                if k in row
            },
        )
    )
    parts.append(
        box(
            "Final answer",
            (answer.read_text() if answer.is_file() else "") or "No saved answer",
        )
    )
    calls = [e for e in events if e["kind"] == "tool_call"]
    if calls:
        parts.append("<h3>Tool sequence</h3>")
    for index, call in enumerate(calls, 1):
        key = call["call_id"]
        result = results.get(key, {})
        label = f"{index}. {call['tool_name']} ({times.get(key, {}).get('latency_ms', '?')} ms)"
        parts.append(
            f"<details><summary>{E(label)}</summary><strong>Arguments</strong>"
            f"<pre>{fmt(call.get('arguments'))}</pre><strong>Result</strong>"
            f"<pre>{fmt(result.get('content', result or 'No matching result recorded'))}</pre></details>"
        )
    return "".join(parts) + "</div>"


def load_trials(legacy, campaign):
    if not campaign["complete"] or legacy.keys() != campaign["cases"].keys():
        raise ValueError("The repeat campaign must cover the original task selection")

    @cache
    def read_ledger(path):
        return {
            row["path"]: row for row in map(json.loads, path.read_text().splitlines())
        }

    repeated = {}
    for case, groups in campaign["cases"].items():
        old_rows = {row[0]: row for row in legacy[case][1]}
        repeated[case] = {}
        for group, samples in groups.items():
            name = LABELS[group]
            model, agent = group.split()
            if [sample["round"] for sample in samples] != list(range(1, 6)):
                raise ValueError(f"Expected five rounds for {case} / {group}")
            trials = []
            for sample in samples:
                number = sample["round"]
                metrics = sample.get("metrics", {})
                # The original Small cards already include any saved GDPval judge evidence.
                if model == "small" and number == 1:
                    _, card, _, _, quality, _, usd = old_rows[name]
                else:
                    folder = (
                        sample.get("source_directory")
                        or campaign["rounds"][f"{model} {number}"]["directory"]
                    )
                    run = Path.cwd().parent / folder
                    ledger = run / "results.jsonl"
                    attempt = read_ledger(ledger)[sample["path"]]
                    if (attempt["case"], attempt["agent"], attempt["verdict"]) != (
                        case,
                        agent,
                        sample["verdict"],
                    ):
                        raise ValueError(f"Mismatched attempt evidence in {run}")
                    card = trace_card(run / attempt["path"], ledger, attempt)
                    quality = None
                    usd = cost(model.title(), attempt.get("usage"))
                score = (
                    metrics.get("correct")
                    if metrics.get("valid_sheet")
                    and sample["verdict"] in {"pass", "fail"}
                    else None
                )
                trials.append(
                    {
                        "round": number,
                        "verdict": sample["verdict"],
                        "score": score,
                        "expected": metrics.get("expected"),
                        "usd": usd,
                        "seconds": sample.get("latency_s"),
                        "delegations": sample.get("delegations", 0),
                        "quality": quality,
                        "office": sample.get("checks", {}).get("office_artifact")
                        is True,
                        "card": card,
                    }
                )
            repeated[case][name] = trials
    return repeated
