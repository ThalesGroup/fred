# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""The conversation's one Word document exists once its owner chose a template."""

import asyncio

import pytest
from fred_capability_word_template import store as store_module
from fred_capability_word_template.capability import WordTemplateCapability
from fred_capability_word_template.store import SessionState
from fred_sdk.contracts.capability.drafts import ConversationDrafts
from port_fakes import FakeWordTemplateStore


@pytest.mark.parametrize(
    "state,reported",
    [
        (None, False),
        (SessionState(session_id="s-1", user_id="u-1"), False),
        (SessionState(session_id="s-1", user_id="u-2", template_key="t"), False),
        (SessionState(session_id="s-1", user_id="u-1", template_key="t"), True),
    ],
)
def test_reports_the_document_once_a_template_was_chosen(state, reported):
    fake = FakeWordTemplateStore()
    if state is not None:
        fake.sessions["s-1"] = state
    store_module.set_store_provider(lambda: fake)
    try:
        drafts = asyncio.run(
            WordTemplateCapability().conversation_drafts("s-1", "u-1", "a-1")
        )
    finally:
        store_module.clear_store_provider()
    assert drafts == ConversationDrafts(
        kind="word_template", refs=frozenset({"s-1"} if reported else ())
    )
