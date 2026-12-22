"""GDPval import and structural grading. Paid rubric scoring lives in judge.py."""

from pathlib import Path
from urllib.parse import quote

import pyarrow.parquet as pq
from runner.contracts import Config, Evaluation, Result, Task
from runner.download import digest, download, read_selection, verified_reference
from runner.office import PARTS, submission

SELECTION = Path(__file__).with_name("selection.yaml")
GDP = "https://huggingface.co/datasets/openai/gdpval/resolve/11e7900cdcac61bc4daf59e65feb238acda98fbf"
GDP_INDEX_SHA256 = "f8422fab9b21d90c0ee5f0659842ab666d418cb8940842918f9f4b0df7ae0202"


def index(root):
    cache = root / "cache"
    parquet = download(
        f"{GDP}/data/train-00000-of-00001.parquet",
        cache / "gdp.parquet",
        GDP_INDEX_SHA256,
    )
    return {r["task_id"]: r for r in pq.read_table(parquet).to_pylist()}


def gdp_case(root, key, row, hashes):
    case_id = f"gdpval-{key}"
    folder = root / case_id
    rubric = folder / "private" / "rubric.txt"
    rubric.parent.mkdir(parents=True, exist_ok=True)
    rubric.write_text(row["rubric_pretty"], encoding="utf8")
    references = {}
    for remote in row["reference_files"]:
        name = Path(remote).name
        if (
            not remote.startswith("reference_files/")
            or name in references
            or ".." in Path(remote).parts
        ):
            raise ValueError(f"Ambiguous or invalid GDPval reference {remote}")
        references[name] = download(
            f"{GDP}/{quote(remote)}", folder / "inputs" / name, hashes.get(remote)
        )
    suffixes = [Path(s).suffix.lower() for s in row["deliverable_files"]]
    if len(suffixes) != 1 or suffixes[0] not in PARTS:
        raise ValueError(f"{key} needs a custom deliverable check")
    return dict(
        id=case_id,
        prompt=row["prompt"],
        inputs=list(map(str, references.values())),
        provenance=dict(
            benchmark="GDPval",
            source=GDP,
            task_id=key,
            license="Unspecified on dataset card",
            input_sha256={name: digest(path) for name, path in references.items()},
            rubric_sha256=digest(rubric),
        ),
        metadata=dict(rubric=str(rubric), suffix=suffixes[0]),
    )


def prepare(config: Config) -> list[Task]:
    root, selection = config.root, config.selection
    root = root.resolve() / "office"
    choices = read_selection(SELECTION) if selection is None else selection
    rows = index(root)
    return [
        gdp_case(root, k, rows[k], choices.get("reference_sha256", {}))
        for k in choices.get("gdpval", [])
    ]


def evaluate(task: Task, result: Result) -> Evaluation:
    case, outputs = task, result.outputs
    path, checks = submission(outputs, case["metadata"]["suffix"])
    if path:
        checks["review_official_rubric"] = None
    return Evaluation(checks, {})


def expected_output(case):

    return {"rubric": verified_reference(case, "rubric").read_text()}


def validate_replay(task: Task) -> None:
    verified_reference(task, "rubric")
