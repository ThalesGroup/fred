"""QASPER paper questions."""

import json
import tarfile
from pathlib import Path

from runner.contracts import Config, Task
from runner.download import digest, download, read_selection
from runner.retrieval import evaluate as evaluate

SELECTION = Path(__file__).with_name("selection.yaml")
QASPER = "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-test-and-evaluator-v0.3.tgz"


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
    return questions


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


def prepare(config: Config) -> list[Task]:
    root, selection = config.root, config.selection
    root = root.resolve() / "retrieval"
    questions = indexes(root / "cache")
    chosen = read_selection(SELECTION) if selection is None else selection
    folder = root / "inputs"
    folder.mkdir(parents=True, exist_ok=True)
    cases = []
    for key in chosen.get("qasper", []):
        paper, question = questions[key]
        case, path = qasper_case(folder, paper, question, chosen["papers"][paper])
        cases.append(dict(case, inputs=[str(path)]))
    return cases
