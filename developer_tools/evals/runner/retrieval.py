"""Shared exact-answer checks for the two document retrieval benchmarks."""

import re
from decimal import Decimal
from pathlib import Path

from runner.contracts import Evaluation, Result, Task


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


def evaluate(task: Task, result: Result) -> Evaluation:
    return Evaluation(grade(task, result.answer, result.outputs), {})
