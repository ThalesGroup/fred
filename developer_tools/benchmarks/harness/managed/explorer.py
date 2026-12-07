import html
import json
from contextlib import chdir
from pathlib import Path

from .quality_view import details, load_quality
from .suite_page import build


def E(x):
    return html.escape(str(x))


def J(x):
    return json.dumps(x, ensure_ascii=False, indent=2)


def fmt(x):
    try:
        x = json.loads(x)
    except (ValueError, TypeError):
        pass
    return E(x if isinstance(x, str) else J(x))


def link(f, t):
    return f'<a href="{f.resolve().as_uri()}">{E(t)}</a> '


def box(t, x):
    return "<details><summary>" + E(t) + "</summary><pre>" + fmt(x) + "</pre></details>"


PAGE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Managed eval comparison</title><style>
body{font:15px/1.5 system-ui;background:#f1f5f7;color:#183346;margin:3vw}h1,h2,h3,p{margin:8px 0}small{color:#526879}select,button{font:inherit;padding:7px;border:1px solid #aebfc8;border-radius:6px;background:white}label{display:inline-block;margin:10px 14px 10px 0;cursor:pointer}main{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(291px,1fr);gap:14px;overflow:auto;align-items:start}article{background:white;border:1px solid #cedbe1;border-top:4px solid #216577;border-radius:9px;padding:16px;overflow-wrap:anywhere}summary{cursor:pointer;padding:8px 0;border-top:1px solid #e0e7eb}pre{white-space:pre-wrap;overflow:auto;max-height:46vh;background:#f4f7fa;padding:10px;font:13px/1.5 monospace}a{color:#08668a;margin-right:8px}b{background:#ffe6cb;padding:3px 7px;border-radius:5px}.pass{background:#d5f3df}.execution_error,.error,.collection_error{background:#ffd6da}.graded{background:#cdeeea}.review{background:#dce6ff}h3{font-size:16px;margin-top:20px}
[hidden]{display:none!important}section{max-width:1480px;margin:auto}.scroll{overflow:auto;border:1px solid #cbd9df;border-radius:12px;margin-top:20px}table{width:100%;border-collapse:collapse;background:white;text-align:left}th,td{padding:10px 15px;border-bottom:1px solid #e0e7eb}thead{background:#e6eff2}th select{display:block;width:100%;min-width:165px;max-width:285px;margin-top:5px;font-size:14px}tbody tr{cursor:pointer}tbody tr:hover,tbody tr:focus-within{background:#edf8fa}tbody th{min-width:185px}td a{display:block;text-decoration:none;color:inherit}td small{display:block;margin-top:5px}td b{display:inline-block;font-size:13px}tfoot{background:#f6fafb;font-weight:600}button{cursor:pointer}#back{display:inline-block;margin-top:12px}#summary{color:#526879}select:focus-visible,a:focus-visible,button:focus-visible{outline:3px solid #07899b}
</style><small>MANAGED EVALUATIONS</small>
<section id="overview"><h1>Evaluation results</h1><a id="suite" href="suite.html">Browse prompts, files and scoring</a>
<p>Choose four runs in the column headers. Open a task to compare its traces.</p>
<p id="summary">GDPval percentages use the official weighted rubric. @JUDGE@ Means include every scored file, even when execution failed. Gold comparisons are automated. Pending means a comparison is incomplete. Inconsistent means the two orders disagreed. Both are excluded from win-or-tie rates. Open a task for evidence. Review means ungraded. No run means skipped.</p>
<button id="reset">Restore baseline runs</button>
<div class="scroll"><table aria-label="Task outcomes by run"><thead></thead><tbody></tbody><tfoot></tfoot></table></div></section>
<div id="detail" hidden><a id="back">Back to all tasks</a> <a id="inputs">Task prompt, files and scoring</a><h1>Compare a task</h1>
<select aria-label="Task" id="task"></select> <button onclick="document.querySelectorAll('details').forEach(d=>d.open=false)">Collapse all</button>
<p>Toggle runs to inspect additional attempts. Time and tokens reflect the recorded parent stream.</p><div id="choices"></div><main></main></div>
<script>
const data=DATA;
const $=s=>document.querySelector(s),task=$('#task'),main=$('main'),choices=$('#choices');
const runs=[...new Set(Object.values(data).flatMap(([,rows])=>rows.map(r=>r[0])))];
const baseline=runs.filter(r=>r.endsWith('/ Baseline')),titles={graded:'Graded',pass:'Pass',fail:'Fail',review:'Review',execution_error:'Error'};
let selected;
const url=k=>'#'+k+'?runs='+selected.map(r=>runs.indexOf(r)).join(',');
function el(tag,text,parent){const e=document.createElement(tag);e.textContent=text;parent.append(e);return e}
for(const [k,[name]] of Object.entries(data))task.add(new Option(name,k));
function overview(){
 const head=$('thead'),body=$('tbody'),foot=$('tfoot');
 for(const e of [head,body,foot])e.replaceChildren();
 const h=head.insertRow(),totals=selected.map(()=>({count:0,pass:0,review:0,quality:[]}));
 el('th','Task ('+Object.keys(data).length+')',h);
 selected.forEach((name,i)=>{
  const th=el('th','Run '+(i+1),h),s=el('select','',th);
  s.setAttribute('aria-label','Run '+(i+1));
  runs.forEach(r=>s.add(new Option(r,r,false,name===r)));
  s.onchange=()=>{const j=selected.indexOf(s.value);if(j>=0)selected[j]=name;selected[i]=s.value;location.hash=url('')};
 });
 for(const [k,[name,rows]] of Object.entries(data)){
  const tr=body.insertRow(),href=url(k),th=el('th','',tr);th.scope='row';el('a',name,th).href=href;
  tr.onclick=e=>{if(!e.target.closest('a'))location.hash=href};
  selected.forEach((run,i)=>{
   const td=tr.insertCell(),r=rows.find(x=>x[0]===run);
   if(!r){el('small','No run',td);return}
   const [,,v,score,q]=r,a=el('a','',td);a.href=href;a.setAttribute('aria-label',[name,run,q?q[0].toFixed(1)+'%':(titles[v]||v.replaceAll('_',' ')),score].join(' '));
   el('b',q?q[0].toFixed(1)+'%':(titles[v]||v.replaceAll('_',' ')),a).className=v;if(score)el('small',score.slice(3),a);
   if(k.startsWith('gdpval-')){if(q)totals[i].quality.push(q);return}totals[i].count++;if(v==='pass'||v==='review')totals[i][v]++;
  });
 }
 const f=foot.insertRow();el('th','Passed / recorded (excluding GDPval)',f);
 totals.forEach(t=>{const c=f.insertCell();c.textContent=t.pass+' / '+t.count;if(t.review)el('small',t.review+' pending review',c)});
 const avg=foot.insertRow(),pref=foot.insertRow();
 el('th','GDPval mean (scored files)',avg);el('th','Win or tie vs gold',pref);
 totals.forEach(({quality:q})=>{
  const stable=q.filter(x=>['win','tie','loss'].includes(x[1])),wins=stable.filter(x=>['win','tie'].includes(x[1])).length;
  avg.insertCell().textContent=q.length?(q.reduce((a,x)=>a+x[0],0)/q.length).toFixed(1)+'% ('+q.length+' files)':'No scores';
  const cell=pref.insertCell();cell.textContent=stable.length?wins+' / '+stable.length+' ('+Math.round(100*wins/stable.length)+'%)':'No consistent votes';
  for(const state of ['pending','inconsistent']){const n=q.filter(x=>x[1]===state).length;if(n)el('small',n+' '+state,cell)}
 });
}
function show(){
 const [k,q]=location.hash.slice(1).split('?'),ids=new URLSearchParams(q).get('runs')?.split(',').map(i=>runs[i]);
 selected=ids?.length===4&&ids.every(Boolean)&&new Set(ids).size===4?ids:[...baseline];
 const detail=Object.hasOwn(data,k);$('#overview').hidden=detail;$('#detail').hidden=!detail;
 const library='suite.html'+url('').slice(1);$('#suite').href=library;$('#inputs').href=library+'#'+k;
 main.replaceChildren();choices.replaceChildren();
 if(!detail){overview();return}
 task.value=k;$('#back').href=url('');
 const rows=data[k][1],order=[...selected,...runs.filter(r=>!selected.includes(r))];
 let visible=0;
 for(const name of order){
  const row=rows.find(r=>r[0]===name);
  if(!row){if(selected.includes(name))el('p',name+' / No run',choices);continue}
  const l=el('label','',choices),c=el('input','',l);c.type='checkbox';c.checked=selected.includes(name);l.append(name);
  main.insertAdjacentHTML('beforeend',row[1]);const card=main.lastElementChild;
  c.onchange=()=>card.hidden=!c.checked;c.onchange();if(c.checked)visible++;
 }
 if(!visible)el('p','None of the selected runs covered this task. Choose an available trace above.',choices);
}
$('#reset').onclick=()=>{selected=[...baseline];location.hash=url('')};
task.onchange=()=>location.hash=url(task.value);window.onhashchange=show;show()
</script>"""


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
                (title + " / " + variant, s + "</article>", v, score, summary)
            )
    if len(judges) > 1:
        raise ValueError(
            "Mixed judges. Regrade the displayed runs with one model and effort before comparing them."
        )
    if any(len({r[0] for r in rows}) != len(rows) for rows in cards.values()):
        raise ValueError("Duplicate run labels for a task")
    if set(cards) != set(plan):
        raise ValueError("Incomplete baseline")
    out = PAGE.replace(
        "DATA",
        json.dumps({k: [labels[k], v] for k, v in cards.items()}).replace(
            "<", "\\u003c"
        ),
    )
    judge_label = " ".join(next(iter(judges))) if judges else ""
    out = out.replace(
        "@JUDGE@", ("Judge: " + E(judge_label) + ".") if judge_label else "", 1
    )
    build(labels)
    Path("compare-traces.html").write_text(out)


if __name__ == "__main__":
    with chdir("runs"):
        build_reports()
