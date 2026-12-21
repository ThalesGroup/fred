# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""A provider quota refusal is told apart from other vision failures."""

from types import SimpleNamespace

from knowledge_flow_backend.features.vision.controller import is_rate_limited


class RateLimitError(Exception):
    pass


class _StatusError(Exception):
    def __init__(self, status: int) -> None:
        super().__init__(f"status {status}")
        self.response = SimpleNamespace(status_code=status)


def test_a_429_from_the_provider_is_a_rate_limit():
    assert is_rate_limited(RateLimitError("too many requests"))
    assert is_rate_limited(_StatusError(429))
    wrapped = RuntimeError("model failed")
    wrapped.__cause__ = _StatusError(429)
    assert is_rate_limited(wrapped)


def test_other_failures_are_not_a_rate_limit():
    assert not is_rate_limited(_StatusError(500))
    assert not is_rate_limited(ValueError("bad answer"))
