# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from fred_runtime.app.content_policy_explanation import content_policy_guidance


def test_confirmed_scanner_verdict_gets_sharing_guidance():
    assert content_policy_guidance("thales_data_protection") == "review_sharing"


def test_generic_provider_refusal_does_not_infer_a_data_protection_cause():
    assert content_policy_guidance(None) is None
