# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""
Offline unit tests for the runtime execution contract models (RUNTIME-07 rev. 2).

Tests cover:
- ActorContext, ExecutionTarget, TraceContext
- RuntimeExecuteRequest: target validation, compatibility helpers
- TurnPersistedEvent inclusion in RuntimeEvent union

There is NO ExecutionGrant: the control-plane issues no signed capability;
identity is the Keycloak JWT and authorization is a pod-side OpenFGA check.
All tests run without any external services.
"""

from __future__ import annotations

import pytest
from fred_sdk.contracts.context import RuntimeContext
from fred_sdk.contracts.execution import (
    ActorContext,
    ExecutionTarget,
    RuntimeExecuteRequest,
    TraceContext,
)
from fred_sdk.contracts.runtime import (
    ExecutionInterruptedRuntimeEvent,
    HumanInputRequest,
    RuntimeEvent,
    RuntimeEventKind,
    TurnPersistedEvent,
)
from pydantic import TypeAdapter, ValidationError

# ---------------------------------------------------------------------------
# ActorContext
# ---------------------------------------------------------------------------


def test_actor_context_requires_user_id() -> None:
    with pytest.raises(Exception):
        ActorContext(user_id="")  # type: ignore[call-arg]


def test_actor_context_minimal() -> None:
    actor = ActorContext(user_id="u-1")
    assert actor.user_id == "u-1"
    assert actor.principal is None


def test_actor_context_with_principal() -> None:
    actor = ActorContext(user_id="u-1", principal="alice@example.com")
    assert actor.principal == "alice@example.com"


def test_actor_context_is_frozen() -> None:
    actor = ActorContext(user_id="u-1")
    with pytest.raises(Exception):
        actor.user_id = "u-2"  # type: ignore[misc]


# ---------------------------------------------------------------------------
# ExecutionTarget
# ---------------------------------------------------------------------------


def test_execution_target_requires_agent_instance_id() -> None:
    with pytest.raises(Exception):
        ExecutionTarget(agent_instance_id="")  # type: ignore[call-arg]


def test_execution_target_minimal() -> None:
    target = ExecutionTarget(agent_instance_id="inst-42")
    assert target.agent_instance_id == "inst-42"
    assert target.underlying_agent_ref is None


def test_execution_target_with_agent_ref() -> None:
    target = ExecutionTarget(
        agent_instance_id="inst-42",
        underlying_agent_ref="v2.sample.react",
    )
    assert target.underlying_agent_ref == "v2.sample.react"


# ---------------------------------------------------------------------------
# TraceContext
# ---------------------------------------------------------------------------


def test_trace_context_requires_request_id_and_correlation_id() -> None:
    with pytest.raises(Exception):
        TraceContext(request_id="", correlation_id="c-1")  # type: ignore[call-arg]
    with pytest.raises(Exception):
        TraceContext(request_id="r-1", correlation_id="")  # type: ignore[call-arg]


def test_trace_context_minimal() -> None:
    trace = TraceContext(request_id="r-1", correlation_id="c-1")
    assert trace.request_id == "r-1"
    assert trace.correlation_id == "c-1"
    assert trace.trace_id is None
    assert trace.session_id is None


def test_trace_context_full() -> None:
    trace = TraceContext(
        request_id="r-1",
        correlation_id="c-1",
        trace_id="t-1",
        session_id="sess-abc",
    )
    assert trace.trace_id == "t-1"
    assert trace.session_id == "sess-abc"


# ---------------------------------------------------------------------------
# RuntimeExecuteRequest — construction and validation
# ---------------------------------------------------------------------------


def test_request_requires_exactly_one_target() -> None:
    # Both set → error
    with pytest.raises(ValueError, match="exactly one"):
        RuntimeExecuteRequest(
            agent_id="my-agent",
            agent_instance_id="inst-42",
            input="hello",
        )


def test_request_requires_at_least_one_target() -> None:
    # Neither set → error
    with pytest.raises(ValueError, match="exactly one"):
        RuntimeExecuteRequest(input="hello")


def test_request_requires_input_when_no_resume_payload() -> None:
    with pytest.raises(ValueError, match="input is required"):
        RuntimeExecuteRequest(agent_id="my-agent", input="")


def test_request_direct_template_minimal() -> None:
    req = RuntimeExecuteRequest(agent_id="my-agent", input="hello")
    assert req.agent_id == "my-agent"
    assert req.input == "hello"
    assert req.agent_instance_id is None
    assert req.session_id is None


@pytest.mark.parametrize(
    "turn",
    [
        {"input": "bonjour"},
        {"input": "second turn", "session_id": "saved-session"},
        {
            "session_id": "saved-session",
            "resume_payload": {"choice_id": "yes"},
            "interrupt_id": "interrupt-1",
            "occurrence_id": "occurrence-1",
        },
        {
            "session_id": "saved-session",
            "interrupted_action": "continue",
            "interruption_id": "interruption-1",
        },
    ],
)
def test_managed_turns_accept_canonical_space_without_team(turn: dict) -> None:
    request = RuntimeExecuteRequest.model_validate(
        {
            "agent_instance_id": "inst-42",
            "runtime_context": {"space_id": "f0137825-89b0-4d36-bdc3-b007a9777122"},
            **turn,
        }
    )
    assert request.runtime_context is not None
    assert request.runtime_context.space_id == "f0137825-89b0-4d36-bdc3-b007a9777122"
    assert (
        RuntimeExecuteRequest.model_validate_json(request.model_dump_json()) == request
    )


@pytest.mark.parametrize(
    "runtime_context",
    [None, {}, {"team_id": "t-1"}, {"space_id": ""}, {"space_id": "   "}],
)
@pytest.mark.parametrize(
    "turn", [{"input": "hello"}, {"resume_payload": {"choice_id": "yes"}}]
)
def test_request_managed_execution_requires_nonblank_space(
    runtime_context: dict[str, str] | None,
    turn: dict,
) -> None:
    with pytest.raises(ValueError, match=r"runtime_context\.space_id is required"):
        RuntimeExecuteRequest.model_validate(
            {"agent_instance_id": "inst-42", "runtime_context": runtime_context, **turn}
        )


def test_request_schema_advertises_managed_space_and_direct_modes() -> None:
    schema = RuntimeExecuteRequest.model_json_schema()
    managed, direct = schema["oneOf"]
    assert managed["required"] == ["agent_instance_id", "runtime_context"]
    assert managed["properties"]["agent_id"] == {"type": "null"}
    space_schema = managed["properties"]["runtime_context"]
    assert space_schema["required"] == ["space_id"]
    assert space_schema["properties"]["space_id"]["pattern"] == r"\S"
    assert direct["required"] == ["agent_id"]
    assert direct["properties"]["agent_instance_id"] == {"type": "null"}


def test_request_resume_payload_allows_empty_input() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="",
        resume_payload={"approved": True},
    )
    assert req.resume_payload == {"approved": True}


# ---------------------------------------------------------------------------
# RuntimeExecuteRequest — compatibility helpers
# ---------------------------------------------------------------------------


def test_effective_user_id_from_runtime_context() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="hello",
        runtime_context=RuntimeContext(user_id="ctx-user"),
    )
    assert req.effective_user_id() == "ctx-user"


def test_effective_user_id_none_without_context() -> None:
    req = RuntimeExecuteRequest(agent_id="my-agent", input="hello")
    assert req.effective_user_id() is None


def test_effective_session_id_prefers_top_level() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="hello",
        session_id="top-level-session",
        runtime_context=RuntimeContext(session_id="ctx-session"),
    )
    assert req.effective_session_id() == "top-level-session"


def test_effective_session_id_falls_back_to_context() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="hello",
        runtime_context=RuntimeContext(session_id="ctx-session"),
    )
    assert req.effective_session_id() == "ctx-session"


def test_message_property_alias() -> None:
    req = RuntimeExecuteRequest(agent_id="my-agent", input="the input text")
    assert req.message == "the input text"


def test_to_legacy_context_merges_runtime_context_fields() -> None:
    req = RuntimeExecuteRequest(
        agent_instance_id="inst-42",
        input="hello",
        session_id="sess-abc",
        runtime_context=RuntimeContext(
            user_id="u-ctx",
            team_id="t-ctx",
            space_id="space-1",
            trace_id="trace-1",
            correlation_id="corr-1",
            language="fr",
        ),
    )
    ctx = req.to_legacy_context()
    assert ctx["session_id"] == "sess-abc"
    assert ctx["user_id"] == "u-ctx"
    assert ctx["team_id"] == "t-ctx"
    assert ctx["space_id"] == "space-1"
    assert ctx["agent_instance_id"] == "inst-42"
    assert ctx["trace_id"] == "trace-1"
    assert ctx["correlation_id"] == "corr-1"
    assert ctx["execution_action"] == "execute"
    assert ctx["language"] == "fr"


def test_to_legacy_context_resume_action() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="hello",
        session_id="sess-xyz",
        interrupt_id="int-ctx",
        resume_payload={"choice_id": "ok"},
        runtime_context=RuntimeContext(user_id="ctx-user"),
    )
    ctx = req.to_legacy_context()
    assert ctx["session_id"] == "sess-xyz"
    assert ctx["interrupt_id"] == "int-ctx"
    assert ctx["user_id"] == "ctx-user"
    assert ctx["execution_action"] == "resume"


# ---------------------------------------------------------------------------
# interrupt_id — the only resume identity (#2216)
# ---------------------------------------------------------------------------


def test_interrupt_id_defaults_to_none() -> None:
    req = RuntimeExecuteRequest(agent_id="my-agent", input="hello")
    assert req.interrupt_id is None


def test_interrupt_id_identifies_the_resumed_pause() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="",
        resume_payload={"choice_id": "ok"},
        interrupt_id="interrupt-a",
    )
    assert req.interrupt_id == "interrupt-a"


def test_a_stale_checkpoint_id_is_ignored() -> None:
    # The hand-rolled graph runtime's checkpoint_id resume is gone: every agent
    # resumes by interrupt_id. A stale client still sending the old field keeps
    # working (the request ignores unknown keys) and the value means nothing.
    req = RuntimeExecuteRequest.model_validate(
        {
            "agent_id": "my-agent",
            "input": "",
            "resume_payload": {"choice_id": "ok"},
            "checkpoint_id": "cp-1",
        }
    )
    assert "checkpoint_id" not in req.model_dump()
    assert "checkpoint_id" not in req.to_legacy_context()


def test_interrupt_id_without_resume_payload_is_rejected() -> None:
    with pytest.raises(Exception, match="interrupt_id is only valid together"):
        RuntimeExecuteRequest(
            agent_id="my-agent", input="hello", interrupt_id="interrupt-a"
        )


def test_occurrence_id_without_resume_payload_is_rejected() -> None:
    with pytest.raises(Exception, match="occurrence_id is only valid together"):
        RuntimeExecuteRequest(
            agent_id="my-agent", input="hello", occurrence_id="tool-call-1"
        )


def test_continue_needs_no_input_but_an_interruption_id() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent", interrupted_action="continue", interruption_id="i-1"
    )
    assert req.input == ""
    with pytest.raises(Exception, match="requires interruption_id"):
        RuntimeExecuteRequest(agent_id="my-agent", interrupted_action="continue")


@pytest.mark.parametrize("text", ["new instruction", " "])
def test_continue_rejects_new_input(text: str) -> None:
    with pytest.raises(ValueError, match="requires empty input"):
        RuntimeExecuteRequest(
            agent_id="my-agent",
            interrupted_action="continue",
            interruption_id="i-1",
            input=text,
        )


def test_continue_is_not_a_hitl_resume() -> None:
    with pytest.raises(Exception, match="requires interruption_id"):
        RuntimeExecuteRequest(
            agent_id="my-agent",
            interrupted_action="continue",
            interruption_id="i-1",
            resume_payload={"choice_id": "ok"},
        )


def test_interruption_id_is_only_valid_with_continue() -> None:
    with pytest.raises(Exception, match="only valid with interrupted_action"):
        RuntimeExecuteRequest(
            agent_id="my-agent",
            input="hello",
            interrupted_action="restart",
            interruption_id="i-1",
        )


def test_restart_still_needs_input() -> None:
    assert (
        RuntimeExecuteRequest(
            agent_id="my-agent", input="hello", interrupted_action="restart"
        ).interrupted_action
        == "restart"
    )
    with pytest.raises(Exception, match="input is required"):
        RuntimeExecuteRequest(agent_id="my-agent", interrupted_action="restart")


@pytest.mark.parametrize(
    "extra",
    [
        {"resume_payload": {"choice_id": "ok"}},
        {"interrupted_action": "restart"},
    ],
)
def test_pending_message_only_opens_an_ordinary_text_turn(extra: dict) -> None:
    with pytest.raises(
        ValidationError, match="pending_message_id requires an ordinary text turn"
    ):
        RuntimeExecuteRequest(
            agent_instance_id="a",
            session_id="s",
            input="first update",
            runtime_context=RuntimeContext(
                space_id="f0137825-89b0-4d36-bdc3-b007a9777122"
            ),
            pending_message_id="m1",
            **extra,
        )
    with pytest.raises(
        ValidationError, match="pending_message_id requires an ordinary text turn"
    ):
        RuntimeExecuteRequest(
            agent_instance_id="a",
            input="first update",
            runtime_context=RuntimeContext(
                space_id="f0137825-89b0-4d36-bdc3-b007a9777122"
            ),
            pending_message_id="m1",
        )
    with pytest.raises(
        ValidationError, match="pending_message_id requires an ordinary text turn"
    ):
        RuntimeExecuteRequest(
            agent_id="test.graph",
            session_id="s",
            input="first update",
            runtime_context=RuntimeContext(
                space_id="f0137825-89b0-4d36-bdc3-b007a9777122"
            ),
            pending_message_id="m1",
        )


def test_execution_interrupted_event_round_trips() -> None:
    event = ExecutionInterruptedRuntimeEvent(
        request=HumanInputRequest(stage="execution_interrupted", title="Publish"),
        interruption_id="i-1",
    )
    parsed = TypeAdapter(RuntimeEvent).validate_python(event.model_dump(mode="json"))
    assert parsed == event
    assert parsed.kind == RuntimeEventKind.EXECUTION_INTERRUPTED


def test_occurrence_id_is_carried_with_a_resume() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="",
        interrupt_id="interrupt-a",
        occurrence_id="tool-call-1",
        resume_payload={"choice_id": "proceed"},
    )

    assert req.occurrence_id == "tool-call-1"
    assert req.to_legacy_context()["occurrence_id"] == "tool-call-1"


def test_to_legacy_context_carries_interrupt_id_when_set() -> None:
    req = RuntimeExecuteRequest(
        agent_id="my-agent",
        input="",
        session_id="sess-react-v2",
        interrupt_id="interrupt-a",
        resume_payload={"choice_id": "proceed"},
        runtime_context=RuntimeContext(user_id="alice"),
    )
    ctx = req.to_legacy_context()
    assert ctx["interrupt_id"] == "interrupt-a"
    assert "checkpoint_id" not in ctx  # never populated together


def test_to_legacy_context_omits_interrupt_id_when_unset() -> None:
    req = RuntimeExecuteRequest(agent_id="my-agent", input="hello")
    ctx = req.to_legacy_context()
    assert "interrupt_id" not in ctx


# ---------------------------------------------------------------------------
# TurnPersistedEvent — included in RuntimeEvent union
# ---------------------------------------------------------------------------


def test_turn_persisted_event_construction() -> None:
    event = TurnPersistedEvent(session_id="sess-abc", sequence=99)
    assert event.session_id == "sess-abc"
    assert event.kind == RuntimeEventKind.TURN_PERSISTED
    assert event.exchange_id is None


def test_turn_persisted_event_with_exchange_id() -> None:
    event = TurnPersistedEvent(session_id="sess-abc", exchange_id="xchg-1", sequence=5)
    assert event.exchange_id == "xchg-1"


def test_turn_persisted_event_serialises_as_dict() -> None:
    event = TurnPersistedEvent(session_id="sess-abc", sequence=1)
    data = event.model_dump(mode="json")
    assert data["kind"] == "turn_persisted"
    assert data["session_id"] == "sess-abc"


def test_turn_persisted_event_discriminator_roundtrip() -> None:
    from fred_sdk.contracts.runtime import RuntimeEvent
    from pydantic import TypeAdapter

    raw = {"kind": "turn_persisted", "session_id": "sess-abc", "sequence": 0}
    ta = TypeAdapter(RuntimeEvent)
    event = ta.validate_python(raw)
    assert isinstance(event, TurnPersistedEvent)
    assert event.session_id == "sess-abc"


@pytest.mark.parametrize(
    "fields",
    [
        {"session_id": "s1:inst-1"},
        {"runtime_context": {"session_id": "s1:inst-1"}},
    ],
)
def test_a_session_id_cannot_name_another_sessions_graph_thread(
    fields: dict,
) -> None:
    # Graph threads are named "{session_id}:{agent}"; a session id holding
    # ":" would address, list and purge another session's graph thread.
    with pytest.raises(ValidationError, match="session_id"):
        RuntimeExecuteRequest.model_validate({"agent_id": "a", "input": "x", **fields})


def test_session_validation_message_does_not_echo_input() -> None:
    with pytest.raises(ValidationError) as exc:
        RuntimeExecuteRequest(
            agent_id="my-agent", input="hello", session_id="private:session"
        )
    assert "private:session" not in exc.value.errors()[0]["msg"]


def test_prompt_insertions_are_only_ordinary_managed_turns() -> None:
    from uuid import uuid4

    from fred_sdk.contracts.execution import PromptUse

    occurrence = PromptUse(prompt_id=uuid4(), occurrence_id=uuid4())
    fields = dict(
        agent_instance_id="agent",
        session_id="session",
        input="Inserted text",
        runtime_context=RuntimeContext(space_id="space"),
        prompt_uses=[occurrence],
    )
    request = RuntimeExecuteRequest.model_validate(fields)
    assert request.model_dump(mode="json")["prompt_uses"][0]["occurrence_id"] == str(
        occurrence.occurrence_id
    )
    restarted = RuntimeExecuteRequest.model_validate(
        fields | {"interrupted_action": "restart"}
    )
    assert restarted.prompt_uses == request.prompt_uses
    for invalid in [
        dict(interrupted_action="continue", interruption_id="interrupt", input=""),
        dict(resume_payload={"answer": "ok"}),
        dict(session_id=None),
        dict(prompt_uses=[occurrence] * 21),
    ]:
        with pytest.raises(ValidationError):
            RuntimeExecuteRequest.model_validate(fields | invalid)
