"""Render the local baseline catalog from the recorded plan."""

import json
from hashlib import sha256
from html import escape as esc
from pathlib import Path
from urllib.parse import quote

from .quality_view import scoring

sources = {
    "qasper": (
        "Research papers",
        "QASPER",
        "https://huggingface.co/datasets/allenai/qasper",
    ),
    "finqa": ("Financial questions", "FinQA", "https://github.com/czyssrs/FinQA"),
    "spreadsheetbench": (
        "Spreadsheet editing",
        "SpreadsheetBench Verified",
        "https://huggingface.co/datasets/KAKA22/SpreadsheetBench",
    ),
    "gdpval": (
        "Professional deliverables",
        "OpenAI GDPval",
        "https://huggingface.co/datasets/openai/gdpval",
    ),
    "batch": (
        "Requirements review",
        "Fred synthetic tasks",
        "../managed/benchmarks/batch/README.md",
    ),
}


def link(url, label):
    return f'<a href="{esc(url)}" target="_blank" rel="noopener">{esc(label)}</a>'


def file_link(path):
    return link(quote(str(path)), path.name)


def provenance(case, group):
    p = case["provenance"]
    source = p["source"]
    notes = []
    if group == "batch":
        notes += [
            link("../managed/benchmarks/batch/__init__.py", "Local generator")
            + " / version "
            + str(p["version"]),
            "Created for this suite.",
        ]
    else:
        if "/resolve/" in source:
            source = source.replace("/resolve/", "/tree/")
        notes.append(
            link(
                source,
                {"qasper": "Test archive v0.3", "finqa": "Pinned development data"}.get(
                    group, "Pinned dataset revision"
                ),
            )
        )
        if group == "qasper":
            notes.append(link(p["document"], "Original paper"))
        notes.extend(
            [
                esc(
                    p.get(
                        "adaptation", "Original request and reference files retained."
                    )
                ),
                "License / " + esc(p["license"]),
            ]
        )
    return (
        "<details><summary>Source and adaptations</summary>"
        + "".join("<p>" + s + "</p>" for s in notes)
        + "</details>"
    )


def render(case, label, index, group):
    k = case["id"]
    p = case["provenance"]
    _, benchmark, url = sources[group]
    ident = p.get("task_id", k)
    if "variant" in p:
        ident += f" / variant {p['variant']}"
    shared = group in ("qasper", "finqa")
    files = []
    for path in map(Path, case["inputs"]):
        if sha256(path.read_bytes()).hexdigest() != case["files"][path.name]:
            raise ValueError(f"Input changed: {path}")
        named = shared and path.name in case["prompt"]
        files.append(
            (
                not named,
                "<li>"
                + file_link(path.relative_to(Path.cwd()))
                + (" <small>Named in prompt</small>" if named else "")
                + "</li>",
            )
        )
    inputs = (
        "<strong>"
        + ("Shared team library" if shared else "Chat attachments")
        + "</strong><ul>"
        + "".join(v for _, v in sorted(files))
        + "</ul>"
    )
    if "Boilerplate.docx" in case["files"]:
        inputs += (
            "<strong>Platform Word template</strong><ul><li>"
            + file_link(Path("../managed/General business document.docx"))
            + "</li></ul>"
        )
    return f"""<article id="{k}">
    <div class="meta">{index:02} / {link(url, benchmark)} / {esc(ident)}</div>
    <h3>{esc(label)}</h3><div class="columns"><div><strong>User prompt</strong><div class="prompt">{esc(case["prompt"])}</div></div>
    <aside>{inputs}{provenance(case, group)}</aside></div>
    {scoring(case, group)}<footer><a class="result" href="compare-traces.html#{k}">Compare traces</a><a href="#top">Back to top</a></footer></article>"""


def build(labels):
    cases = json.loads(Path("plan.json").read_text())
    nav = []
    groups = []
    for group, (title, _, _) in sources.items():
        items = [
            (i, c) for i, c in enumerate(cases, 1) if c["id"].startswith(group + "-")
        ]
        nav.append(f'<a href="#{group}">{title} ({len(items)})</a>')
        content = "".join(render(c, labels[c["id"]], i, group) for i, c in items)
        groups.append(f'<section id="{group}"><h2>{title}</h2>{content}</section>')
    if sum(g.count("<article ") for g in groups) != len(cases):
        raise ValueError("Uncategorized task")
    Path("suite.html").write_text(
        PAGE.replace("@NAV", "".join(nav)).replace("@TASKS", "".join(groups))
    )


PAGE = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Baseline tasks | Managed evaluations</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:32px 4vw 60px;max-width:1420px;background:#f1f5f7;color:#183346;font:16px/1.55 system-ui}
a{color:#09647c;text-underline-offset:3px}a:hover{color:#00384a}h1{margin:14px 0 0;font-size:clamp(28px,4vw,40px)}h2{margin:0 0 14px;font-size:23px}h3{font-size:22px;margin:6px 0 20px}
header p{max-width:75ch;margin:6px 0 22px}.layout{display:grid;grid-template-columns:225px minmax(0,1fr);gap:3vw}
nav{position:sticky;top:18px;align-self:start}nav a{display:block;padding:7px 0}nav details{margin-top:20px}nav details a{padding:3px 0;font-size:14px}
section,article{scroll-margin:20px}section{margin-bottom:42px}article{background:white;border:1px solid #ccdbe1;border-top:4px solid #216577;border-radius:10px;padding:22px;margin-bottom:18px;overflow-wrap:anywhere}
.meta,small{font-size:14px;color:#526879}.columns{display:grid;grid-template-columns:minmax(0,2fr) minmax(225px,1fr);gap:26px}
.prompt{white-space:pre-wrap;margin-top:8px;max-width:76ch}aside{border-left:1px solid #dce6eb;padding-left:20px;font-size:15px}ul{margin:6px 0 18px;padding-left:18px}li{margin:5px 0}small{display:block}h4{margin-bottom:0}summary{padding:10px 0;color:#09647c;cursor:pointer}footer{display:flex;justify-content:space-between;border-top:1px solid #dce6eb;margin-top:22px;padding-top:12px;font-size:14px}.result{font-weight:650}
@media(max-width:1050px){.columns{display:block}aside{margin-top:20px;padding:16px 0 0;border:0;border-top:1px solid #dce6eb}}
@media(max-width:740px){.layout{display:block}nav{position:static;margin-bottom:25px}article{padding:16px}}
@media print{nav,footer,header a{display:none}.layout,.columns{display:block}body{background:white;padding:0}h2,h3{break-after:avoid}}
</style><body id="top"><header><a class="result" href="compare-traces.html#">Evaluation results</a>
<h1>Baseline tasks</h1><p>Each task includes its prompt, input files and scoring method. Human examples and rubrics are reserved for grading.</p></header>
<div class="layout"><nav aria-label="Categories"><strong>Browse by category</strong>@NAV
<details><summary>Suite files</summary><a href="plan.json">Resolved task list</a><a href="../managed/README.md">Evaluation guide</a><a href="replay-standard-small/manifest.json">Small experiment</a><a href="replay-verified-sol/manifest.json">Sol experiment</a></details></nav>
<main>@TASKS</main></div>
<script>
const runs=new URLSearchParams(location.search).get('runs');
if(runs && /^\\d+(,\\d+)*$/.test(runs))for(const a of document.querySelectorAll('.result'))a.setAttribute('href',a.getAttribute('href')+'?runs='+runs);
</script></body></html>"""
