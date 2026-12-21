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
RUNTIME-05 Layer 2b — model-native reasoning passthrough for ReAct streaming.

These tests exercise the load-bearing pieces:
- `support.thinking` block predicates / text extraction (permissive across shapes)
- `support.thinking.strip_reasoning_from_history` replay sanitisation (the 422 fix)
- `react_message_codec.stringify_langchain_content` skipping reasoning blocks
  (the JSON-leak-into-answer fix)
- `react_stream_adapter.decode_stream_chunk` splitting reasoning from answer text,
  including the Mistral transition frame (closing think + first text in one chunk)
- `_TransportBackedReActExecutor.stream()` emitting model_native THOUGHT_* events
  in the correct order, with reasoning never reaching the answer text
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import pytest
from fred_core.model.sse_relay import (
    RelayFrameOrigin,
    get_relay_frame_origin,
    set_relay_frame_origin,
)
from fred_runtime.react.react_message_codec import stringify_langchain_content
from fred_runtime.react.react_runtime import (
    ASSISTANT_PROGRESS_THOUGHT_TITLE,
    MAX_PREAMBLE_CHARS,
    _TransportBackedReActExecutor,
)
from fred_runtime.react.react_stream_adapter import (
    assistant_delta_from_stream_event,
    decode_stream_chunk,
)
from fred_runtime.support.thinking import (
    RECALLED_REASONING_PREFIX,
    content_to_text,
    extract_thinking_text,
    is_thinking_block,
    strip_reasoning_from_history,
    thread_reasoning_within_open_turn,
)
from fred_sdk.contracts.context import RuntimeContext
from fred_sdk.contracts.react_contract import (
    ReActInput,
    ReActMessage,
    ReActMessageRole,
)
from fred_sdk.contracts.runtime import (
    AssistantDeltaRuntimeEvent,
    ExecutionConfig,
    FinalRuntimeEvent,
    StatusRuntimeEvent,
    ThoughtDeltaEvent,
    ThoughtEndEvent,
    ThoughtStartEvent,
    ToolCallRuntimeEvent,
    ToolResultRuntimeEvent,
)
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage, ToolMessage
from langchain_core.messages.tool import ToolCall

# ---------------------------------------------------------------------------
# support.thinking — block predicates and text extraction
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "block",
    [
        {"type": "thinking", "thinking": [{"type": "text", "text": "x"}]},
        {"type": "thinking", "thinking": "x"},
        {"type": "thinking", "text": "x"},
        {"type": "reasoning", "reasoning": "x"},
    ],
)
def test_is_thinking_block_detects_reasoning_shapes(block: object) -> None:
    assert is_thinking_block(block) is True


@pytest.mark.parametrize(
    "block",
    [
        {"type": "text", "text": "hello"},
        {"text": "no type key"},
        "plain string",
        123,
    ],
)
def test_is_thinking_block_ignores_non_reasoning(block: object) -> None:
    assert is_thinking_block(block) is False


class _TextChunk:
    """Duck-typed stand-in for a provider SDK text chunk (`.text`)."""

    def __init__(self, text: str) -> None:
        self.text = text


class _ThinkChunk:
    """Duck-typed stand-in for a provider SDK reasoning chunk (Mistral ThinkChunk)."""

    type = "thinking"

    def __init__(self, thinking: object) -> None:
        self.thinking = thinking


def test_is_thinking_block_detects_sdk_object() -> None:
    assert is_thinking_block(_ThinkChunk([{"type": "text", "text": "reason"}])) is True


def test_extract_thinking_text_from_nested_list() -> None:
    block = {
        "type": "thinking",
        "thinking": [
            {"type": "text", "text": "first "},
            {"type": "text", "text": "second"},
        ],
    }
    assert extract_thinking_text(block) == "first second"


def test_extract_thinking_text_from_string_forms() -> None:
    assert extract_thinking_text({"type": "thinking", "thinking": "a"}) == "a"
    assert extract_thinking_text({"type": "reasoning", "reasoning": "b"}) == "b"
    assert extract_thinking_text({"type": "thinking", "text": "c"}) == "c"


def test_extract_thinking_text_from_sdk_object() -> None:
    chunk = _ThinkChunk([_TextChunk("deep "), _TextChunk("thought")])
    assert extract_thinking_text(chunk) == "deep thought"


# ---------------------------------------------------------------------------
# stringify_langchain_content — reasoning must not leak into the transcript
# ---------------------------------------------------------------------------


def test_stringify_skips_thinking_blocks() -> None:
    content = [
        {
            "type": "thinking",
            "thinking": [{"type": "text", "text": "secret reasoning"}],
        },
        {"type": "text", "text": "Visible answer"},
    ]
    rendered = stringify_langchain_content(content)
    assert rendered == "Visible answer"
    assert "secret reasoning" not in rendered


def test_stringify_plain_text_unchanged() -> None:
    assert stringify_langchain_content("just text") == "just text"
    assert stringify_langchain_content([{"type": "text", "text": "a"}]) == "a"


def test_payloadless_blocks_leave_literal_braces_and_unknown_payloads_visible() -> None:
    unknown = {"type": "future_block", "value": "keep me"}
    content = [
        {"type": "text", "text": "Use {} to reset. "},
        {},
        {"type": "signature", "index": 0},
        {"id": "empty-delta"},
        "Literal {} stays. ",
        unknown,
    ]
    expected = f"Use {{}} to reset. Literal {{}} stays. {unknown}"
    assert content_to_text(content) == expected
    assert stringify_langchain_content(content) == expected


@pytest.mark.parametrize("split", [3, 10, 35])
def test_text_fragments_preserve_mermaid_fence_in_history_and_replay(
    split: int,
) -> None:
    diagram = '```mermaid\nflowchart TD\n    A["Reception"] --> B["Validation"]\n```'
    message = AIMessage(
        content=[
            {"type": "thinking", "thinking": "private reasoning"},
            {"type": "text", "text": diagram[:split]},
            {"type": "text", "text": diagram[split:]},
        ]
    )
    assert stringify_langchain_content(message.content) == diagram
    assert strip_reasoning_from_history([message])[0].content == diagram


# ---------------------------------------------------------------------------
# strip_reasoning_from_history — Layer 2c: safe replay to the model (the 422 fix)
# ---------------------------------------------------------------------------


def test_strip_reasoning_collapses_assistant_list_content() -> None:
    """The exact failure mode: a replayed assistant message with list content."""
    history = [
        HumanMessage(content="diff between Main and Swift?"),
        AIMessage(
            content=[
                {
                    "type": "thinking",
                    "thinking": [{"type": "text", "text": "let me search"}],
                },
                {"type": "text", "text": "Here is the answer."},
            ]
        ),
    ]
    sanitised = strip_reasoning_from_history(history)
    assert sanitised[1].content == "Here is the answer."
    assert isinstance(sanitised[1].content, str)


def test_strip_reasoning_handles_empty_string_list_content() -> None:
    """`content=['']` (the literal 422 payload) must collapse to ''."""
    msg = AIMessage(content=[""], tool_calls=[])
    sanitised = strip_reasoning_from_history([msg])
    assert sanitised[0].content == ""
    assert isinstance(sanitised[0].content, str)


def test_strip_reasoning_preserves_tool_calls() -> None:
    msg = AIMessage(
        content=[{"type": "thinking", "thinking": "plan"}],
        tool_calls=[{"name": "search", "args": {"q": "x"}, "id": "call-1"}],
    )
    sanitised = strip_reasoning_from_history([msg])
    result = sanitised[0]
    assert isinstance(result, AIMessage)
    assert result.content == ""
    assert len(result.tool_calls) == 1
    assert result.tool_calls[0]["name"] == "search"
    assert result.tool_calls[0]["args"] == {"q": "x"}
    assert result.tool_calls[0]["id"] == "call-1"


def test_strip_reasoning_preserves_multimodal_human_message() -> None:
    """HumanMessage image blocks (CHAT-04 base64 attachments) must NOT be collapsed."""
    image_block = {
        "type": "image_url",
        "image_url": {"url": "data:image/png;base64,AAAA"},
    }
    history = [
        HumanMessage(content=[{"type": "text", "text": "what is this?"}, image_block]),
        ToolMessage(content=[{"type": "text", "text": "tool out"}], tool_call_id="c1"),
    ]
    sanitised = strip_reasoning_from_history(history)
    # Human and tool messages are returned untouched (same object).
    assert sanitised[0] is history[0]
    assert sanitised[0].content == [
        {"type": "text", "text": "what is this?"},
        image_block,
    ]
    assert sanitised[1] is history[1]


def test_strip_reasoning_leaves_string_content_assistant_untouched() -> None:
    msg = AIMessage(content="already clean")
    sanitised = strip_reasoning_from_history([msg])
    assert sanitised[0] is msg


def test_content_to_text_matches_stringify() -> None:
    blocks = [
        {"type": "thinking", "thinking": "drop me"},
        {"type": "text", "text": "keep me"},
    ]
    assert content_to_text(blocks) == "keep me" == stringify_langchain_content(blocks)


def test_content_to_text_drops_blocks_without_text() -> None:
    blocks = [
        "build_presentation",
        {"type": "reference", "reference_ids": []},
        {"type": "text", "text": '{"slides": []}'},
    ]
    assert content_to_text(blocks) == 'build_presentation{"slides": []}'


def test_content_to_text_renders_refusal_and_keeps_unknown_blocks() -> None:
    unknown = {"type": "metadata", "value": "keep me"}
    blocks = [
        {"type": "refusal", "refusal": "I cannot help with that."},
        {"type": "tool_use", "id": "call-1", "name": "ls", "input": {}},
        unknown,
    ]
    assert content_to_text(blocks) == "I cannot help with that." + str(unknown)


# ---------------------------------------------------------------------------
# decode_stream_chunk — split reasoning fragments from answer text
# ---------------------------------------------------------------------------


def _messages_frame(chunk: AIMessageChunk) -> tuple[AIMessageChunk, dict[str, str]]:
    """A `(chunk, metadata)` pair as produced by stream_mode='messages'."""
    return (chunk, {"langgraph_node": "agent"})


def test_decode_thinking_only_frame() -> None:
    chunk = AIMessageChunk(
        content=[
            {"type": "thinking", "thinking": [{"type": "text", "text": "planning"}]}
        ]
    )
    decoded = decode_stream_chunk(_messages_frame(chunk))
    assert decoded.thought_fragments == ("planning",)
    assert decoded.text is None


def test_decode_transition_frame_has_both() -> None:
    """The Mistral transition frame carries closing reasoning AND first text."""
    chunk = AIMessageChunk(
        content=[
            {"type": "thinking", "thinking": [{"type": "text", "text": "last bit"}]},
            {"type": "text", "text": "Hello"},
        ]
    )
    decoded = decode_stream_chunk(_messages_frame(chunk))
    assert decoded.thought_fragments == ("last bit",)
    assert decoded.text == "Hello"


def test_decode_excludes_encrypted_thinking_and_native_function_payloads() -> None:
    chunk = AIMessageChunk(
        content=[
            {
                "type": "redacted_thinking",
                "data": "encrypted-fragment",
                "text": "hidden",
            },
            {"type": "function_call", "arguments": '{"query":"internal"}'},
            {"type": "text", "text": "I will read the document."},
        ]
    )
    decoded = decode_stream_chunk(_messages_frame(chunk))
    assert decoded.thought_fragments == ()
    assert decoded.text == "I will read the document."


def test_decode_text_only_frames() -> None:
    list_chunk = AIMessageChunk(content=[{"type": "text", "text": "answer"}])
    str_chunk = AIMessageChunk(content="answer")
    assert decode_stream_chunk(_messages_frame(list_chunk)).thought_fragments == ()
    assert decode_stream_chunk(_messages_frame(list_chunk)).text == "answer"
    assert decode_stream_chunk(_messages_frame(str_chunk)).text == "answer"


def test_decode_reasoning_content_top_level() -> None:
    """Some OpenAI-compatible gateways surface reasoning at the top level."""
    chunk = AIMessageChunk(
        content="", additional_kwargs={"reasoning_content": "top-level reasoning"}
    )
    decoded = decode_stream_chunk(_messages_frame(chunk))
    assert decoded.thought_fragments == ("top-level reasoning",)
    assert decoded.text is None


def test_decode_suppresses_tool_node_chunks() -> None:
    """Token chunks emitted by the tools node are never answer or reasoning."""
    tool_meta = (AIMessageChunk(content="x"), {"langgraph_node": "tools"})
    decoded = decode_stream_chunk(tool_meta)
    assert decoded.text is None
    assert decoded.thought_fragments == ()


def test_decode_suppresses_tool_call_chunks() -> None:
    tool_call_chunk = AIMessageChunk(
        content="",
        tool_call_chunks=[{"name": "ls", "args": "{}", "id": "1", "index": 0}],
    )
    decoded = decode_stream_chunk(_messages_frame(tool_call_chunk))
    assert decoded.text is None
    assert decoded.thought_fragments == ()


def test_decode_ignores_non_ai_message_chunk() -> None:
    assert decode_stream_chunk("not a chunk").text is None
    assert decode_stream_chunk(42).thought_fragments == ()


def test_assistant_delta_returns_text_only() -> None:
    thinking = AIMessageChunk(
        content=[{"type": "thinking", "thinking": [{"type": "text", "text": "r"}]}]
    )
    answer = AIMessageChunk(content="answer")
    assert assistant_delta_from_stream_event(_messages_frame(thinking)) is None
    assert assistant_delta_from_stream_event(_messages_frame(answer)) == "answer"


# ---------------------------------------------------------------------------
# stream() — end-to-end THOUGHT_* emission ordering
# ---------------------------------------------------------------------------


class _FakePortable:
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


async def _run_stream(
    events: list[object],
    *,
    model_name: str | None = None,
    available_tool_names: tuple[str, ...] = (),
) -> list[object]:
    executor = _TransportBackedReActExecutor(
        compiled_agent=_FakeCompiledAgent(events),  # type: ignore[arg-type]
        binding=_FakeBinding(),  # type: ignore[arg-type]
        services=_FakeServices(),  # type: ignore[arg-type]
        runtime_class_name="ReActRuntime",
        model_name=model_name,
        available_tool_names=available_tool_names,
    )
    input_model = ReActInput(
        messages=(ReActMessage(role=ReActMessageRole.USER, content="hi"),)
    )
    collected: list[object] = []
    async for event in executor.stream(input_model, ExecutionConfig()):
        collected.append(event)
    return collected


@pytest.mark.asyncio
async def test_preparation_is_one_transient_signal_before_each_content_round() -> None:
    events: list[object] = []
    for index, name in enumerate(("build_presentation", "create_spreadsheet")):
        call_id = f"call-{index}"
        start = AIMessageChunk(
            content="",
            tool_call_chunks=[{"name": name, "args": "", "id": call_id, "index": 0}],
        )
        fragment = AIMessageChunk(
            content="",
            tool_call_chunks=[
                {"name": None, "args": "private draft", "id": None, "index": 0}
            ],
        )
        call = AIMessage(
            content="", tool_calls=[{"id": call_id, "name": name, "args": {}}]
        )
        result = ToolMessage(content="ok", tool_call_id=call_id, name=name)
        events.extend(
            [
                _stream_frame("I'll prepare the file."),
                ("messages", _messages_frame(start)),
                ("messages", _messages_frame(fragment)),
                ("messages", _messages_frame(start)),
                ("updates", {"agent": {"messages": [call]}}),
                ("updates", {"tools": {"messages": [result]}}),
            ]
        )
    events.append(("updates", {"agent": {"messages": [AIMessage(content="Done.")]}}))
    collected = await _run_stream(
        events, available_tool_names=("build_presentation", "create_spreadsheet")
    )
    assert "private draft" not in str(collected)
    assert [
        event.status if isinstance(event, StatusRuntimeEvent) else event.tool_name
        for event in collected
        if isinstance(event, (StatusRuntimeEvent, ToolCallRuntimeEvent))
    ] == [
        "preparing_content",
        "build_presentation",
        "preparing_content",
        "create_spreadsheet",
    ]
    assert [
        event.detail for event in collected if isinstance(event, StatusRuntimeEvent)
    ] == ["PowerPoint", "Excel"]


@pytest.mark.asyncio
async def test_preparation_follows_format_changes_without_repeating_the_same_format() -> (
    None
):
    names = (
        "build_presentation",
        "fill_ppt_template",
        "write_document",
        "edit_document",
        "render_html_artifact",
        "create_technical_diagram",
    )
    events: list[object] = []
    for index, name in enumerate(names):
        chunk = AIMessageChunk(
            content="",
            tool_call_chunks=[
                {"name": name, "args": "", "id": f"tool-{index}", "index": index}
            ],
        )
        events.append(("messages", _messages_frame(chunk)))
    collected = await _run_stream(events, available_tool_names=names)
    assert [
        event.detail for event in collected if isinstance(event, StatusRuntimeEvent)
    ] == ["PowerPoint", "Word", "HTML", "diagram"]


@pytest.mark.asyncio
async def test_preparation_ignores_unavailable_tools_reads_and_private_streams() -> (
    None
):
    def chunk(name: str) -> AIMessageChunk:
        return AIMessageChunk(
            content="",
            tool_call_chunks=[{"name": name, "args": "", "id": "id", "index": 0}],
        )

    creation = chunk("write_document")
    collected = await _run_stream(
        [
            ("messages", _messages_frame(chunk("read_document"))),
            ("messages", _messages_frame(chunk("build_presentation"))),
            ("messages", (creation, {"langgraph_node": "tools"})),
            ("messages", (creation, {"lc_source": "summarization"})),
            (("child",), "messages", _messages_frame(creation)),
            ("updates", {"agent": {"messages": [AIMessage(content="Done.")]}}),
        ],
        available_tool_names=("write_document", "read_document"),
    )
    assert not any(isinstance(event, StatusRuntimeEvent) for event in collected)


@pytest.mark.asyncio
async def test_stream_promotes_mistral_reasoning_to_thought_events() -> None:
    final_message = AIMessage(
        content=[
            {
                "type": "thinking",
                "thinking": [{"type": "text", "text": "Plan: use no tools. Done."}],
            },
            {"type": "text", "text": "Hello world"},
        ]
    )
    frames = [
        _stream_frame(
            [{"type": "thinking", "thinking": [{"type": "text", "text": "Plan: "}]}]
        ),
        _stream_frame(
            [
                {
                    "type": "thinking",
                    "thinking": [{"type": "text", "text": "use no tools."}],
                }
            ]
        ),
        # transition frame: closing reasoning + first answer text together
        _stream_frame(
            [
                {"type": "thinking", "thinking": [{"type": "text", "text": " Done."}]},
                {"type": "text", "text": "Hello "},
            ]
        ),
        _stream_frame("world"),
    ]
    origins = [RelayFrameOrigin("attempt", index, 100 + index) for index in range(4)]
    for frame, origin in zip(frames, origins, strict=True):
        set_relay_frame_origin(frame[1][0], origin)

    collected = await _run_stream(
        [*frames, ("updates", {"agent": {"messages": [final_message]}})]
    )

    starts = [e for e in collected if isinstance(e, ThoughtStartEvent)]
    deltas = [e for e in collected if isinstance(e, ThoughtDeltaEvent)]
    ends = [e for e in collected if isinstance(e, ThoughtEndEvent)]
    answer = [e for e in collected if isinstance(e, AssistantDeltaRuntimeEvent)]
    finals = [e for e in collected if isinstance(e, FinalRuntimeEvent)]

    # Exactly one model-native reasoning block, opened and closed once.
    assert len(starts) == 1
    assert starts[0].source == "model_native"
    assert starts[0].phase == "planning"
    assert starts[0].title == "Model reasoning"
    assert len(ends) == 1
    assert ends[0].thought_id == starts[0].thought_id
    # Regression: duration_ms must be a real elapsed value, not always None.
    assert ends[0].duration_ms is not None
    assert ends[0].duration_ms >= 0

    # All reasoning fragments arrive as deltas of that block.
    assert "".join(d.delta for d in deltas) == "Plan: use no tools. Done."
    assert all(d.thought_id == starts[0].thought_id for d in deltas)
    assert [get_relay_frame_origin(delta) for delta in deltas] == origins[:3]

    # Answer text is clean and complete; reasoning never leaks into it.
    assistant_text = "".join(a.delta for a in answer)
    assert assistant_text == "Hello world"
    assert "Plan:" not in assistant_text
    assert "thinking" not in assistant_text
    assert [get_relay_frame_origin(delta) for delta in answer] == origins[2:]
    assert all("relay" not in delta.model_dump_json() for delta in (*deltas, *answer))

    # Final answer is the clean text, with the reasoning block stripped.
    assert len(finals) == 1
    assert finals[0].content == "Hello world"
    assert "Plan:" not in finals[0].content

    # The reasoning block must close before the first answer delta.
    first_answer_idx = collected.index(answer[0])
    end_idx = collected.index(ends[0])
    assert end_idx < first_answer_idx


@pytest.mark.asyncio
async def test_stream_reports_real_duration_ms_for_tool_use_thought() -> None:
    """
    Regression: `ThoughtEndEvent.duration_ms` must be a real elapsed value, not
    always `None`.

    Why this exists:
    - before this fix, every THOUGHT_END emitted by the ReAct executor left
      `duration_ms` unset, so the frontend could never show how long a tool
      call actually took (spotted live while reviewing a "Calling read query"
      thought bubble with no useful detail).
    """

    tool_call = AIMessage(
        content="",
        tool_calls=[{"id": "call-1", "name": "read_query", "args": {}}],
    )
    tool_result = ToolMessage(content="ok", tool_call_id="call-1", name="read_query")
    final_message = AIMessage(content="done")

    events = [
        ("updates", {"agent": {"messages": [tool_call]}}),
        ("updates", {"tools": {"messages": [tool_result]}}),
        ("updates", {"agent": {"messages": [final_message]}}),
    ]

    collected = await _run_stream(events)

    ends = [e for e in collected if isinstance(e, ThoughtEndEvent)]
    assert len(ends) == 1
    assert ends[0].conclusion == "Done"
    assert ends[0].duration_ms is not None
    assert ends[0].duration_ms >= 0


@pytest.mark.asyncio
async def test_stream_closes_the_reasoning_block_at_each_tool_round() -> None:
    """
    Reasoning must be cut into one block per ReAct round, not one per turn.

    A block that stays open across tool calls swallows every later round's
    reasoning, so it carries the rank of the turn's very first fragment and the
    UI can only ever draw it above the tools — the chronology of "reasoned,
    called a tool, reasoned again" is lost at the source.
    """

    tool_call = AIMessage(
        content="",
        tool_calls=[{"id": "call-1", "name": "read_query", "args": {}}],
    )
    tool_result = ToolMessage(content="ok", tool_call_id="call-1", name="read_query")
    final_message = AIMessage(content="done")

    events = [
        _stream_frame(
            [{"type": "thinking", "thinking": [{"type": "text", "text": "first"}]}]
        ),
        ("updates", {"agent": {"messages": [tool_call]}}),
        ("updates", {"tools": {"messages": [tool_result]}}),
        _stream_frame(
            [{"type": "thinking", "thinking": [{"type": "text", "text": "second"}]}]
        ),
        _stream_frame("done"),
        ("updates", {"agent": {"messages": [final_message]}}),
    ]

    collected = await _run_stream(events)

    native_starts = [
        e
        for e in collected
        if isinstance(e, ThoughtStartEvent) and e.source == "model_native"
    ]
    # Two rounds of reasoning, so two distinct blocks — not one spanning both.
    assert len(native_starts) == 2
    assert native_starts[0].thought_id != native_starts[1].thought_id

    # Each round's fragments belong to that round's own block.
    deltas_by_block: dict[str, str] = {}
    for event in collected:
        if isinstance(event, ThoughtDeltaEvent):
            deltas_by_block[event.thought_id] = (
                deltas_by_block.get(event.thought_id, "") + event.delta
            )
    assert deltas_by_block[native_starts[0].thought_id] == "first"
    assert deltas_by_block[native_starts[1].thought_id] == "second"

    # Ordering is what the UI reads: the first block closes BEFORE the tool call,
    # and the second opens only AFTER the tool result.
    kinds = [type(e) for e in collected]
    first_end = next(
        i
        for i, e in enumerate(collected)
        if isinstance(e, ThoughtEndEvent)
        and e.thought_id == native_starts[0].thought_id
    )
    tool_call_idx = kinds.index(ToolCallRuntimeEvent)
    tool_result_idx = kinds.index(ToolResultRuntimeEvent)
    second_start = collected.index(native_starts[1])
    assert first_end < tool_call_idx
    assert tool_result_idx < second_start

    # Both blocks are closed by the end of the turn — neither spins forever.
    closed_ids = {e.thought_id for e in collected if isinstance(e, ThoughtEndEvent)}
    assert {s.thought_id for s in native_starts} <= closed_ids


@pytest.mark.asyncio
async def test_stream_distinguishes_confirmed_progress_from_native_reasoning() -> None:
    """Only assistant prose in a completed tool round is user-facing progress."""

    tool_call = AIMessage(
        content="", tool_calls=[{"id": "call-1", "name": "read_query", "args": {}}]
    )
    tool_result = ToolMessage(content="ok", tool_call_id="call-1", name="read_query")

    second_call = AIMessage(
        content="", tool_calls=[{"id": "call-2", "name": "read_query", "args": {}}]
    )
    second_result = ToolMessage(content="ok", tool_call_id="call-2", name="read_query")
    events = [
        _stream_frame(
            [
                {
                    "type": "thinking",
                    "thinking": [{"type": "text", "text": "Plan the lookup."}],
                }
            ]
        ),
        _stream_frame("I will query "),
        _stream_frame("the parts table."),
        ("updates", {"agent": {"messages": [tool_call]}}),
        ("updates", {"tools": {"messages": [tool_result]}}),
        _stream_frame("I found the parts. I will check their prices."),
        ("updates", {"agent": {"messages": [second_call]}}),
        ("updates", {"tools": {"messages": [second_result]}}),
        _stream_frame("Here is the result."),
        (
            "updates",
            {"agent": {"messages": [AIMessage(content="Here is the result.")]}},
        ),
    ]

    collected = await _run_stream(events)
    starts = [
        e
        for e in collected
        if isinstance(e, ThoughtStartEvent) and e.source == "model_native"
    ]
    assert [start.title for start in starts] == [
        "Model reasoning",
        ASSISTANT_PROGRESS_THOUGHT_TITLE,
        ASSISTANT_PROGRESS_THOUGHT_TITLE,
    ]
    calls = [e for e in collected if isinstance(e, ToolCallRuntimeEvent)]
    for start, call, content in zip(
        starts[1:],
        calls,
        (
            "I will query the parts table.",
            "I found the parts. I will check their prices.",
        ),
        strict=True,
    ):
        deltas = [
            e.delta
            for e in collected
            if isinstance(e, ThoughtDeltaEvent) and e.thought_id == start.thought_id
        ]
        end = next(
            e
            for e in collected
            if isinstance(e, ThoughtEndEvent) and e.thought_id == start.thought_id
        )
        assert "".join(deltas) == content
        assert collected.index(start) < collected.index(end) < collected.index(call)
    assert starts[1].thought_id != starts[2].thought_id
    assert [e.content for e in collected if isinstance(e, FinalRuntimeEvent)] == [
        "Here is the result."
    ]


@pytest.mark.parametrize("streamed_prefix", ["", "I found the document. "])
@pytest.mark.asyncio
async def test_stream_preserves_completed_native_tool_preamble(
    streamed_prefix: str,
) -> None:
    prose = "I found the document. I will check its source."
    tool_call: ToolCall = {"id": "call-1", "name": "read_query", "args": {}}
    completed = AIMessage(content=prose, tool_calls=[tool_call])
    coalesced = AIMessageChunk(
        content=prose.removeprefix(streamed_prefix), tool_calls=[tool_call]
    )
    frames = [_stream_frame(streamed_prefix)] if streamed_prefix else []
    events = [
        *frames,
        ("messages", (coalesced, {"langgraph_node": "agent"})),
        ("updates", {"agent": {"messages": [completed]}}),
        (
            "updates",
            {
                "tools": {
                    "messages": [
                        ToolMessage(
                            content="ok", tool_call_id="call-1", name="read_query"
                        )
                    ]
                }
            },
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="Done.")]}}),
    ]
    collected = await _run_stream(events)
    progress = next(
        e
        for e in collected
        if isinstance(e, ThoughtStartEvent)
        and e.title == ASSISTANT_PROGRESS_THOUGHT_TITLE
    )
    assert [
        e.delta
        for e in collected
        if isinstance(e, ThoughtDeltaEvent) and e.thought_id == progress.thought_id
    ] == [prose]
    assert collected.index(progress) < next(
        index
        for index, event in enumerate(collected)
        if isinstance(event, ToolCallRuntimeEvent)
    )


@pytest.mark.parametrize("prose", ["", "I will read the table."])
@pytest.mark.asyncio
async def test_progress_excludes_responses_api_function_call_payloads(
    prose: str,
) -> None:
    native_call: ToolCall = {
        "id": "call-1",
        "name": "read_query",
        "args": {"sql": "SELECT 1"},
    }
    content: list[str | dict[Any, Any]] = [
        {
            "type": "function_call",
            "name": "read_query",
            "arguments": '{"sql":"SELECT 1"}',
            "call_id": "call-1",
            "id": "fc-1",
        },
    ]
    if prose:
        content.insert(0, {"type": "text", "text": prose})
    collected = await _run_stream(
        [
            (
                "updates",
                {
                    "agent": {
                        "messages": [
                            AIMessage(content=content, tool_calls=[native_call])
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
                                content="ok", tool_call_id="call-1", name="read_query"
                            )
                        ]
                    }
                },
            ),
            ("updates", {"agent": {"messages": [AIMessage(content="Done.")]}}),
        ]
    )
    starts = [
        e
        for e in collected
        if isinstance(e, ThoughtStartEvent)
        and e.title == ASSISTANT_PROGRESS_THOUGHT_TITLE
    ]
    assert len(starts) == int(bool(prose))
    assert [
        e.delta
        for e in collected
        if isinstance(e, ThoughtDeltaEvent)
        and any(e.thought_id == start.thought_id for start in starts)
    ] == ([prose] if prose else [])


@pytest.mark.parametrize("metadata_key", ["annotations", "citations"])
@pytest.mark.asyncio
async def test_progress_ignores_metadata_only_text_deltas(metadata_key: str) -> None:
    prose = "I found the document."
    native_call: ToolCall = {"id": "call-1", "name": "read_query", "args": {}}
    annotation: dict[object, object] = {
        "type": "text",
        "index": 0,
        metadata_key: [{"type": "file_citation", "file_id": "file-1"}],
    }
    collected = await _run_stream(
        [
            _stream_frame([{"type": "text", "text": prose, "index": 0}]),
            _stream_frame([annotation]),
            (
                "updates",
                {
                    "agent": {
                        "messages": [
                            AIMessage(
                                content=[
                                    {
                                        "type": "text",
                                        "text": prose,
                                        metadata_key: annotation[metadata_key],
                                    }
                                ],
                                tool_calls=[native_call],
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
                                content="ok", tool_call_id="call-1", name="read_query"
                            )
                        ]
                    }
                },
            ),
            ("updates", {"agent": {"messages": [AIMessage(content="Done.")]}}),
        ]
    )
    starts = [
        event
        for event in collected
        if isinstance(event, ThoughtStartEvent)
        and event.title == ASSISTANT_PROGRESS_THOUGHT_TITLE
    ]
    assert len(starts) == 1
    assert [
        event.delta
        for event in collected
        if isinstance(event, ThoughtDeltaEvent)
        and event.thought_id == starts[0].thought_id
    ] == [prose]
    assert [
        event.delta
        for event in collected
        if isinstance(event, AssistantDeltaRuntimeEvent)
    ] == [prose]


@pytest.mark.asyncio
async def test_internal_summary_stream_does_not_become_progress() -> None:
    prose = "I will read the table."
    summary = "Internal compacted context. " * 100
    native_call: ToolCall = {"id": "call-1", "name": "read_query", "args": {}}
    collected = await _run_stream(
        [
            (
                "messages",
                (
                    AIMessageChunk(content=summary),
                    {"langgraph_node": "model", "lc_source": "summarization"},
                ),
            ),
            _stream_frame(prose),
            (
                "updates",
                {
                    "agent": {
                        "messages": [AIMessage(content="", tool_calls=[native_call])]
                    }
                },
            ),
            (
                "updates",
                {
                    "tools": {
                        "messages": [
                            ToolMessage(
                                content="ok", tool_call_id="call-1", name="read_query"
                            )
                        ]
                    }
                },
            ),
            ("updates", {"agent": {"messages": [AIMessage(content="Done.")]}}),
        ]
    )
    starts = [
        event
        for event in collected
        if isinstance(event, ThoughtStartEvent)
        and event.title == ASSISTANT_PROGRESS_THOUGHT_TITLE
    ]
    assert len(starts) == 1
    assert [
        event.delta
        for event in collected
        if isinstance(event, ThoughtDeltaEvent)
        and event.thought_id == starts[0].thought_id
    ] == [prose]
    assert [
        event.delta
        for event in collected
        if isinstance(event, AssistantDeltaRuntimeEvent)
    ] == [prose]


@pytest.mark.asyncio
async def test_native_reasoning_with_mistral_call_marker_stays_out_of_progress() -> (
    None
):
    prose = "I will inspect. "
    content: list[str | dict[Any, Any]] = [
        {"type": "reasoning", "reasoning": "Native thought."},
        {"type": "text", "text": prose + "ls"},
        {"type": "reference", "reference_ids": []},
        {"type": "text", "text": '{"path":'},
    ]
    collected = await _run_stream(
        [
            _stream_frame(content),
            (
                "updates",
                {
                    "agent": {
                        "messages": [
                            AIMessage(
                                content=content,
                                tool_calls=[
                                    {
                                        "id": "call-1",
                                        "name": "ls",
                                        "args": {"path": "/"},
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
                    "tools": {
                        "messages": [
                            ToolMessage(content="ok", tool_call_id="call-1", name="ls")
                        ]
                    }
                },
            ),
            ("updates", {"agent": {"messages": [AIMessage(content="Done.")]}}),
        ],
        model_name="mistral-medium-latest",
        available_tool_names=("ls",),
    )
    starts = [
        event
        for event in collected
        if isinstance(event, ThoughtStartEvent)
        and event.title == ASSISTANT_PROGRESS_THOUGHT_TITLE
    ]
    assert len(starts) == 1
    assert [
        event.delta
        for event in collected
        if isinstance(event, ThoughtDeltaEvent)
        and event.thought_id == starts[0].thought_id
    ] == [prose]
    assert [
        event.delta
        for event in collected
        if isinstance(event, AssistantDeltaRuntimeEvent)
    ] == [prose]


@pytest.mark.asyncio
async def test_stream_drops_a_preamble_too_large_to_be_one() -> None:
    """
    A deliverable written inline is not a preamble and must not be duplicated.

    `write_document`'s instructions exist because models write the report in the
    chat instead of calling the tool; the field incident behind
    `tool_loop._tool_calls_char_len` carried 22k characters. Relocating that
    would copy — and persist — a whole document beside the editor showing it.
    """

    events = [
        _stream_frame("x" * (MAX_PREAMBLE_CHARS + 1)),
        (
            "updates",
            {
                "agent": {
                    "messages": [
                        AIMessage(
                            content="",
                            tool_calls=[
                                {"id": "c1", "name": "write_document", "args": {}}
                            ],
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
                            content="ok", tool_call_id="c1", name="write_document"
                        )
                    ]
                }
            },
        ),
        ("updates", {"agent": {"messages": [AIMessage(content="done")]}}),
    ]

    collected = await _run_stream(events)
    assert not [
        e
        for e in collected
        if isinstance(e, ThoughtStartEvent) and e.source == "model_native"
    ]


@pytest.mark.asyncio
async def test_stream_without_reasoning_emits_no_thought_events() -> None:
    final_message = AIMessage(content="plain answer")
    events = [
        _stream_frame("plain "),
        _stream_frame("answer"),
        ("updates", {"agent": {"messages": [final_message]}}),
    ]
    collected = await _run_stream(events)

    assert not [e for e in collected if isinstance(e, ThoughtStartEvent)]
    assert not [e for e in collected if isinstance(e, ThoughtDeltaEvent)]
    answer = "".join(
        e.delta for e in collected if isinstance(e, AssistantDeltaRuntimeEvent)
    )
    assert answer == "plain answer"


def _stream_frame(
    content: str | list[str | dict[object, object]],
) -> tuple[str, tuple[AIMessageChunk, dict[str, str]]]:
    """Build a `('messages', (chunk, metadata))` stream event."""
    return ("messages", (AIMessageChunk(content=content), {"langgraph_node": "agent"}))


# ---------------------------------------------------------------------------
# thread_reasoning_within_open_turn — candidate fix for reasoning drift
# ---------------------------------------------------------------------------


def _reasoning_message(text: str, answer: str | None = None) -> AIMessage:
    content: list[str | dict[Any, Any]] = [
        {"type": "thinking", "thinking": [{"type": "text", "text": text}]}
    ]
    if answer:
        content.append({"type": "text", "text": answer})
    return AIMessage(content=content)


def test_open_turn_reasoning_is_replayed_as_text() -> None:
    """
    The reasoning of the turn in progress must survive as ordinary text.

    Why this test exists:
    - this is the whole point of the function: today the model gets its own
      message back with the content emptied, which is what makes it re-derive
      the plan and re-issue the identical tool call
    - the `text` channel is the only one that survives both model clients, so
      the reasoning must land there and not in a `thinking` block
    """
    history = [
        HumanMessage(content="quel est le délai ?"),
        _reasoning_message("Je n'ai pas le rapport, je cherche."),
    ]

    threaded = thread_reasoning_within_open_turn(history)

    content = threaded[1].content
    assert isinstance(content, str)
    assert "Je n'ai pas le rapport, je cherche." in content
    assert content.startswith(RECALLED_REASONING_PREFIX)


def test_closed_turn_reasoning_is_still_stripped() -> None:
    """
    Reasoning from a turn the user already closed must NOT be replayed.

    Why this test exists:
    - it is the half of the GH #1780 fix that is easy to drop by accident, and
      dropping it costs context tokens on every later request for reasoning
      whose question has already been answered
    """
    history = [
        HumanMessage(content="première question"),
        _reasoning_message("réflexion périmée", answer="Première réponse."),
        HumanMessage(content="deuxième question"),
        _reasoning_message("réflexion en cours"),
    ]

    threaded = thread_reasoning_within_open_turn(history)

    closed = threaded[1].content
    assert isinstance(closed, str)
    assert "réflexion périmée" not in closed
    assert closed == "Première réponse."

    still_open = threaded[3].content
    assert isinstance(still_open, str)
    assert "réflexion en cours" in still_open


def test_threading_preserves_tool_calls_and_leaves_other_roles_alone() -> None:
    """
    Threading must not disturb `tool_calls`, nor any non-assistant message.

    Why this test exists:
    - the reasoning rides on an assistant message that also carries the tool
      call; losing the call while keeping the reasoning would break the loop
      outright rather than merely make it repeat itself
    - human/tool messages may hold multimodal content that must pass verbatim
    """
    tool_call = {
        "name": "knowledge_search",
        "args": {"query": "délai"},
        "id": "c1",
        "type": "tool_call",
    }
    message = _reasoning_message("je cherche")
    message = message.model_copy(update={"tool_calls": [tool_call]})
    human_blocks: list[str | dict[Any, Any]] = [
        {"type": "text", "text": "regarde"},
        {"type": "image_url"},
    ]
    history = [
        HumanMessage(content=human_blocks),
        message,
        ToolMessage(content="Article 4.2", tool_call_id="c1"),
    ]

    threaded = thread_reasoning_within_open_turn(history)

    assert threaded[0].content == human_blocks
    assert threaded[1].tool_calls == [tool_call]  # type: ignore[union-attr]
    assert "je cherche" in str(threaded[1].content)
    assert threaded[2].content == "Article 4.2"


def test_threading_is_a_no_op_without_reasoning() -> None:
    """
    A turn with no reasoning must come back byte-identical in content.

    Why this test exists:
    - the function runs on every model call, including the vast majority that
      involve no reasoning at all; it must not invent a marker out of nothing
    """
    history = [
        HumanMessage(content="salut"),
        AIMessage(content=[{"type": "text", "text": "Bonjour."}]),
    ]

    threaded = thread_reasoning_within_open_turn(history)

    assert threaded[1].content == "Bonjour."
    assert RECALLED_REASONING_PREFIX not in str(threaded[1].content)
