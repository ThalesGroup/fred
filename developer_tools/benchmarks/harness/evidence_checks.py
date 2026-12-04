"""Field-level checks for tasks that ask for a single JSON object."""

import json
import re


def check_fields(answer: str, expected: dict) -> dict[str, bool]:
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", answer.strip(), re.I | re.S)

    def unique_fields(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("Duplicate answer field")
        return result

    try:
        actual = json.loads(
            fenced[1] if fenced else answer, object_pairs_hook=unique_fields
        )
    except ValueError:
        actual = None
    if not isinstance(actual, dict):
        actual = {}

    def matches(value, target):
        if isinstance(target, str):
            return (
                isinstance(value, str) and value.strip().casefold() == target.casefold()
            )
        # False and zero compare equal in Python.
        return isinstance(value, bool) == isinstance(target, bool) and value == target

    return {
        "requested_fields": actual.keys() == expected.keys(),
        **{
            key: key in actual and matches(actual[key], value)
            for key, value in expected.items()
        },
    }
