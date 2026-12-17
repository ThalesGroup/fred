"""Estimated parent stream charges, in USD per million tokens."""

# https://developers.openai.com/api/docs/models/ (GPT-6.2 Sol and Astra)
# USD per million tokens, standard short context, December 2026.
JUDGE_RATES = {
    "gpt-6.2-sol": dict(input=2, read=0.10, write_30m=2.50, write_12h=5, output=10),
    "gpt-6.2-astra": dict(input=8, read=0.40, write_30m=10, write_12h=20, output=40),
}


# https://docs.mistral.ai/inference/pricing
# Small 4 and Medium 3.5. Sol uses the same standard rates as the judge.
RATES = {
    "Small": dict(input=0.15, read=0.015, output=0.60),
    "Medium": dict(input=1.5, read=0.15, output=7.5),
    "Sol": JUDGE_RATES["gpt-6.2-sol"],
}


def standard_rates(model):
    legacy = {
        "gpt-6.2-sol": "Sol",
        "mistral-small-latest": "Small",
        "mistral-medium-latest": "Medium",
    }
    return RATES.get(legacy.get(model, model))


def cost(model, usage, *, rates=None):
    if rates is None:
        rates = standard_rates(model)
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
