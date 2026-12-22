"""Display official criteria and saved independent judgments in local reports."""

import json
from html import escape
from pathlib import Path
from urllib.parse import quote

from benchmarks.gdpval.judge_evidence import digest, references
from runner.artifacts import final_files

METHODS = {
    "qasper": "The last Final answer line or standalone answer must match an annotated answer after normalization. Unanswerable is a distinct answer. Check the cited evidence separately.",
    "finqa": "The final answer must match a reference after normalization of formatting and supported units. The grader does not convert magnitudes or verify the reasoning.",
    "spreadsheetbench": "The target range on the requested sheet is compared cell by cell with the reference workbook. Text must match exactly. Numbers allow a small tolerance. Missing cached formula results require verification. Formatting and other cells are outside the score.",
    "batch": "The row score counts expected IDs with the correct decision, evidence label and normalized value. Missing and duplicate IDs cannot earn credit. A pass also requires a complete valid workbook without unexpected IDs.",
    "gdpval": "The judge grades each criterion independently. Add earned positive weights, subtract applicable penalties and divide by the sum of positive weights. The human example is graded separately and can score below 100%. Two independent blind comparisons reverse the file order. A disagreement is inconsistent and is excluded from the win-or-tie rate. These automated estimates differ from official human preferences.",
}


def scoring(case, group):
    body = "<h4>Scoring</h4><p>" + METHODS[group] + "</p>"
    if group != "gdpval":
        return body
    gold, rules = references(Path.cwd(), case)
    total = sum(max(0, r["score"]) for r in rules)
    penalties = sum(min(0, r["score"]) for r in rules)
    rows = "".join(
        f"<li><strong>{r['score']:+}</strong> {escape(r['criterion'])}</li>"
        for r in rules
    )
    preview = gold.with_suffix(".pdf")
    preview_link = (
        f'<p><a href="{quote(str(preview.relative_to(Path.cwd())))}" target="_blank" rel="noopener">Preview human gold (PDF)</a></p>'
        if preview.exists()
        else ""
    )
    return (
        body
        + preview_link
        + f'<a href="{quote(str(gold.relative_to(Path.cwd())))}" download>Download human gold file ({escape(gold.name)})</a><details><summary>Official weighted rubric ({len(rules)} criteria, {total} possible points, {penalties} penalty points)</summary><ol>{rows}</ol></details>'
    )


def load_quality(folder, attempt, case):
    path = Path("quality") / folder / (attempt + ".json")
    if not path.exists():
        return None
    data = json.loads(path.read_text())
    gold, _ = references(Path.cwd(), case)
    files = final_files(folder / attempt / "outputs", gold.suffix)
    if (
        len(files) != 1
        or digest(files[0]) != data["artifact"]
        or digest(gold) != data["gold_hash"]
    ):
        raise ValueError(f"Stale quality report {path}")
    return data


def breakdown(label, score):
    rows = "".join(
        f"<li><strong>{i['points']:+} points (weight {i['weight']:+})</strong> {escape(i['criterion'])}<br><small>{escape(i['evidence'])}</small></li>"
        for i in score["items"]
    )
    return f"<details><summary>{label} rubric ({score['points']}/{score['maximum']})</summary><ol>{rows}</ol></details>"


def details(q):
    p, g, c = q["primary"], q["gold"], q["comparison"]
    votes = "".join(
        f"<p><strong>Agent shown as {v['candidate']} / {v['result']}</strong><br>{escape(v['evidence'])}</p>"
        for v in c["votes"]
    )
    if c["result"] == "pending":
        votes = (
            f"<p>{len(c['votes'])} of 2 orders graded. Both are required for a verdict.</p>"
            + votes
        )
    return f"""<p>Human gold {g["percent"]:.1f}% ({p["percent"] - g["percent"]:+.1f} percentage points for the agent)</p>
    <small>Automated estimate / {escape(q["model"])} / {escape(q["effort"])} reasoning</small>
    <details><summary>Blind comparison / {c["result"]}</summary>{votes}</details>
    {breakdown("Agent", p)}{breakdown("Human gold", g)}"""
