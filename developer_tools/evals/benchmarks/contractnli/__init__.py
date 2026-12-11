"""Opt-in ContractNLI portfolio reviews. Only numbered agreement text goes to KF."""

import hashlib
import json
import re
from collections import defaultdict
from collections.abc import Iterator
from zipfile import ZipFile

from runner.contracts import Config, Evaluation, Result, Task
from runner.download import download

URL = "https://stanfordnlp.github.io/contract-nli/resources/contract-nli.zip"
SHA = "e03fc77bbf8b53e2976a250e81d8a294bc3d5e5fb014521e477dee9340d6287b"
LABELS = ("Entailment", "Contradiction", "NotMentioned")
GUIDANCE = """
Delegate disjoint groups of agreements to parallel workers. Use
list_document_tree to find the document UIDs. Give each worker its assigned
filenames and UIDs, the review criteria, and a distinct absolute .md workspace
path. Workers have access to the same team library and should fetch their
assigned agreements with read_document. Do not read the agreement contents
before delegating or paste them into task descriptions.

Have each worker write its rows with a trailing newline and return only the
path, counts and follow-up IDs. Assemble the paths with concat_files and
publish the merged .md with open_writable_document. Do not regenerate the rows.
If these tools are unavailable, use the editor directly."""


def size(key):
    match = re.fullmatch(r"contractnli-([1-9][0-9]{0,2})(?:-guided)?", key)
    if not match or int(match[1]) > 484:
        raise ValueError("Expected contractnli-N or contractnli-N-guided (1 to 484)")
    return int(match[1])


def numbered(doc):
    parts = [f"Agreement {doc['id']}\n\n"]
    last = 0
    for i, (start, end) in enumerate(doc["spans"]):
        parts.extend((doc["text"][last:start], f"[P{i}] ", doc["text"][start:end]))
        last = end
    return "".join(parts) + doc["text"][last:]


def prepare(config: Config) -> Iterator[Task]:
    root, keys, corpus_size = config.root, config.keys, config.corpus_size
    counts = {key: size(key) for key in keys}
    largest = max(counts.values())
    count = largest if corpus_size is None else corpus_size
    if not largest <= count <= 484:
        raise ValueError("Index a ContractNLI library covering the requested sizes")
    root = root / "contractnli"
    with ZipFile(download(URL, root / "archive.zip", SHA)) as archive:
        dev, train = (
            json.loads(archive.read(f"contract-nli/{s}.json")) for s in ("dev", "train")
        )
        for name in ("LICENSE", "TERMS"):
            (root / name).write_bytes(archive.read("contract-nli/" + name))
    # Keep the four worked examples first, then use a stable mixed order.
    demo = [3, 7, 27, 28]

    def order(doc):
        i = doc["id"]
        return (
            demo.index(i) if i in demo else len(demo),
            hashlib.sha256(str(i).encode()).digest(),
        )

    docs = sorted(dev["documents"] + train["documents"], key=order)[:count]
    paths = []
    for position, doc in enumerate(docs, 1):
        path = root / f"review-{position:03}-agreement-{doc['id']}.txt"
        path.write_text(numbered(doc), encoding="utf-8")
        paths.append(str(path))
    criteria = "\n".join(
        f"{key} {item['hypothesis']}" for key, item in dev["labels"].items()
    )
    for key, n in counts.items():
        targets = docs[:n]
        prompt = f"""Review the first {n} agreements in the team library, files named
review-NNN-agreement-ID.txt with NNN from 001 through {n:03}. Report the
agreement ID inside each file, never its position NNN.

Apply every statement below to each agreement. Account for exceptions. Use
Entailment for support, Contradiction for the opposite and NotMentioned when
the agreement leaves the issue unsettled. Cite all supporting numbered
passages, including evidence for contradictions. Use - for NotMentioned.

Publish the review in the collaborative document editor. Multiple documents
with distinct titles are fine for disjoint batches. Use one Markdown bullet per decision, in this
format (illustrative IDs only):
- 999 | nda-20 | Entailment | P4,P12
- 999 | nda-8 | NotMentioned | -

In chat summarize the findings briefly. Include one line listing exactly the
agreement IDs needing follow-up under our policy (nda-20 is NotMentioned).
Use "Follow-up: 123,456" or "Follow-up: none". Do not repeat the matrix.

{criteria}"""
        if key.endswith("-guided"):
            prompt += "\n" + GUIDANCE
        yield dict(
            id=key,
            prompt=prompt,
            inputs=paths,
            provenance=dict(
                url=URL,
                archive_sha256=SHA,
                version=1,
                corpus_size=count,
                sources={str(x["id"]): x["url"] for x in docs},
            ),
            metadata=dict(
                annotations={
                    str(x["id"]): x["annotation_sets"][0]["annotations"]
                    for x in targets
                }
            ),
        )


def follow_up_ids(text):
    if text.lower() == "none":
        return set()
    if re.fullmatch(r"[0-9]{1,6}(?:\s*,\s*[0-9]{1,6})*", text):
        return {str(int(x)) for x in text.split(",")}
    return None


def evaluate(task: Task, result: Result) -> Evaluation:
    case, outputs = task, result.outputs
    gold = {
        (doc, k): (a["choice"].lower(), set(a["spans"]))
        for doc, items in case["metadata"]["annotations"].items()
        for k, a in items.items()
    }
    rows = defaultdict(list)
    malformed = 0
    for path in outputs.glob("editor-*.md"):
        for line in path.read_text().splitlines():
            if "|" not in line:
                continue
            fields = [
                x.strip().lower()
                for x in line.strip().lstrip("-* ").strip("|").split("|")
            ]
            if len(fields) < 3 or not re.fullmatch(r"[0-9]{1,6}", fields[0]):
                malformed += 1
                continue
            doc, k, label = fields[:3]
            refs = fields[3] if len(fields) == 4 else ""
            spans = None
            if refs == "-":
                spans = set()
            elif re.fullmatch(r"p[0-9]{1,6}(?:\s*,\s*p[0-9]{1,6})*", refs):
                spans = {int(x.strip()[1:]) for x in refs.split(",")}
            else:
                malformed += 1
            rows[str(int(doc)), k].append((label, spans))
    labels = [x.lower() for x in LABELS]
    predictions = {
        k: v[0]
        for k, v in rows.items()
        if k in gold and len(v) == 1 and v[0][0] in labels
    }
    correct = exact = hits = 0
    cited = sum(len(s or ()) for values in rows.values() for _, s in values)
    expected = sum(len(s) for _, s in gold.values())
    f1 = []
    for label in labels:
        actual = {k for k, (v, _) in gold.items() if v == label}
        predicted = {k for k, (v, _) in predictions.items() if v == label}
        if actual or predicted:
            f1.append(2 * len(actual & predicted) / (len(actual) + len(predicted)))
    for k, (label, spans) in predictions.items():
        target, evidence = gold[k]
        correct += label == target
        exact += (label, spans) == gold[k]
        hits += len((spans or set()) & evidence)
    follow = {
        doc
        for (doc, k), (label, _) in gold.items()
        if k == "nda-20" and label == "notmentioned"
    }
    lines = re.findall(r"^\s*Follow-up:[ \t]*(.*)$", result.answer, re.I | re.M)
    reported = follow_up_ids(lines[0].strip()) if len(lines) == 1 else None
    duplicates = sum(len(v) - 1 for v in rows.values())
    extra = len(rows.keys() - gold.keys())
    total = len(gold)
    metrics = dict(
        expected_rows=total,
        reviewed=len(predictions),
        coverage=len(predictions) / total,
        decisions_correct=correct,
        accuracy=correct / total,
        macro_f1=sum(f1) / len(f1),
        exact_rows=exact,
        evidence_precision=hits / cited if cited else None,
        evidence_recall=hits / expected if expected else None,
        follow_up_exact=reported == follow,
        duplicates=duplicates,
        unexpected=extra,
        malformed=malformed,
    )
    return Evaluation(
        dict(
            matrix=exact == total and not (malformed or duplicates or extra),
            follow_up=reported == follow,
        ),
        metrics,
    )
