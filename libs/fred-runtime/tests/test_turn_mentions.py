# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""The agents a user mentions with `@`, from the request to the stored turn (#3799)."""

from uuid import uuid4

from fred_core.history.history_schema import make_user_text
from fred_runtime.app.agent_app import _turn_mentions
from fred_sdk.contracts.context import MAX_MENTIONED_AGENTS, RuntimeContext

LEGAL = str(uuid4())


def test_a_dumped_runtime_context_carries_the_mentions() -> None:
    context = RuntimeContext(session_id="s-1", mentioned_agent_ids=[LEGAL])
    assert _turn_mentions(context.model_dump(mode="json")) == [LEGAL]


def test_a_turn_without_mentions_carries_none() -> None:
    assert _turn_mentions(RuntimeContext().model_dump(mode="json")) is None
    assert _turn_mentions({}) is None


def test_junk_mentions_degrade_instead_of_failing() -> None:
    for junk in ["oops", 42, {"a": 1}, [None, 3, ""]]:
        assert _turn_mentions({"mentioned_agent_ids": junk}) is None
    many = [str(uuid4()) for _ in range(MAX_MENTIONED_AGENTS + 5)]
    assert _turn_mentions({"mentioned_agent_ids": [LEGAL, LEGAL]}) == [LEGAL]
    bounded = _turn_mentions({"mentioned_agent_ids": many})
    assert bounded == many[:MAX_MENTIONED_AGENTS]
    # Bounded so the bound runtime context always validates.
    RuntimeContext(mentioned_agent_ids=bounded)


def test_the_mentions_are_stored_with_the_user_message() -> None:
    turn = make_user_text(
        "s-1", "e-1", 1, "@Legal clause 4?", mentioned_agent_ids=[LEGAL]
    )
    stored = turn.model_dump(mode="json")["metadata"]
    assert stored["mentioned_agent_ids"] == [LEGAL]
    assert make_user_text("s-1", "e-1", 1, "hi").metadata.mentioned_agent_ids is None
