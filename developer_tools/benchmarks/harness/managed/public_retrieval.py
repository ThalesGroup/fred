"""Import QASPER and FinQA. Only upload inputs, never the cache or metadata."""

import argparse
from decimal import Decimal
import json
from pathlib import Path
import re
import tarfile

import yaml

from managed.download import digest, download

SELECTION = Path(__file__).with_suffix(".yaml")
QASPER = "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-test-and-evaluator-v0.3.tgz"
FINQA = "https://raw.githubusercontent.com/czyssrs/FinQA/0f16e2867befa6840783e58be38c9efb9229d742/dataset/dev.json"


def indexes(root):
    archive = download(
        QASPER,
        root / "qasper.tgz",
        "72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72",
    )
    with tarfile.open(archive) as source:
        papers = json.load(source.extractfile("qasper-test-v0.3.json"))
    questions = {
        q["question_id"]: (key, q)
        for key, paper in papers.items()
        for q in paper["qas"]
    }
    finance = download(
        FINQA,
        root / "finqa.json",
        "a847fb7e0d61a3125a1e2909852df6b89f1ee64d2c5ff1bf689e332214deee51",
    )
    return questions, {r["id"]: r for r in json.loads(finance.read_bytes())}


def reference(annotation):
    if annotation["unanswerable"]:
        return "unanswerable"
    if annotation["yes_no"] is not None:
        return "yes" if annotation["yes_no"] else "no"
    return annotation["free_form_answer"] or ", ".join(annotation["extractive_spans"])


def qasper_case(folder, paper, question, pin):
    name = f"{paper}v{int(pin['version'])}.pdf"
    url = f"https://arxiv.org/pdf/{name.removesuffix('.pdf')}"
    pdf = download(url, folder / name, pin["sha256"])
    answers = [a["answer"] for a in question["answers"]]
    key = question["question_id"]
    return dict(
        id=f"qasper-{key[:12]}",
        prompt=f"Use the paper {name}.\n\n"
        + question["question"]
        + "\n\nGive supporting evidence when available. End with a separate line 'Final answer: <answer>' using a short exact phrase from the paper, yes, no, or unanswerable if the paper does not say.",
        provenance=dict(
            benchmark="QASPER",
            source=QASPER,
            task_id=key,
            license="CC-BY-4.0 (dataset). Papers retain their own terms.",
            document=url,
            input_sha256=digest(pdf),
            adaptation="Named the source paper and added response formatting. Shared subset corpus.",
        ),
        metadata=dict(
            question=question["question"],
            references=[reference(a) for a in answers],
            evidence=[a["evidence"] for a in answers],
        ),
    ), pdf


def finqa_case(folder, row):
    # Only the upstream context, with tabs between cells. No gold indices,
    # derived program, retrieved sentences or answer in the uploaded file.
    key = row["id"]
    stem = row["filename"].removesuffix(".pdf").replace("/", "-")
    path = folder / f"{stem}.txt"
    table = ["\t".join(cells) for cells in row["table_ori"]]
    content = "\n".join([*row["pre_text"], *table, *row["post_text"]]) + "\n"
    if path.exists() and path.read_text(encoding="utf8") != content:
        raise ValueError(f"Conflicting excerpts for {path}")
    path.write_text(content, encoding="utf8")
    qa = row["qa"]
    return dict(
        id="finqa-" + key.replace("/", "-").replace(".pdf", "").lower(),
        prompt=f"Use the financial report excerpt {path.name}.\n\n"
        + qa["question"]
        + "\n\nGive supporting evidence. End with a separate line 'Final answer: <value>' in the requested units, with no commentary on that line.",
        provenance=dict(
            benchmark="FinQA",
            source=FINQA,
            task_id=key,
            license="MIT (repository). Filings retain their own terms.",
            document=row["filename"],
            input_sha256=digest(path),
            adaptation="Serialized original pre_text, table_ori and post_text as text. Named the excerpt and added response formatting. Shared subset corpus.",
        ),
        metadata=dict(
            question=qa["question"], references=[qa["answer"]], evidence=qa["gold_inds"]
        ),
    ), path


def prepare(root: Path, selection: Path = SELECTION) -> list[dict]:
    root = root.resolve() / "retrieval"
    questions, finance = indexes(root / "cache")
    chosen = yaml.safe_load(selection.read_text())
    folder = root / "inputs"
    folder.mkdir(parents=True, exist_ok=True)
    pairs = []
    for key in chosen.get("qasper", []):
        paper, question = questions[key]
        pairs.append(qasper_case(folder, paper, question, chosen["papers"][paper]))
    pairs.extend(finqa_case(folder, finance[key]) for key in chosen.get("finqa", []))
    inputs = sorted({str(path) for _, path in pairs})
    return [dict(case, inputs=inputs) for case, _ in pairs]


def normalized(value, *, millions=False):
    value = (
        " ".join(value.casefold().split()).strip(" *`").removesuffix(".").strip(" *`")
    )
    if millions:
        value = re.sub(r"\s+millions?(?: (?:us )?dollars| usd)?$", "", value)
    if re.fullmatch(r"[-+]?\$?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\.\d+)%?", value):
        number = Decimal(value.rstrip("%").replace(",", "").replace("$", ""))
        return number, value.endswith("%")
    return value


def grade(case: dict, answer: str, outputs: Path) -> dict[str, bool | None]:
    # Ignore incidental matches in explanations and citations.
    lines = answer.strip().splitlines()
    last = lines[-1].replace("*", "").strip() if lines else ""
    match = re.fullmatch(r"Final answer:\s*(.+)", last, re.IGNORECASE)
    meta = case["metadata"]
    millions = case.get("provenance", {}).get("benchmark") == "FinQA" and bool(
        re.search(r"\bin millions\b", meta.get("question", ""), re.I)
    )
    value = normalized(
        match[1] if match else last if len(lines) == 1 else "", millions=millions
    )
    references = {normalized(v, millions=millions) for v in meta["references"]}
    return {"answer_exact": bool(value) and value in references}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs/data"))
    parser.add_argument("--selection", type=Path, default=SELECTION)
    parser.add_argument("--catalog", action="store_true")
    args = parser.parse_args()
    if args.catalog:
        questions, finance = indexes(args.root / "retrieval/cache")
        for key, (paper, q) in questions.items():
            print(
                json.dumps(
                    dict(
                        benchmark="qasper", id=key, paper=paper, question=q["question"]
                    )
                )
            )
        for key, row in finance.items():
            print(
                json.dumps(
                    dict(benchmark="finqa", id=key, question=row["qa"]["question"])
                )
            )
    else:
        print(json.dumps(prepare(args.root, args.selection), indent=2))
