import json
import re
from contextlib import chdir
from pathlib import Path

from .dashboard_cost import RATES, cost
from .explorer_html import E, box, fmt, link
from .explorer_repeats import load_trials
from .quality_view import details, load_quality
from .suite_page import build


ASSETS = Path(__file__).with_name("dashboard")


def js_data(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False).replace(
        "<", r"\u003c"
    )


def render(data, repeated, judge):
    assets = {
        "LICENSE": E(
            (ASSETS / "vendor/NOTICE").read_text()
            + "\n"
            + (ASSETS / "vendor/LICENSE").read_text()
        ),
        "CSS": (ASSETS / "style.css").read_text(),
        "JUDGE": "Judge " + E(judge) + "." if judge else "",
        "ECHARTS": (ASSETS / "vendor/echarts.min.js").read_text(),
        "PAYLOAD": f"const data={js_data(data)};\nconst repeated={js_data(repeated)};\nconst rates={js_data(RATES)};",
        "CHARTS": (ASSETS / "charts.js").read_text(),
        "APP": (ASSETS / "app.js").read_text(),
    }
    return re.sub(
        r"@([A-Z]+)@", lambda m: assets[m[1]], (ASSETS / "index.html").read_text()
    )


def build_reports():
    plan = {c["id"]: c for c in json.loads(Path("plan.json").read_text())}
    names = {
        "qasper-cd82bdaa0c94": "Annotation platform",
        "qasper-a79a23573d74": "Downstream tasks",
        "qasper-d427e9d18143": "Unspecified dialects",
        "finqa-pm-2017-page_38-1": "Income change",
        "finqa-dvn-2014-page_85-1": "Average payments",
        "spreadsheetbench-178-22": "Filter workbook",
        "spreadsheetbench-48257": "Extract currencies",
        "gdpval-2ea2e5b5-257f-42e6-a7dc-93763f28b19d": "Time study slides",
        "gdpval-3a4c347c-4aec-43c7-9a54-eb1f816ab1f9": "Word proposal",
        "gdpval-a079d38f-c529-436a-beca-3e291f9e62a3": "Video estimate",
        "batch-80": "80 requirements",
        "batch-500": "500 requirements",
    }
    judges = set()
    cards = {}
    labels = {}
    for d in [
        "standard-small",
        "verified-sol",
        "guided-small",
        "guided-sol",
        "small-retry-16",
        "small-retry-22",
        "small-retry-23",
        "standard-focused",
    ]:
        root = Path("replay-" + d)
        if not root.exists():
            continue
        profile = json.loads((root / "manifest.json").read_text())["profile"]
        model = {"chat.mistral.small": "Small", "chat.openai.gpt-6.2-sol": "Sol"}.get(
            profile, profile
        )
        for line in (root / "results.jsonl").read_text().splitlines():
            r = json.loads(line)
            p = root / r["path"]
            k = r["case"].removesuffix("-guided")
            a = r["agent"]
            labels.setdefault(k, names.get(k, k))
            title = model + " / " + ("Deep" if a == "deep" else "ReAct")
            variant = (
                "Baseline"
                if d in ("standard-small", "verified-sol")
                else "Guided delegation"
                if "guided" in d
                else "Focused packs"
                if "focused" in d
                else "Retry"
            )
            trace = p / "events.jsonl"
            request = p / "request.json"
            result = p / "result.json"
            events = [
                json.loads(event_line)
                for event_line in (
                    trace.read_text().splitlines() if trace.exists() else []
                )
            ]
            results = {e["call_id"]: e for e in events if e["kind"] == "tool_result"}
            calls = [e for e in events if e["kind"] == "tool_call"]
            times = {c["call_id"]: c for c in r.get("tool_calls", [])}
            m = r.get("metrics") or {}
            v = r["verdict"]
            u = (r.get("usage") or {}).get("total_tokens")
            score = (
                f" · {m['correct']}/{m['expected']} correct"
                if m.get("expected") and m.get("workbooks")
                else ""
            )
            q = (
                load_quality(root, r["path"], plan[k])
                if k.startswith("gdpval-")
                else None
            )
            badge = v.replace("_", " ")
            summary = None
            if q:
                judges.add((q["model"], q["effort"]))
                pct = q["primary"]["percent"]
                preference = q["comparison"]["result"]
                badge = f"{pct:.1f}%"
                score = f" · {preference.title()} vs gold ({q['gold']['percent']:.1f}%)"
                if v not in ("review", "pass"):
                    score += " / " + v.replace("_", " ")
                else:
                    v = "graded"
                summary = [pct, preference]
            s = f"""<article><small>{variant}</small><h2>{E(title)}</h2><b class="{E(v)}">{E(badge)}</b>{E(score)}<p>{E(r.get("latency_s", "?"))} s · {len(calls)} calls · {format(u, ",") if u else "?"} tokens</p>"""
            if q:
                s += details(q)
            s += (
                box(
                    "User prompt",
                    json.loads(request.read_text())["input"]
                    if request.exists()
                    else "No saved request",
                )
                + box(
                    "Original execution checks and diagnostics",
                    {
                        key: r[key]
                        for key in [
                            "checks",
                            "metrics",
                            "error",
                            "detail",
                            "http_status",
                            "endpoint",
                            "error_kind",
                            "turn_status",
                            "tool_errors",
                            "suspected_tool_errors",
                            "collection_errors",
                            "usage",
                            "session_id",
                        ]
                        if key in r
                    },
                )
                + box(
                    "Final answer",
                    (
                        json.loads(result.read_text()).get("answer")
                        if result.exists()
                        else None
                    )
                    or "No saved answer",
                )
            )

            s += (
                "<p>"
                + (link(trace, "Raw events") if trace.exists() else "")
                + link(root / "results.jsonl", "Replay grades")
                + "</p>"
            )
            for f in (p / "outputs").rglob("*"):
                if f.is_file() and f.name != "artifacts.json":
                    s += link(f, f.name)
            s += "<h3>Tool sequence</h3>"
            for i, c in enumerate(calls, 1):
                id = c["call_id"]
                o = results.get(id, {})
                t = times.get(id, {})
                s += f"""<details class="call"><summary>{i}. {E(c["tool_name"])} <small>{E(t.get("latency_ms", "?"))} ms</small></summary><strong>Arguments</strong><pre>{fmt(c.get("arguments"))}</pre><strong>Result</strong><pre>{fmt(o.get("content", o or "No matching result recorded"))}</pre></details>"""
            cards.setdefault(k, []).append(
                (
                    title + " / " + variant,
                    s + "</article>",
                    v,
                    score,
                    summary,
                    r.get("latency_s"),
                    cost(model, r.get("usage")),
                )
            )
    if len(judges) > 1:
        raise ValueError(
            "Mixed judges. Regrade the displayed runs with one model and effort before comparing them."
        )
    if any(len({r[0] for r in rows}) != len(rows) for rows in cards.values()):
        raise ValueError("Duplicate run labels for a task")
    if set(cards) != set(plan):
        raise ValueError("Incomplete baseline")
    data = {k: [labels[k], v] for k, v in cards.items()}
    campaigns = sorted(Path(".").glob("managed-repeats-*/comparison.json"))
    if len(campaigns) > 1:
        raise ValueError(
            "Multiple repeat campaigns found. Keep one comparison.json in scope."
        )
    repeated = {}
    if campaigns:
        repeated = load_trials(data, json.loads(campaigns[0].read_text()))
    out = render(data, repeated, " ".join(next(iter(judges))) if judges else "")
    build(labels)
    Path("compare-traces.html").write_text(out)


if __name__ == "__main__":
    with chdir("runs"):
        build_reports()
