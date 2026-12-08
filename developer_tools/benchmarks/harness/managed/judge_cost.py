"""Estimate standard judge charges from the local Responses usage ledger."""

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path

# https://developers.openai.com/api/docs/models/ (GPT-6.2 Sol and Astra)
# USD per million tokens, standard short context, December 2026.
RATES = {
    "gpt-6.2-sol": dict(input=2, read=0.10, write_30m=2.50, write_12h=5, output=10),
    "gpt-6.2-astra": dict(input=8, read=0.40, write_30m=10, write_12h=20, output=40),
}


def tokens(row):
    usage = row["usage"]
    if (
        row["model"] not in RATES
        or row["tier"] != "default"
        or not usage
        or usage["input_tokens"] > 272000
    ):
        raise ValueError("Missing usage or unsupported pricing for " + row["id"])
    detail = usage["input_tokens_details"]
    writes = detail["cache_write_tokens_details"]
    counts = dict(
        input=usage["input_tokens"]
        - detail["cached_tokens"]
        - detail["cache_write_tokens"],
        read=detail["cached_tokens"],
        write_30m=writes["ttl_30m_tokens"],
        write_12h=writes["ttl_12h_tokens"],
        output=usage["output_tokens"],
    )
    if min(counts.values()) < 0 or sum(counts.values()) != usage["total_tokens"]:
        raise ValueError("Inconsistent token accounting")
    return counts


def report(lines, model=None):
    groups = defaultdict(Counter)
    seen = set()
    for line in lines:
        row = json.loads(line)
        if model is not None and row["model"] != model:
            continue
        if row["id"] in seen:
            continue
        seen.add(row["id"])
        kind = row["label"].split()[-1]
        counts = tokens(row)
        rates = RATES[row["model"]]
        cost = sum(counts[k] * rate for k, rate in rates.items()) / 1e6
        category = kind if kind in ("gold", "rubric") else "comparisons"
        for group in ("total", category, row["model"]):
            groups[group].update(counts)
            groups[group]["calls"] += 1
            groups[group]["estimated_usd"] += cost
    for counts in groups.values():
        counts["estimated_usd"] = round(counts["estimated_usd"], 8)
    return dict(groups)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "ledger", type=Path, nargs="?", default=Path("runs/quality/cache/usage.jsonl")
    )
    parser.add_argument(
        "--model", choices=sorted(RATES), help="Only count calls for this judge"
    )
    args = parser.parse_args()
    with args.ledger.open() as lines:
        print(json.dumps(report(lines, args.model), indent=2))
