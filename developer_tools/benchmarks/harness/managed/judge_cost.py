"""Estimate standard Astra charges from the local Responses usage ledger."""

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path

# https://developers.openai.com/api/docs/models/gpt-6.2-astra
# USD per million tokens, standard short context, December 2026.
RATES = dict(input=8, read=0.40, write_30m=10, write_12h=20, output=40)


def tokens(row):
    usage = row["usage"]
    if (
        row["model"] != "gpt-6.2-astra"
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


def report(lines):
    groups = defaultdict(Counter)
    seen = set()
    for line in lines:
        row = json.loads(line)
        if row["id"] in seen:
            continue
        seen.add(row["id"])
        kind = row["label"].split()[-1]
        for group in ("total", kind if kind in ("gold", "rubric") else "comparisons"):
            groups[group].update(tokens(row))
            groups[group]["calls"] += 1
    return {
        name: dict(
            counts,
            estimated_usd=round(
                sum(counts[k] * rate for k, rate in RATES.items()) / 1e6, 8
            ),
        )
        for name, counts in groups.items()
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "ledger", type=Path, nargs="?", default=Path("runs/quality/cache/usage.jsonl")
    )
    with parser.parse_args().ledger.open() as lines:
        print(json.dumps(report(lines), indent=2))
