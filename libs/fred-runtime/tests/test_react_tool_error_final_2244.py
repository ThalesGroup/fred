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
Regression tests for the tool-error final-response policy (issue #2244).

Why this exists:
- observed live, one 403 out of six parallel summarize calls threw away five
  successful summaries; later, a wholly-failed round (the per-turn tool-call
  cap, Deep's filesystem gate, a tool's revision request) threw away the
  model's own honest answer and showed a generic error instead.
- policy under test: the model's non-empty answer after a failure is the
  final response and streams normally; a wholly-failed round's error text is
  only the fallback when the model wrote nothing after it. Failed calls stay
  `is_error=True` on their tool rows, whose text never leaks raw content.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, AsyncIterator

import pytest
from fred_core.store import VectorSearchHit
from fred_runtime.react.react_runtime import (
    _GENERIC_TOOL_FAILURE_MESSAGE,
    _TransportBackedReActExecutor,
    _user_facing_tool_error_text,
)
from fred_sdk.contracts.context import (
    LinkPart,
    RuntimeContext,
    ToolContentBlock,
    ToolContentKind,
    ToolFailure,
    ToolFailureCode,
    ToolInvocationResult,
)
from fred_sdk.contracts.react_contract import ReActInput, ReActMessage, ReActMessageRole
from fred_sdk.contracts.runtime import (
    AssistantDeltaRuntimeEvent,
    AwaitingHumanRuntimeEvent,
    ExecutionConfig,
    FinalRuntimeEvent,
    ToolResultRuntimeEvent,
)
from langchain_core.messages import AIMessage, AIMessageChunk, ToolMessage
from weaver_fixtures import active_turn

# A tool failure with no downstream status, the shape most of these tests need.
_FAILED = ToolFailure(code=ToolFailureCode.unexpected)


class _FakePortable:
    user_id = "alice"
    space_id = "project-1"
    agent_id = "agent-1"
    session_id = "sess-1"
    team_id = "personal"
    baggage: dict[str, object] = {}


class _FakeBinding:
    portable_context = _FakePortable()
    runtime_context = RuntimeContext()


class _FakeServices:
    skills = None
    tracer = None
    metrics = None


class _FakeCompiledAgent:
    def __init__(self, events: list[object]) -> None:
        self._events = events

    async def astream(
        self,
        graph_input: object,
        *,
        config: object = None,
        stream_mode: object = None,
    ) -> AsyncIterator[object]:
        for event in self._events:
            yield event


async def _run_stream(events: list[object]) -> list[object]:
    executor = _TransportBackedReActExecutor(
        compiled_agent=_FakeCompiledAgent(events),  # type: ignore[arg-type]
        binding=_FakeBinding(),  # type: ignore[arg-type]
        services=_FakeServices(),  # type: ignore[arg-type]
        runtime_class_name="ReActRuntime",
    )
    input_model = ReActInput(
        messages=(ReActMessage(role=ReActMessageRole.USER, content="hi"),)
    )
    collected: list[object] = []
    async for event in executor.stream(input_model, ExecutionConfig()):
        collected.append(event)
    return collected


@pytest.mark.asyncio
async def test_consumption_survives_close_before_final_event() -> None:
    message = AIMessage(
        content="",
        tool_calls=[{"id": "call", "name": "probe", "args": {}}],
        usage_metadata={
            "input_tokens": 11,
            "output_tokens": 4,
            "total_tokens": 15,
            "input_token_details": {"cache_read": 3, "cache_creation": 2},
        },
    )
    executor = _TransportBackedReActExecutor(
        compiled_agent=_FakeCompiledAgent(  # type: ignore[arg-type]
            [("updates", {"agent": {"messages": [message]}})]
        ),
        binding=_FakeBinding(),  # type: ignore[arg-type]
        services=_FakeServices(),  # type: ignore[arg-type]
        runtime_class_name="ReActRuntime",
    )
    with active_turn("agent-1") as authority:
        stream = executor.stream(
            ReActInput(
                messages=(ReActMessage(role=ReActMessageRole.USER, content="hi"),)
            ),
            ExecutionConfig(),
        )
        assert isinstance(stream, AsyncGenerator)
        await anext(stream)
        await stream.aclose()
    assert authority.model_usage[
        authority.binding.inference.selection.key
    ].model_dump() == {
        "input_tokens": 11,
        "output_tokens": 4,
        "total_tokens": 15,
        "cache_read_tokens": 3,
        "cache_creation_tokens": 2,
    }


def _tool_calls_message(*call_ids: str) -> AIMessage:
    return AIMessage(
        content="",
        tool_calls=[
            {"id": call_id, "name": "summarize_document", "args": {}}
            for call_id in call_ids
        ],
    )


def _error_result(call_id: str, text: str) -> ToolMessage:
    return ToolMessage(
        content=f"Tool error:\n{text}",
        tool_call_id=call_id,
        name="summarize_document",
        artifact=ToolInvocationResult(
            tool_ref="summarize_document",
            failure=_FAILED,
            blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=text),),
        ),
    )


def _ok_result(call_id: str, text: str) -> ToolMessage:
    return ToolMessage(
        content=text,
        tool_call_id=call_id,
        name="summarize_document",
        artifact=ToolInvocationResult(
            tool_ref="summarize_document",
            blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=text),),
        ),
    )


def _raw_status_error_result(call_id: str, text: str) -> ToolMessage:
    """The shape a raised, uncaught tool exception takes today: LangGraph's
    own default `ToolNode` template, not Fred's `"Tool error:\\n"`
    convention — e.g. a built-in Workspace or MCP tool failure."""
    return ToolMessage(
        content=f"Error: {text}\n Please fix your mistakes.",
        tool_call_id=call_id,
        name="summarize_document",
        status="error",
    )


def _contradictory_result(call_id: str, text: str) -> ToolMessage:
    """`status="error"` with a present artifact whose `is_error` is `False` —
    the case a fallback-ternary classification would misclassify as success
    by never consulting `status`."""
    return ToolMessage(
        content=text,
        tool_call_id=call_id,
        name="summarize_document",
        status="error",
        artifact=ToolInvocationResult(
            tool_ref="summarize_document",
            blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=text),),
        ),
    )


def _content_divergent_error_result(
    call_id: str, safe_text: str, sensitive_content: str
) -> ToolMessage:
    """A typed `is_error=True` artifact with safe blocks, paired with a
    `content` field independently set to a different, sensitive string —
    the divergence `_resolve_runtime_provider_tool` can produce."""
    return ToolMessage(
        content=sensitive_content,
        tool_call_id=call_id,
        name="summarize_document",
        status="error",
        artifact=ToolInvocationResult(
            tool_ref="summarize_document",
            failure=_FAILED,
            blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=safe_text),),
        ),
    )


def _blocks_empty_error_result(call_id: str, real_message: str) -> ToolMessage:
    """The shape a runtime-provider tool without populated `blocks` returns
    today (ppt_filler, html_artifact, writable_document): the real message
    lives only in `content`, and the `is_error=True` artifact has no blocks."""
    return ToolMessage(
        content=real_message,
        tool_call_id=call_id,
        name="ppt_filler",
        status="error",
        artifact=ToolInvocationResult(tool_ref="ppt_filler", failure=_FAILED),
    )


def _query_tabular_documents_error_result(call_id: str) -> ToolMessage:
    detail = "Binder Error: Referenced column amount_typo not found"
    return ToolMessage(
        content=f"Error: HTTP 400: {detail}",
        tool_call_id=call_id,
        name="query_tabular_documents",
        artifact=ToolInvocationResult(
            tool_ref="query_tabular_documents",
            failure=_FAILED,
            blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=detail),),
        ),
    )


def test_typed_error_artifact_is_rendered_via_render_tool_result() -> None:
    """Trusted case: text comes from `render_tool_result(artifact)`, with only
    Fred's own presentation prefix removed — never from `message.content`."""
    artifact = ToolInvocationResult(
        tool_ref="summarize_document",
        failure=_FAILED,
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text="boom"),),
    )
    assert _user_facing_tool_error_text(artifact) == "boom"


def test_untyped_failure_without_artifact_is_the_generic_message() -> None:
    assert _user_facing_tool_error_text(None) == _GENERIC_TOOL_FAILURE_MESSAGE


def test_untyped_failure_with_non_erroring_artifact_is_the_generic_message() -> None:
    artifact = ToolInvocationResult(
        tool_ref="summarize_document",
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text="boom"),),
    )
    assert _user_facing_tool_error_text(artifact) == _GENERIC_TOOL_FAILURE_MESSAGE


def test_typed_error_artifact_with_no_blocks_falls_back_to_generic_message() -> None:
    """An empty typed failure must render a useful generic explanation."""
    artifact = ToolInvocationResult(tool_ref="ppt_filler", failure=_FAILED)
    assert _user_facing_tool_error_text(artifact) == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.parametrize("text", ["", " \n\t"])
def test_error_renderer_fills_empty_text_blocks(text: str) -> None:
    from fred_runtime.react.react_tool_rendering import render_tool_result

    artifact = ToolInvocationResult(
        tool_ref="query_tabular_documents",
        failure=_FAILED,
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=text),),
    )
    assert (
        render_tool_result(artifact) == f"Tool error:\n{_GENERIC_TOOL_FAILURE_MESSAGE}"
    )
    assert _user_facing_tool_error_text(artifact) == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.asyncio
async def test_query_tabular_documents_error_event_keeps_engine_detail_and_drops_http_wrapper() -> (
    None
):
    tool_call = AIMessage(
        content="",
        tool_calls=[
            {
                "id": "c1",
                "name": "query_tabular_documents",
                "args": {"sql": "SELECT amount_typo FROM d_sales"},
            }
        ],
    )
    events = [
        ("updates", {"agent": {"messages": [tool_call]}}),
        (
            "updates",
            {"tools": {"messages": [_query_tabular_documents_error_result("c1")]}},
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="")]}}),
    ]

    collected = await _run_stream(events)

    [tool_result] = [
        event for event in collected if isinstance(event, ToolResultRuntimeEvent)
    ]
    assert tool_result.failure is not None
    assert tool_result.content == (
        "Binder Error: Referenced column amount_typo not found"
    )
    assert "HTTP" not in tool_result.content
    assert _final(collected).content == tool_result.content


def _final(collected: list[object]) -> FinalRuntimeEvent:
    finals = [e for e in collected if isinstance(e, FinalRuntimeEvent)]
    assert len(finals) == 1
    return finals[0]


@pytest.mark.asyncio
async def test_partial_round_failure_keeps_llm_synthesis_as_final() -> None:
    """The live #2244 shape: parallel batch, the error arrives BEFORE the
    successes — one failure must not discard the successful siblings'
    synthesis."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1", "c2", "c3")]}}),
        (
            "updates",
            {
                "tools": {
                    "messages": [
                        _error_result("c1", "403 on folder id"),
                        _ok_result("c2", "summary two"),
                        _ok_result("c3", "summary three"),
                    ]
                }
            },
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="Voici la synthèse.")]}}),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "Voici la synthèse."
    # The failed call is still reported as failed in the trace — restoring the
    # synthesis must not repaint the error result as ok.
    errored = [
        e
        for e in collected
        if isinstance(e, ToolResultRuntimeEvent) and e.call_id == "c1"
    ]
    assert errored and errored[0].failure is not None


@pytest.mark.asyncio
async def test_partial_round_failure_error_after_success_keeps_synthesis() -> None:
    """Parallel results arrive in arbitrary order: an error landing AFTER a
    successful sibling must not claim the final response either."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1", "c2")]}}),
        (
            "updates",
            {
                "tools": {
                    "messages": [
                        _ok_result("c1", "summary one"),
                        _error_result("c2", "403 on folder id"),
                    ]
                }
            },
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="Voici la synthèse.")]}}),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "Voici la synthèse."


@pytest.mark.asyncio
async def test_wholly_failed_round_keeps_the_model_answer() -> None:
    """A typed error (e.g. a tool's revision request) followed by the model's
    own answer: that answer is the final response, not the tool's text."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        ("updates", {"tools": {"messages": [_error_result("c1", "403 Forbidden")]}}),
        (
            "updates",
            {"agent": {"messages": [AIMessage(content="I could not do it, sorry!")]}},
        ),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "I could not do it, sorry!"
    errored = [e for e in collected if isinstance(e, ToolResultRuntimeEvent)]
    assert errored[0].failure is not None
    assert errored[0].content == "403 Forbidden"


@pytest.mark.asyncio
async def test_wholly_failed_round_without_model_answer_surfaces_error() -> None:
    """No answer after the failure (blank text): the error text, with the
    LLM-facing "Tool error:" prefix stripped, is the final response."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        ("updates", {"tools": {"messages": [_error_result("c1", "403 Forbidden")]}}),
        ("updates", {"agent": {"messages": [AIMessage(content="  \n")]}}),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "403 Forbidden"


@pytest.mark.asyncio
async def test_wholly_failed_round_with_no_model_turn_surfaces_error() -> None:
    """The stream ends right after the failed round, with no model message
    at all: the generic error is still a clear final response."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        (
            "updates",
            {"tools": {"messages": [_raw_status_error_result("c1", "boom")]}},
        ),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.asyncio
async def test_tool_call_cap_refusal_keeps_the_model_answer() -> None:
    """ToolCallLimitMiddleware's refusal (`status="error"`, no artifact) is an
    untyped failure; the model's answer after it is the final response, and
    the refused call's row shows only the generic message."""

    refusal = ToolMessage(
        content="Tool call limit exceeded. Do not call 'build_presentation' again.",
        tool_call_id="c13",
        name="build_presentation",
        status="error",
    )
    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c13")]}}),
        ("updates", {"tools": {"messages": [refusal]}}),
        (
            "updates",
            {"agent": {"messages": [AIMessage(content="Here is the deck outline.")]}},
        ),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "Here is the deck outline."
    [row] = [e for e in collected if isinstance(e, ToolResultRuntimeEvent)]
    assert row.failure is not None
    assert row.content == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.asyncio
async def test_answer_deltas_stream_after_a_failed_round() -> None:
    """Deltas are no longer suppressed after a failure: the streamed text and
    the final content are the same answer."""

    def _chunk(text: str) -> tuple[str, tuple[AIMessageChunk, dict[str, str]]]:
        return ("messages", (AIMessageChunk(content=text), {"langgraph_node": "agent"}))

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        ("updates", {"tools": {"messages": [_error_result("c1", "needs revision")]}}),
        _chunk("Partial "),
        _chunk("answer."),
        ("updates", {"agent": {"messages": [AIMessage(content="Partial answer.")]}}),
    ]

    collected = await _run_stream(events)

    streamed = "".join(
        e.delta for e in collected if isinstance(e, AssistantDeltaRuntimeEvent)
    )
    assert streamed == "Partial answer."
    assert _final(collected).content == "Partial answer."


@pytest.mark.asyncio
async def test_error_then_recovery_in_later_round_restores_synthesis() -> None:
    """A failed round followed by a successful retry (the recovery path the
    §8.27 prompt suffix asks for) must end on the LLM's answer, not on the
    stale first-round error."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        ("updates", {"tools": {"messages": [_error_result("c1", "bad uid")]}}),
        ("updates", {"agent": {"messages": [_tool_calls_message("c2")]}}),
        ("updates", {"tools": {"messages": [_ok_result("c2", "summary")]}}),
        (
            "updates",
            {"agent": {"messages": [AIMessage(content="Here is the summary.")]}},
        ),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "Here is the summary."


@pytest.mark.asyncio
async def test_failed_tool_then_human_pause_has_no_stale_final() -> None:
    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("failed")]}}),
        (
            "updates",
            {
                "tools": {
                    "messages": [_raw_status_error_result("failed", "invalid choices")]
                }
            },
        ),
        (
            "updates",
            {
                "agent": {
                    "messages": [
                        AIMessage(
                            content="",
                            tool_calls=[
                                {
                                    "id": "question",
                                    "name": "ask_user",
                                    "args": {"question": "Choose"},
                                }
                            ],
                        )
                    ]
                }
            },
        ),
        (
            "updates",
            {
                "__interrupt__": {
                    "value": {
                        "stage": "agent_question",
                        "question": "Choose",
                        "free_text": True,
                        "occurrence_id": "question",
                    },
                    "id": "interrupt-1",
                }
            },
        ),
    ]

    collected = await _run_stream(events)

    assert any(
        isinstance(event, ToolResultRuntimeEvent)
        and event.call_id == "failed"
        and event.failure is not None
        for event in collected
    )
    assert any(
        isinstance(event, AwaitingHumanRuntimeEvent)
        and event.request.occurrence_id == "question"
        for event in collected
    )
    assert not any(isinstance(event, FinalRuntimeEvent) for event in collected)


@pytest.mark.asyncio
async def test_human_pause_preserves_prior_tool_output_and_usage() -> None:
    source = VectorSearchHit(
        uid="source-1", title="Guide", content="Evidence", score=1.0
    )
    link = LinkPart(href="https://example.test/guide", title="Guide")
    events = [
        (
            "updates",
            {
                "agent": {
                    "messages": [
                        AIMessage(
                            content="",
                            tool_calls=[
                                {
                                    "id": "search",
                                    "name": "summarize_document",
                                    "args": {},
                                }
                            ],
                            usage_metadata={
                                "input_tokens": 100,
                                "output_tokens": 20,
                                "total_tokens": 120,
                            },
                            response_metadata={"model_name": "test-model"},
                        )
                    ]
                }
            },
        ),
        (
            "updates",
            {
                "tools": {
                    "messages": [
                        ToolMessage(
                            content="Evidence",
                            tool_call_id="search",
                            name="summarize_document",
                            artifact=ToolInvocationResult(
                                tool_ref="summarize_document",
                                blocks=(
                                    ToolContentBlock(
                                        kind=ToolContentKind.TEXT, text="Evidence"
                                    ),
                                ),
                                sources=(source,),
                                ui_parts=(link,),
                            ),
                        )
                    ]
                }
            },
        ),
        (
            "updates",
            {
                "agent": {
                    "messages": [
                        AIMessage(
                            content="",
                            tool_calls=[
                                {"id": "question", "name": "ask_user", "args": {}}
                            ],
                            usage_metadata={
                                "input_tokens": 130,
                                "output_tokens": 10,
                                "total_tokens": 140,
                            },
                            response_metadata={"model_name": "test-model"},
                        )
                    ]
                }
            },
        ),
        (
            "updates",
            {
                "__interrupt__": {
                    "value": {
                        "stage": "agent_question",
                        "question": "Choose",
                        "free_text": True,
                        "occurrence_id": "question",
                    },
                    "id": "interrupt-1",
                }
            },
        ),
    ]

    collected = await _run_stream(events)
    pause = next(
        event for event in collected if isinstance(event, AwaitingHumanRuntimeEvent)
    )
    assert pause.sources == (source,)
    assert pause.ui_parts == (link,)
    assert pause.model_name == "test-model"
    assert pause.token_usage is not None
    assert pause.token_usage["total_tokens"] == 260
    assert pause.context_tokens == 130
    assert not any(isinstance(event, FinalRuntimeEvent) for event in collected)


@pytest.mark.asyncio
async def test_parallel_human_pauses_keep_each_request_without_double_counting() -> (
    None
):
    calls = AIMessage(
        content="",
        tool_calls=[{"id": "first", "name": "ask_user", "args": {}}],
        usage_metadata={"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
    )
    events: list[object] = [("updates", {"agent": {"messages": [calls]}})]
    for occurrence_id in ("first", "second"):
        events.append(
            (
                "updates",
                {
                    "__interrupt__": {
                        "value": {
                            "stage": "agent_question",
                            "question": "Choose",
                            "free_text": True,
                            "occurrence_id": occurrence_id,
                        },
                        "id": f"interrupt-{occurrence_id}",
                    }
                },
            )
        )

    collected = await _run_stream(events)
    pauses = [
        event for event in collected if isinstance(event, AwaitingHumanRuntimeEvent)
    ]
    assert [pause.request.occurrence_id for pause in pauses] == ["first", "second"]
    assert pauses[0].token_usage is not None
    assert pauses[0].token_usage["total_tokens"] == 120
    assert pauses[1].token_usage is None
    assert not any(isinstance(event, FinalRuntimeEvent) for event in collected)


@pytest.mark.asyncio
async def test_success_then_wholly_failed_round_surfaces_error() -> None:
    """A success in an EARLIER round must not shield a later wholly-failed
    round: with no answer after it, that round's error is the fallback."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        ("updates", {"tools": {"messages": [_ok_result("c1", "info")]}}),
        ("updates", {"agent": {"messages": [_tool_calls_message("c2")]}}),
        ("updates", {"tools": {"messages": [_error_result("c2", "boom")]}}),
        ("updates", {"agent": {"messages": [AIMessage(content="")]}}),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "boom"


@pytest.mark.asyncio
async def test_raw_status_error_with_no_artifact_still_surfaces_as_final() -> None:
    """The untyped shape (`status="error"`, `artifact=None`) with no model
    answer after it: its raw content must never reach either user-facing
    event — both collapse to the bounded generic message."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        (
            "updates",
            {"tools": {"messages": [_raw_status_error_result("c1", "boom")]}},
        ),
        (
            "updates",
            {"agent": {"messages": [AIMessage(content="")]}},
        ),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == _GENERIC_TOOL_FAILURE_MESSAGE
    errored = [
        e
        for e in collected
        if isinstance(e, ToolResultRuntimeEvent) and e.call_id == "c1"
    ]
    assert errored and errored[0].failure is not None
    assert errored[0].content == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.asyncio
async def test_status_error_with_non_erroring_artifact_still_classified_as_error() -> (
    None
):
    """`status="error"` with a present artifact whose `is_error` is `False`
    must still classify as an error (true OR, not a fallback ternary), and
    both user-facing events must show the generic message, not raw content."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        (
            "updates",
            {"tools": {"messages": [_contradictory_result("c1", "boom")]}},
        ),
        (
            "updates",
            {"agent": {"messages": [AIMessage(content="")]}},
        ),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == _GENERIC_TOOL_FAILURE_MESSAGE
    errored = [
        e
        for e in collected
        if isinstance(e, ToolResultRuntimeEvent) and e.call_id == "c1"
    ]
    assert errored and errored[0].failure is not None
    assert errored[0].content == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.asyncio
async def test_partial_round_raw_status_error_keeps_synthesis() -> None:
    """Partial-success semantics hold for the untyped shape too: a raw
    `status="error"` call alongside a successful typed sibling must not
    discard the LLM's synthesis."""

    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1", "c2")]}}),
        (
            "updates",
            {
                "tools": {
                    "messages": [
                        _raw_status_error_result("c1", "boom"),
                        _ok_result("c2", "summary two"),
                    ]
                }
            },
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="Voici la synthèse.")]}}),
    ]

    collected = await _run_stream(events)

    assert _final(collected).content == "Voici la synthèse."
    errored = [
        e
        for e in collected
        if isinstance(e, ToolResultRuntimeEvent) and e.call_id == "c1"
    ]
    assert errored and errored[0].failure is not None
    assert errored[0].content == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.asyncio
async def test_untyped_status_error_never_leaks_secret_or_langgraph_instruction() -> (
    None
):
    """A distinctive secret/token/path embedded in an untyped, untrusted
    failure's raw content must never reach either user-facing event — only
    the bounded generic message may."""

    secret_repr = "ValueError('sk-live-SECRET-TOKEN at /etc/shadow')"
    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        (
            "updates",
            {"tools": {"messages": [_raw_status_error_result("c1", secret_repr)]}},
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="")]}}),
    ]

    collected = await _run_stream(events)

    final = _final(collected)
    errored = [
        e
        for e in collected
        if isinstance(e, ToolResultRuntimeEvent) and e.call_id == "c1"
    ]
    assert errored and errored[0].failure is not None
    for leaked in (
        "sk-live-SECRET-TOKEN",
        "/etc/shadow",
        "ValueError",
        "Please fix your mistakes",
    ):
        assert leaked not in final.content
        assert leaked not in errored[0].content
    assert final.content == _GENERIC_TOOL_FAILURE_MESSAGE
    assert errored[0].content == _GENERIC_TOOL_FAILURE_MESSAGE


@pytest.mark.asyncio
async def test_typed_error_ignores_divergent_message_content() -> None:
    """A typed `is_error=True` artifact with safe rendered blocks must be
    shown even when `message.content` independently carries a different,
    sensitive string — the shape `_resolve_runtime_provider_tool` can produce."""

    sensitive = "sk-live-SECRET-TOKEN /etc/shadow"
    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        (
            "updates",
            {
                "tools": {
                    "messages": [
                        _content_divergent_error_result(
                            "c1", "safe Fred error text", sensitive
                        )
                    ]
                }
            },
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="")]}}),
    ]

    collected = await _run_stream(events)

    final = _final(collected)
    errored = [
        e
        for e in collected
        if isinstance(e, ToolResultRuntimeEvent) and e.call_id == "c1"
    ]
    assert errored and errored[0].failure is not None
    assert final.content == "safe Fred error text"
    assert errored[0].content == "safe Fred error text"
    assert sensitive not in final.content
    assert sensitive not in errored[0].content


@pytest.mark.asyncio
async def test_typed_error_with_empty_blocks_shows_generic_message_not_empty() -> None:
    """An is_error=True artifact with no blocks must not surface an empty
    string, and must not fall back to the real `message.content` either —
    it degrades to the bounded generic message."""

    real_message = "Could not fetch the PPT template 'X' after 3s [TimeoutError]."
    events = [
        ("updates", {"agent": {"messages": [_tool_calls_message("c1")]}}),
        (
            "updates",
            {"tools": {"messages": [_blocks_empty_error_result("c1", real_message)]}},
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="")]}}),
    ]

    collected = await _run_stream(events)

    final = _final(collected)
    errored = [
        e
        for e in collected
        if isinstance(e, ToolResultRuntimeEvent) and e.call_id == "c1"
    ]
    assert errored and errored[0].failure is not None
    assert final.content == _GENERIC_TOOL_FAILURE_MESSAGE
    assert errored[0].content == _GENERIC_TOOL_FAILURE_MESSAGE
    assert final.content != ""
    assert errored[0].content != real_message


@pytest.mark.asyncio
async def test_document_references_survive_stream_final_and_history_without_markdown() -> (
    None
):
    from unittest.mock import AsyncMock

    from fred_core.history.history_schema import ChatMessage
    from fred_runtime.app.agent_app import _write_turn_history
    from fred_sdk.contracts.context import LinkKind

    references = tuple(
        LinkPart(
            kind=LinkKind.citation,
            document_uid=uid,
            href=f"/documents/{uid}",
            title=f"{uid}.md",
            file_name=f"{uid}.md",
        )
        for uid in ("handbook", "checklist")
    )
    passages = tuple(
        VectorSearchHit(
            uid="handbook",
            title="handbook.md",
            content="Repeated wording",
            page=page,
            score=0.8,
        )
        for page in (1, 2)
    )
    artifacts = [
        ToolInvocationResult(tool_ref="search_documents", sources=passages),
        ToolInvocationResult(tool_ref="read_document", ui_parts=references),
        ToolInvocationResult(tool_ref="read_document", ui_parts=references[:1]),
        ToolInvocationResult(tool_ref="read_document", failure=_FAILED),
    ]
    inputs: list[object] = [
        (
            "updates",
            {
                "tools": {
                    "messages": [
                        ToolMessage(
                            content="Partial text"
                            if not artifact.failure
                            else "Unavailable",
                            tool_call_id=str(i),
                            name=artifact.tool_ref,
                            artifact=artifact,
                            status="error" if artifact.failure else "success",
                        )
                    ]
                }
            },
        )
        for i, artifact in enumerate(artifacts)
    ]
    inputs.append(
        (
            "updates",
            {
                "agent": {
                    "messages": [
                        AIMessage(content="Answer without Markdown references")
                    ]
                }
            },
        )
    )
    events = await _run_stream(inputs)
    tool_results = [
        event for event in events if isinstance(event, ToolResultRuntimeEvent)
    ]
    assert tool_results[1].ui_parts == references
    assert tool_results[-1].ui_parts == ()
    final = next(event for event in events if isinstance(event, FinalRuntimeEvent))
    assert final.ui_parts == references
    assert final.sources == passages
    history = AsyncMock()
    history.next_rank.return_value = 0
    await _write_turn_history(
        session_id="citations",
        user_id="alice",
        request_message=None,
        payloads=[
            event.model_dump(mode="json")
            for event in events
            if isinstance(event, (ToolResultRuntimeEvent, FinalRuntimeEvent))
        ],
        history_store=history,
    )
    saved = history.save.call_args.kwargs["messages"][-1]
    reloaded = ChatMessage.model_validate_json(saved.model_dump_json())
    assert reloaded.metadata.ui_parts == [
        reference.model_dump(mode="json") for reference in references
    ]
    assert [source.page for source in reloaded.metadata.sources] == [1, 2]
