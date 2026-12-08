"""Estimated parent stream charges, in USD per million tokens."""

from .judge_cost import RATES as JUDGE_RATES

# https://docs.mistral.ai/inference/pricing
# Small 4 and Medium 3.5. Sol uses the same standard rates as the judge.
RATES = {
    "Small": dict(input=0.15, read=0.015, output=0.60),
    "Medium": dict(input=1.5, read=0.15, output=7.5),
    "Sol": JUDGE_RATES["gpt-6.2-sol"],
}


def cost(model, usage):
    rates = RATES.get(model)
    if not rates or not usage:
        return None
    reads = usage.get("cache_read_tokens", 0)
    writes = usage.get("cache_creation_tokens", 0)
    inputs = usage.get("input_tokens")
    outputs = usage.get("output_tokens")
    if any(not isinstance(n, int) or n < 0 for n in (reads, writes, inputs, outputs)):
        return None
    ordinary = inputs - reads - writes
    if ordinary < 0 or inputs + outputs == 0:
        return None
    return (
        ordinary * rates["input"]
        + reads * rates["read"]
        + writes * rates.get("write_30m", rates["input"])
        + outputs * rates["output"]
    ) / 1e6
