# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Guidance for confirmed provider verdicts, without inferring their cause."""

from fred_core.history.history_schema import (
    ContentPolicyExplanation,
    ContentPolicyReason,
)


def content_policy_guidance(
    reason: ContentPolicyReason | None,
) -> ContentPolicyExplanation | None:
    # The scanner identifies a data-protection block, never the document or rule.
    # A model cannot add evidence to this verdict; no new inference is needed.
    return "review_sharing" if reason == "thales_data_protection" else None
