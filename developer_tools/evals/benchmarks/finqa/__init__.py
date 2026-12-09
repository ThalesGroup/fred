"""FinQA report excerpts."""

import json
from pathlib import Path

from runner.contracts import Config, Task
from runner.download import digest, download, read_selection
from runner.retrieval import evaluate as evaluate

SELECTION = Path(__file__).with_name("selection.yaml")
FINQA = "https://raw.githubusercontent.com/czyssrs/FinQA/0f16e2867befa6840783e58be38c9efb9229d742/dataset/dev.json"


def indexes(root):
    finance = download(
        FINQA,
        root / "finqa.json",
        "a847fb7e0d61a3125a1e2909852df6b89f1ee64d2c5ff1bf689e332214deee51",
    )
    return {r["id"]: r for r in json.loads(finance.read_bytes())}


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


def prepare(config: Config) -> list[Task]:
    root, selection = config.root, config.selection
    root = root.resolve() / "retrieval"
    finance = indexes(root / "cache")
    chosen = read_selection(SELECTION) if selection is None else selection
    folder = root / "inputs"
    folder.mkdir(parents=True, exist_ok=True)
    pairs = [finqa_case(folder, finance[k]) for k in chosen.get("finqa", [])]
    return [dict(case, inputs=[str(path)]) for case, path in pairs]
