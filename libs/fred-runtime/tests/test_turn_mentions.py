# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""What a user mentions with `@`, from the request to the stored turn (#3799)."""

from uuid import uuid4

from fred_core.history.history_schema import make_user_text
from fred_runtime.app.agent_app import _turn_mentions
from fred_sdk.contracts.context import MAX_MENTIONS, Mention, RuntimeContext

LEGAL = str(uuid4())
AGENT = Mention(kind="agent", id=LEGAL)


def test_a_dumped_runtime_context_carries_the_mentions() -> None:
    context = RuntimeContext(session_id="s-1", mentions=[AGENT])
    assert _turn_mentions(context.model_dump(mode="json")) == [AGENT]


def test_a_turn_without_mentions_carries_none() -> None:
    assert _turn_mentions(RuntimeContext().model_dump(mode="json")) is None
    assert _turn_mentions({}) is None


def test_junk_mentions_degrade_instead_of_failing() -> None:
    for junk in ["oops", 42, {"a": 1}, [None, 3, "", {"kind": "agent"}]]:
        assert _turn_mentions({"mentions": junk}) is None
    agent = {"kind": "agent", "id": LEGAL}
    assert _turn_mentions({"mentions": [agent, agent]}) == [AGENT]
    many = [{"kind": "agent", "id": str(uuid4())} for _ in range(MAX_MENTIONS + 5)]
    bounded = _turn_mentions({"mentions": many})
    assert bounded is not None and len(bounded) == MAX_MENTIONS
    # Bounded so the bound runtime context always validates.
    RuntimeContext(mentions=bounded)


def test_a_kind_this_runtime_does_not_know_is_kept_for_readers_to_ignore() -> None:
    later = {"kind": "wiki_page", "id": "p-1"}
    assert _turn_mentions({"mentions": [later]}) == [
        Mention(kind="wiki_page", id="p-1")
    ]


def test_the_mentions_are_stored_with_the_user_message() -> None:
    turn = make_user_text("s-1", "e-1", 1, "@Legal clause 4?", mentions=[AGENT])
    stored = turn.model_dump(mode="json")["metadata"]
    assert stored["mentions"] == [AGENT.model_dump(mode="json")]
    assert make_user_text("s-1", "e-1", 1, "hi").metadata.mentions is None


def test_occurrences_survive_context_and_history_without_counting_as_identities() -> (
    None
):
    snapshot = {
        "kind": "agent",
        "id": LEGAL,
        "occurrences": [
            {"name": "Old label" if i % 2 else "New label", "draft_offset": i * 12}
            for i in range(21)
        ],
    }
    context = RuntimeContext(mentions=[Mention.model_validate(snapshot)])
    mentions = _turn_mentions(context.model_dump(mode="json"))
    assert mentions is not None
    stored = make_user_text("s-1", "e-1", 1, "😀 @Old label", mentions=mentions)
    assert stored.model_dump(mode="json")["metadata"]["mentions"] == [snapshot]
    # Positions are opaque UTF-16 indices, never measured against Python text.
    assert mentions[0].occurrences is not None
    assert mentions[0].occurrences[0].draft_offset == 0
