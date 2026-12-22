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
Executable runtime for v2 ReAct agents.

Use this file to understand how a ReAct definition is executed in Fred:
1. Convert typed input messages to LangChain messages.
2. Build the tool loop from declared `declared_tool_refs`.
3. Stream runtime events (assistant delta, tool call/result, final).

Scope of this file:
- this runtime is only for the ReAct family of agents
- graph agents use `graph_runtime.py`, which has a different execution model
- deep agents reuse most of this ReAct runtime surface, but swap the internal
  compiled-agent engine in `deep_runtime.py`

If you are debugging a ReAct agent in production, this is the first file to
open.
"""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import AsyncIterator, Collection, Sequence
from contextlib import nullcontext
from dataclasses import replace
from typing import Literal, TypedDict, cast

from fred_core.kpi import BaseKPIWriter
from fred_core.model.sse_relay import RelayFrameOrigin, set_relay_frame_origin
from fred_core.store import VectorSearchHit
from fred_sdk.contracts.builtin_tool_refs import TOOL_REF_READ_IMAGE
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    ConversationTurn,
    LinkKind,
    LinkPart,
    ToolInvocationResult,
    UiPart,
)
from fred_sdk.contracts.models import ReActAgentDefinition, ToolApprovalPolicy
from fred_sdk.contracts.react_contract import (
    ReActInput,
    ReActMessage,
    ReActMessageRole,
    ReActOutput,
    ReActToolCall,
)
from fred_sdk.contracts.runtime import (
    AgentRuntime,
    AssistantDeltaRuntimeEvent,
    AwaitingHumanRuntimeEvent,
    ExecutionConfig,
    Executor,
    FinalRuntimeEvent,
    HumanInputRequest,
    RuntimeEvent,
    RuntimeServices,
    StatusRuntimeEvent,
    SteeredUserMessageRuntimeEvent,
    ThoughtDeltaEvent,
    ThoughtEndEvent,
    ThoughtStartEvent,
    ToolCallRuntimeEvent,
    ToolResultRuntimeEvent,
    TracerPort,
)
from fred_sdk.contracts.skills import SkillsPort
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
)
from langchain_core.messages.tool import ToolMessage
from langchain_core.tools import BaseTool
from langgraph.types import Checkpointer, Command, Overwrite

from fred_runtime.app.conversation_trace import attach_capture_reference
from fred_runtime.capabilities.assembly import (
    CapabilityAgentBlock,
    collect_available_tool_names,
)
from fred_runtime.common.outbound_credentials import delegation_enabled
from fred_runtime.common.session_vision import (
    SessionImageSource,
    SessionVision,
    read_image_uid,
)
from fred_runtime.model_routing.provider import RoutedChatModelFactory
from fred_runtime.runtime_support.authority import RunStopError

# Everything imported from `react_langchain_adapter` below is SDK-bound glue.
# Read it as one boundary:
# - this file should decide when Fred invokes, streams, and emits runtime events
# - the adapter file should deal with LangChain messages, stream payload shapes,
#   and runnable config translation
from fred_runtime.runtime_support.run_scope import (
    RunScope,
    complete_cleanup,
    terminal_stop_event,
)
from fred_runtime.runtime_support.trace_payloads import (
    serialize_model_request,
    to_langfuse_usage,
)
from fred_runtime.skills.catalog import PlatformSkills, build_skills_middleware
from fred_runtime.support.reasoning_replay import with_openai_reasoning
from fred_runtime.support.thinking import content_to_text

from .middleware.tool_call_recovery import (
    MAX_TOOL_CALL_RECOVERY_CHARS,
    MAX_TOOL_CALL_RECOVERY_NAME_CHARS,
    RECOVERED_TOOL_CALL_TEXT_METADATA_KEY,
    is_mistral_model_name,
    is_tool_call_recovery_reference_block,
)
from .react_langchain_adapter import (
    CompiledReActAgent as _CompiledReActAgent,
)
from .react_langchain_adapter import (
    decode_stream_chunk as _decode_stream_chunk,
)
from .react_langchain_adapter import (
    extract_interrupt_request as _extract_interrupt_request,
)
from .react_langchain_adapter import (
    extract_messages_from_update as _extract_messages_from_update,
)
from .react_langchain_adapter import (
    extract_model_name_from_object as _extract_model_name_from_object,
)
from .react_langchain_adapter import (
    final_assistant_message as _final_assistant_message_adapter,
)
from .react_langchain_adapter import (
    from_langchain_message as _from_langchain_message_adapter,
)
from .react_langchain_adapter import (
    graph_input_from_react_input as _graph_input_adapter,
)
from .react_langchain_adapter import (
    is_internal_summary_stream as _is_internal_summary_stream,
)
from .react_langchain_adapter import (
    merge_sources as _merge_sources,
)
from .react_langchain_adapter import (
    merge_ui_parts as _merge_ui_parts,
)
from .react_langchain_adapter import (
    normalize_tool_artifact as _normalize_tool_artifact,
)
from .react_langchain_adapter import (
    runtime_metadata_from_message as _runtime_metadata_from_message,
)
from .react_langchain_adapter import (
    runtime_metadata_from_stream_event as _runtime_metadata_from_stream_event,
)
from .react_langchain_adapter import (
    split_stream_event_mode as _split_stream_event_mode,
)
from .react_langchain_adapter import (
    sum_token_usage as _sum_token_usage,
)
from .react_langchain_adapter import (
    to_runnable_config as _to_runnable_config,
)
from .react_prompting import (
    compose_system_prompt as _compose_system_prompt,
)
from .react_prompting import (
    render_prompt_template as _render_prompt_template,
)
from .react_tool_binding import (
    ReActToolBinder,
    read_image_tool_name,
)
from .react_tool_binding import (
    build_runtime_tool_prompt_suffix as _build_runtime_tool_prompt_suffix,
)
from .react_tool_binding import tabular_tools_bound as _tabular_tools_bound
from .react_tool_loop import build_tool_loop_compiled_react_agent
from .react_tool_rendering import (
    GENERIC_TOOL_FAILURE_MESSAGE as _GENERIC_TOOL_FAILURE_MESSAGE,
)
from .react_tool_rendering import render_tool_result as _render_tool_result
from .react_tool_rendering import stringify_tool_output as _stringify_content
from .react_tool_resolution import ReActRuntimeToolResolver
from .react_tool_utils import sanitize_tool_name as _sanitize_tool_name
from .react_tracing import active_agent_span

logger = logging.getLogger(__name__)

__all__ = [
    "ReActInput",
    "ReActMessage",
    "ReActMessageRole",
    "ReActOutput",
    "ReActRuntime",
    "ReActToolCall",
    "_to_runnable_config",
]


def _user_facing_tool_error_text(artifact: ToolInvocationResult | None) -> str:
    """Trust-boundary error text for a failed call — never `message.content`.
    Full rationale: RUNTIME-EXECUTION-CONTRACT.md §8.74."""

    if artifact is not None and artifact.is_error:
        rendered = _render_tool_result(artifact).removeprefix("Tool error:\n")
        if rendered:
            return rendered
    return _GENERIC_TOOL_FAILURE_MESSAGE


def _format_invocation_turns(turns: tuple[ConversationTurn, ...]) -> str:
    """Render caller-provided prior turns into a compact context block."""
    parts = []
    for turn in turns:
        speaker = f" ({turn.agent_name})" if turn.agent_name else ""
        parts.append(
            f"User: {turn.user_message}\nAssistant{speaker}: {turn.agent_response}"
        )
    return "\n\n".join(parts)


def _trace_input_payload(
    input_model: ReActInput, *, deep_graph_input: object | None = None
) -> object:
    """
    Render the turn's input for the trace-level `input` of a tracing backend.

    Deep mirrors submitted messages and skill names, without claiming that
    instructions loaded successfully. Resume submits no new messages. ReAct
    retains its canonical question or role/content list.

    Only ever called behind `tracer.captures_content` — this is content in the
    sense of `OBSERVABILITY-AND-AUDIT.md` §7.
    """

    if deep_graph_input is not None:
        update = cast(
            dict[str, object],
            deep_graph_input.update
            if isinstance(deep_graph_input, Command)
            else deep_graph_input,
        )
        pins = cast(Overwrite, update["pinned_skills"])
        submitted_messages = cast(Sequence[BaseMessage], update.get("messages", ()))
        return {
            "messages": serialize_model_request(submitted_messages),
            "pinned_skills": list(pins.value),
        }
    messages = list(input_model.messages)
    if not messages:
        return ""
    if messages[-1].role == ReActMessageRole.USER:
        return messages[-1].content
    return [
        {"role": message.role.value, "content": message.content} for message in messages
    ]


def _graph_input(
    input_model: ReActInput,
    config: ExecutionConfig,
) -> object:
    """
    Convert Fred ReAct input to the compiled-agent graph input shape.

    When ``config.invocation_turns`` is non-empty (the agent is being called
    from a team leader), a system message carrying the prior conversation
    context is injected as the first message in the thread so the model
    understands the follow-up without requiring the user to repeat themselves.
    The baked-in system prompt (applied by LangGraph's state_modifier) is
    separate and unaffected.
    """

    base = _graph_input_adapter(
        input_model,
        config,
        sanitize_tool_name=_sanitize_tool_name,
    )

    if not config.invocation_turns or config.resume_payload is not None:
        return base

    from langchain_core.messages import SystemMessage

    context_block = (
        "[Conversation context from calling agent]\n"
        + _format_invocation_turns(config.invocation_turns)
    )
    if isinstance(base, dict) and isinstance(base.get("messages"), list):
        existing: list[object] = base["messages"]  # type: ignore[assignment]
        return {"messages": [SystemMessage(content=context_block), *existing]}
    return base


#: Longest preamble kept when a round turns out to end in tool calls.
#:
#: Providers stream a turn's text before its tool-call tokens with nothing
#: declaring which is coming, so text that looks like an answer can turn out to
#: be the model talking about what it is about to do. That text is worth keeping
#: — but only while it stays a statement of intent.
#:
#: Past this, it is not a preamble: it is a deliverable written in the wrong
#: place. `write_document`'s own instructions exist because models write the
#: report inline instead of calling the tool, and the field incident behind
#: `tool_loop._tool_calls_char_len` carried 22k characters. Copying that into
#: the trace would duplicate, and persist, a whole document beside the editor
#: already showing it. Over the cap the text is dropped, as it is today.
MAX_PREAMBLE_CHARS = 1000
# Keep this title stable for history, older SDKs and the frontend.
ASSISTANT_PROGRESS_THOUGHT_TITLE = "Assistant progress"

# These tools receive the deliverable itself in their arguments.
_CONTENT_FORMATS = {
    "build_presentation": "PowerPoint",
    "fill_ppt_template": "PowerPoint",
    "create_spreadsheet": "Excel",
    "write_document": "Word",
    "edit_document": "Word",
    "render_html_artifact": "HTML",
    "create_technical_diagram": "diagram",
}


def _has_tool_call_reference(content: object) -> bool:
    return isinstance(content, list) and any(
        is_tool_call_recovery_reference_block(block) for block in content
    )


def _completed_progress_text(content: object) -> str:
    # Completed provider messages can include tool payloads alongside genuine text.
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "".join(
        item if isinstance(item, str) else item["text"]
        for item in content
        if isinstance(item, str)
        or (
            isinstance(item, dict)
            and item.get("type") in ("text", "output_text")
            and isinstance(item.get("text"), str)
        )
    )


def _confirmed_progress_preamble(
    message: AIMessage, streamed_preamble: list[str], streamed_chars: int
) -> str:
    if message.response_metadata.get(RECOVERED_TOOL_CALL_TEXT_METADATA_KEY):
        # The normalized response retains only the safe prose before the recovered call.
        preamble = content_to_text(message.content)
        return preamble if len(preamble) <= MAX_PREAMBLE_CHARS else ""
    if streamed_chars > MAX_PREAMBLE_CHARS:
        return ""
    preamble = "".join(streamed_preamble)
    if _has_tool_call_reference(message.content):
        return preamble

    # Some models deliver ordinary prose only with the completed tool call.
    completed_preamble = _completed_progress_text(message.content)
    if completed_preamble.startswith(preamble):
        return (
            completed_preamble if len(completed_preamble) <= MAX_PREAMBLE_CHARS else ""
        )
    return preamble


def _tool_thought_title(tool_name: str) -> str:
    """Return a human-readable thought title for a tool call."""
    readable = tool_name.replace("_", " ").replace("-", " ")
    return f"Calling {readable}"


def _elapsed_ms_since(started_at: float) -> int:
    """Return the whole-millisecond duration elapsed since a monotonic timestamp."""
    return int((time.monotonic() - started_at) * 1000)


async def _aclose_agent_stream(stream: AsyncIterator[object] | None) -> None:
    """Close the compiled agent's stream so in-flight parallel tool work is
    cancelled with the run. A stream never built, or already unwound by its own
    failure, closes with nothing to do, and a cleanup path must never raise over
    the outcome it is cleaning up after."""

    aclose = getattr(stream, "aclose", None)
    if aclose is None:
        return
    try:
        await aclose()
    except Exception as exc:
        # Class name only: the traceback here chains the upstream error whose
        # body must not reach the pod's logs.
        logger.debug("[V2][REACT] agent stream close failed: %s", type(exc).__name__)


class _DurabilityOptions(TypedDict, total=False):
    durability: Literal["sync"]


class _TransportBackedReActExecutor(Executor[ReActInput, ReActOutput]):
    """
    Executes one ReAct run against the compiled LangChain/LangGraph agent.

    Why this class exists:
    - the compiled LangChain/LangGraph agent returns SDK-shaped messages and stream
      updates
    - Fred needs one place that turns those updates into `RuntimeEvent` values such
      as assistant deltas, tool calls, tool results, and the final answer

    How to use:
    - build this executor from `ReActRuntime.build_executor(...)`
    - call `invoke(...)` for one-shot execution or `stream(...)` for runtime events

    Example:
    - `executor = _TransportBackedReActExecutor(...)`
    """

    def __init__(
        self,
        *,
        compiled_agent: _CompiledReActAgent,
        binding: BoundRuntimeContext,
        services: RuntimeServices,
        runtime_class_name: str,
        available_tool_names: Collection[str] = (),
        model_name: str | None = None,
        preload_selected_skill: bool = True,
        collect_subgraph_artifacts: bool = False,
    ) -> None:
        self._compiled_agent = compiled_agent
        self._binding = binding
        self._services = services
        self._available_tool_names = frozenset(
            name
            for name in available_tool_names
            if 0 < len(name) <= MAX_TOOL_CALL_RECOVERY_NAME_CHARS
        )
        self._tool_name_prefixes = frozenset(
            name[:length]
            for name in self._available_tool_names
            for length in range(1, len(name) + 1)
        )
        self._model_name = model_name
        self._preload_selected_skill = preload_selected_skill
        self._collect_subgraph_artifacts = collect_subgraph_artifacts
        # Names the actual runtime class (both ReActRuntime and DeepAgentRuntime
        # construct this same executor) so per-turn logs never say "ReActRuntime"
        # for a Deep turn.
        self._runtime_class_name = runtime_class_name

    def _content_format(self, names: tuple[str, ...]) -> str | None:
        for name in reversed(names):
            if name in self._available_tool_names and name in _CONTENT_FORMATS:
                return _CONTENT_FORMATS[name]
        return None

    def _durability_options(self) -> _DurabilityOptions:
        return (
            {"durability": "sync"}
            if self._binding.portable_context.baggage.get("steering_enabled") == "true"
            else {}
        )

    async def _input_with_skill(
        self, input_model: ReActInput, config: ExecutionConfig
    ) -> tuple[object, tuple[StatusRuntimeEvent, ...]]:
        if not self._preload_selected_skill:
            base = _graph_input(input_model, config)
            selections = self._binding.runtime_context.selected_skills
            names = (
                [s.name for s in selections] if config.resume_payload is None else []
            )
            if isinstance(base, Command):
                return replace(
                    base,
                    update={**(base.update or {}), "pinned_skills": Overwrite(names)},
                ), ()
            return {**cast(dict, base), "pinned_skills": Overwrite(names)}, ()
        from fred_runtime.skills.preload import preload_skills

        return await preload_skills(
            _graph_input(input_model, config), self._binding, self._services, config
        )

    async def invoke(
        self, input_model: ReActInput, config: ExecutionConfig
    ) -> ReActOutput:
        if delegation_enabled():
            logger.info(
                "[AGENT VERSION] *** V2 BasicReAct/%s *** handling exchange",
                self._runtime_class_name,
            )
        else:
            logger.info(
                "[AGENT VERSION] *** V2 BasicReAct/%s *** handling exchange "
                "agent_id=%s session_id=%s",
                self._runtime_class_name,
                self._binding.portable_context.agent_id or "unknown",
                self._binding.portable_context.session_id,
            )
        span = None
        span_token = None
        if self._services.tracer is not None:
            span = self._services.tracer.start_span(
                name="agent.invoke",
                context=self._binding.portable_context,
                attributes={"agent_id": self._binding.portable_context.agent_id or ""},
            )
            if self._preload_selected_skill and self._services.tracer.captures_content:
                span.set_io(input=_trace_input_payload(input_model))
            attach_capture_reference(span, root=True)
            span_token = active_agent_span.set(span)
        try:
            graph_input, _ = await self._input_with_skill(input_model, config)
            if (
                not self._preload_selected_skill
                and span is not None
                and self._services.tracer is not None
            ):
                if self._services.tracer.captures_content:
                    span.set_io(
                        input=_trace_input_payload(
                            input_model, deep_graph_input=graph_input
                        )
                    )
            result = await self._compiled_agent.ainvoke(
                graph_input,
                config=_to_runnable_config(config),
                **self._durability_options(),
            )
            transcript = tuple(
                _from_langchain_message_adapter(
                    message,
                    sanitize_tool_name=_sanitize_tool_name,
                )
                for message in result["messages"]
                if isinstance(message, BaseMessage)
                and message.additional_kwargs.get("lc_source") != "pinned_skill"
            )
            final_message = _final_assistant_message_adapter(
                result["messages"],
                sanitize_tool_name=_sanitize_tool_name,
            )
            if span is not None and self._services.tracer is not None:
                if self._services.tracer.captures_content:
                    span.set_io(output=final_message.content)
            return ReActOutput(final_message=final_message, transcript=transcript)
        finally:
            if span_token is not None:
                active_agent_span.reset(span_token)
            if span is not None:
                span.end()

    async def stream(
        self, input_model: ReActInput, config: ExecutionConfig
    ) -> AsyncIterator[RuntimeEvent]:
        if delegation_enabled():
            logger.debug(
                "[AGENT VERSION] *** V2 BasicReAct/%s stream *** exchange",
                self._runtime_class_name,
            )
        else:
            logger.debug(
                "[AGENT VERSION] *** V2 BasicReAct/%s stream *** exchange "
                "agent_id=%s session_id=%s",
                self._runtime_class_name,
                self._binding.portable_context.agent_id or "unknown",
                self._binding.portable_context.session_id,
            )
        span = None
        span_token = None
        if self._services.tracer is not None:
            span = self._services.tracer.start_span(
                name="agent.stream",
                context=self._binding.portable_context,
                attributes={"agent_id": self._binding.portable_context.agent_id or ""},
            )
            if self._preload_selected_skill and self._services.tracer.captures_content:
                span.set_io(input=_trace_input_payload(input_model))
            attach_capture_reference(span, root=True)
            span_token = active_agent_span.set(span)

        metrics = self._services.metrics
        if metrics is not None:
            portable = self._binding.portable_context
            baggage = portable.baggage
            phase_timer_ctx = metrics.timer(
                "app.phase_latency_ms",
                dims={
                    "phase": "react_stream",
                    "agent_id": portable.agent_id or "",
                    "agent_step": "react",
                    "session_id": portable.session_id,
                    "team_id": portable.team_id,
                    "agent_instance_id": baggage.get("agent_instance_id"),
                    "template_agent_id": baggage.get("template_agent_id"),
                },
            )
        else:
            phase_timer_ctx = nullcontext()

        sequence = 0
        last_assistant_message: ReActMessage | None = None
        collected_sources: tuple[VectorSearchHit, ...] = ()
        collected_ui_parts: tuple[UiPart, ...] = ()
        last_model_name: str | None = None
        # Summed across every model call in the turn (tool-deciding calls plus
        # the final answer), not the last call's usage alone — a ReAct turn
        # commonly makes several calls, and each provider's usage_metadata is
        # per-call, not cumulative (TRACE-01 follow-up: the previous
        # last-write-wins variable silently undercounted any multi-call turn).
        total_token_usage: dict[str, int] | None = None
        # Marginal context accounting (#2403), distinct from the billed total
        # above: `context_tokens` trails the most recent model call's input
        # size, so at the end of the turn it is the size of the context the
        # turn leaves behind. The chat UI diffs it against the previous turn's
        # to show what a message genuinely added, rather than the billed sum
        # which re-counts the history once per model call.
        context_tokens: int | None = None
        last_finish_reason: str | None = None
        # A wholly-failed round's error is only the fallback final response, used
        # when the model writes no answer after it; the failed rows stay marked
        # as errors. Full rationale: RUNTIME-EXECUTION-CONTRACT.md §8.115.
        last_tool_error: str | None = None
        awaiting_requests: list[HumanInputRequest] = []
        # Tracks whether the current round (the batch of tool calls requested
        # by the latest AIMessage) has produced at least one successful result.
        # Reset on every new tool-calling AIMessage; parallel results within a
        # round arrive in arbitrary order, so an error only claims the final
        # response while no sibling has succeeded, and any success revokes a
        # claim an earlier-arriving error already made.
        round_had_tool_success: bool = False
        # Maps tool call_id → thought_id so THOUGHT_END can close the block
        # opened by THOUGHT_START before the corresponding TOOL_CALL event.
        active_thought_ids: dict[str, str] = {}
        # Maps tool call_id → monotonic start time so THOUGHT_END can report a
        # real `duration_ms` instead of leaving the field permanently unset.
        active_thought_started_at: dict[str, float] = {}
        # Open model-native reasoning block (RUNTIME-05 Layer 2b). When a provider
        # streams reasoning chunks (Mistral ThinkChunk, Claude thinking), they are
        # promoted to a THOUGHT block with source="model_native", closed at the
        # next boundary — see _close_model_native_thought below.
        model_native_thought_id: str | None = None
        model_native_thought_started_at: float | None = None
        # Keep the text streamed in this round until its outcome confirms whether
        # it is a final answer or an intermediate progress update.
        round_preamble: list[str] = []
        round_preamble_chars = 0
        round_preamble_started_at: float | None = None
        preparing_format: str | None = None
        # Keep only a possible Mistral tool-name suffix, then a bounded marked
        # candidate; the completed message decides release vs recovery.
        # Full streaming contract: RUNTIME-EXECUTION-CONTRACT.md §8.84.
        recovery_probe = False
        recovery_marker_seen = False
        recovery_buffer: list[str] = []
        recovery_buffer_chars = 0

        def _assistant_delta(
            text: str, origin: RelayFrameOrigin | None = None
        ) -> AssistantDeltaRuntimeEvent | None:
            nonlocal sequence
            nonlocal round_preamble_chars, round_preamble_started_at

            if not text:
                return None
            event = AssistantDeltaRuntimeEvent(sequence=sequence, delta=text)
            if origin is not None:
                set_relay_frame_origin(event, origin)
            sequence += 1
            if round_preamble_started_at is None:
                round_preamble_started_at = time.monotonic()
            round_preamble_chars += len(text)
            if round_preamble_chars <= MAX_PREAMBLE_CHARS:
                round_preamble.append(text)
            return event

        def _reset_recovery_probe() -> None:
            nonlocal recovery_probe, recovery_marker_seen, recovery_buffer_chars

            recovery_probe = False
            recovery_marker_seen = False
            recovery_buffer.clear()
            recovery_buffer_chars = 0

        def _buffer_tool_name_suffix(text: str) -> str:
            """Return text safe to stream and retain only a possible tool name."""

            nonlocal recovery_probe, recovery_buffer_chars

            combined = "".join(recovery_buffer) + text
            max_suffix = min(
                len(combined),
                MAX_TOOL_CALL_RECOVERY_NAME_CHARS,
            )
            held_chars = 0
            for length in range(max_suffix, 0, -1):
                if combined[-length:] in self._tool_name_prefixes:
                    held_chars = length
                    break
            if held_chars:
                emitted = combined[:-held_chars]
                recovery_buffer[:] = [combined[-held_chars:]]
            else:
                emitted = combined
                recovery_buffer.clear()
            recovery_buffer_chars = held_chars
            recovery_probe = bool(held_chars)
            return emitted

        def _close_model_native_thought(
            conclusion: str | None = None,
        ) -> ThoughtEndEvent | None:
            """
            End the open model-native reasoning block, or None if none is open.

            Closed at every boundary that ends a stretch of reasoning: a round of
            tool calls, the first answer delta, the end of the stream, and the
            error path. Closing on tool calls is what lets the UI interleave
            reasoning with tool steps — one block per round, each ranked where it
            actually happened, instead of one turn-long block ranked first.
            """
            nonlocal sequence
            nonlocal model_native_thought_id, model_native_thought_started_at

            if model_native_thought_id is None:
                return None
            event = ThoughtEndEvent(
                sequence=sequence,
                thought_id=model_native_thought_id,
                conclusion=conclusion,
                duration_ms=_elapsed_ms_since(model_native_thought_started_at)
                if model_native_thought_started_at is not None
                else None,
            )
            sequence += 1
            model_native_thought_id = None
            model_native_thought_started_at = None
            return event

        def _close_pending_tool_pairs() -> list[RuntimeEvent]:
            """
            Close every pending tool call / thought pair so neither the tool-call
            row nor the thought row spins forever in the frontend. Content is
            left empty on purpose: this runs on failure paths, where the only
            text available is the failure's own.
            """
            nonlocal sequence

            events: list[RuntimeEvent] = []
            for call_id, thought_id in active_thought_ids.items():
                events.append(
                    ToolResultRuntimeEvent(
                        sequence=sequence,
                        call_id=call_id,
                        content="",
                        is_error=True,
                    )
                )
                sequence += 1
                thought_started_at = active_thought_started_at.get(call_id)
                events.append(
                    ThoughtEndEvent(
                        sequence=sequence,
                        thought_id=thought_id,
                        conclusion="Error",
                        duration_ms=_elapsed_ms_since(thought_started_at)
                        if thought_started_at is not None
                        else None,
                    )
                )
                sequence += 1
            active_thought_ids.clear()
            active_thought_started_at.clear()
            closed = _close_model_native_thought(conclusion="Error")
            if closed is not None:
                events.append(closed)
            return events

        def observe_model_call(call_usage: dict[str, int] | None) -> None:
            """
            Track the context size across the turn's model calls (#2403).

            Called once per model call, in stream order, so that when the turn
            ends `context_tokens` holds the last call's input — the context the
            turn leaves behind. A provider that reports no input count resets
            it to None rather than leaving a stale value: the UI treats None as
            "unknown" and falls back to the billed total, which is honest,
            whereas a stale anchor would silently misreport the next turn.
            """

            nonlocal context_tokens

            context_tokens = (call_usage or {}).get("input_tokens")

        # The timer hands back its dimensions so the turn can name its own
        # outcome; a pod with no metrics provider hands back nothing.
        phase_dims = phase_timer_ctx.__enter__()
        # One scope per run, carrying its recorded stop and the children started
        # under it. A nested run joins the scope already open.
        parent_scope = RunScope.current()
        owns_scope = parent_scope is None or parent_scope.closed
        run_scope_ctx = RunScope.open()
        run_scope = run_scope_ctx.__enter__()
        agent_stream: AsyncIterator[object] | None = None
        try:
            # Built here rather than above: translating the input can raise, and
            # by then the scope is open and owes the caller a close.
            graph_input, preload = await self._input_with_skill(input_model, config)
            if (
                not self._preload_selected_skill
                and span is not None
                and self._services.tracer is not None
            ):
                if self._services.tracer.captures_content:
                    span.set_io(
                        input=_trace_input_payload(
                            input_model, deep_graph_input=graph_input
                        )
                    )
            for event in preload:
                yield event.model_copy(update={"sequence": sequence})
                sequence += 1
            # A steer is promoted only after its graph state is durable.
            durability = self._durability_options()
            if self._services.skills is None and not self._collect_subgraph_artifacts:
                agent_stream = self._compiled_agent.astream(
                    graph_input,
                    config=_to_runnable_config(config),
                    stream_mode=["messages", "updates", "custom"],
                    **durability,
                )
            else:
                agent_stream = self._compiled_agent.astream(
                    graph_input,
                    config=_to_runnable_config(config),
                    stream_mode=["messages", "updates", "custom"],
                    subgraphs=True,
                    **durability,
                )
            while True:
                try:
                    raw_event = await run_scope.next_event(agent_stream)
                except StopAsyncIteration:
                    break
                mode, update = _split_stream_event_mode(raw_event)

                if mode == "custom" and (
                    isinstance(update, SteeredUserMessageRuntimeEvent)
                    or isinstance(update, StatusRuntimeEvent)
                    and update.skill_load is not None
                ):
                    yield update.model_copy(update={"sequence": sequence})
                    sequence += 1
                    continue

                if mode == "messages":
                    if _is_internal_summary_stream(update):
                        continue
                    # Token usage is deliberately not read here: "updates" mode
                    # (below) delivers the same completed AIMessage exactly
                    # once per model call and is the sole accumulation point —
                    # also reading it from these streaming chunks would double
                    # -count every call into total_token_usage.
                    model_name, _, finish_reason = _runtime_metadata_from_stream_event(
                        update
                    )
                    if model_name is not None:
                        last_model_name = model_name
                    if finish_reason is not None:
                        last_finish_reason = finish_reason
                    decoded = _decode_stream_chunk(update)
                    content_format = self._content_format(decoded.tool_call_names)
                    if content_format and content_format != preparing_format:
                        preparing_format = content_format
                        yield StatusRuntimeEvent(
                            sequence=sequence,
                            status="preparing_content",
                            detail=content_format,
                        )
                        sequence += 1
                    # Promote provider-native reasoning to a model_native THOUGHT
                    # block. The block is opened lazily on the first fragment and
                    # reused across frames until answer text closes it.
                    for fragment in decoded.thought_fragments:
                        if model_native_thought_id is None:
                            model_native_thought_id = uuid.uuid4().hex
                            model_native_thought_started_at = time.monotonic()
                            yield ThoughtStartEvent(
                                sequence=sequence,
                                thought_id=model_native_thought_id,
                                phase="planning",
                                title="Model reasoning",
                                source="model_native",
                            )
                            sequence += 1
                        thought_delta = ThoughtDeltaEvent(
                            sequence=sequence,
                            thought_id=model_native_thought_id,
                            delta=fragment,
                        )
                        if decoded.relay_origin is not None:
                            set_relay_frame_origin(thought_delta, decoded.relay_origin)
                        yield thought_delta
                        sequence += 1
                    stream_is_mistral = is_mistral_model_name(
                        model_name or last_model_name or self._model_name
                    )
                    buffered = ""
                    text_origin = None
                    if recovery_marker_seen:
                        if decoded.text:
                            recovery_buffer.append(decoded.text)
                            recovery_buffer_chars += len(decoded.text)
                        if (
                            recovery_buffer_chars
                            <= MAX_TOOL_CALL_RECOVERY_CHARS
                            + MAX_TOOL_CALL_RECOVERY_NAME_CHARS
                        ):
                            continue
                        buffered = "".join(recovery_buffer)
                        _reset_recovery_probe()
                    elif (
                        stream_is_mistral
                        and self._available_tool_names
                        and decoded.has_reference_marker
                    ):
                        buffered = _buffer_tool_name_suffix(
                            decoded.text_before_reference
                        )
                        candidate_name = "".join(recovery_buffer)
                        if candidate_name in self._available_tool_names:
                            recovery_marker_seen = True
                            if decoded.text_after_reference:
                                recovery_buffer.append(decoded.text_after_reference)
                                recovery_buffer_chars += len(
                                    decoded.text_after_reference
                                )
                            if (
                                recovery_buffer_chars
                                <= MAX_TOOL_CALL_RECOVERY_CHARS
                                + MAX_TOOL_CALL_RECOVERY_NAME_CHARS
                            ):
                                if buffered:
                                    closed = _close_model_native_thought()
                                    if closed is not None:
                                        yield closed
                                    assistant_event = _assistant_delta(buffered)
                                    if assistant_event is not None:
                                        yield assistant_event
                                continue
                            buffered += "".join(recovery_buffer)
                        else:
                            buffered += "".join(recovery_buffer)
                            buffered += decoded.text_after_reference
                        _reset_recovery_probe()
                    elif decoded.text:
                        had_buffered_text = recovery_probe
                        if stream_is_mistral and self._available_tool_names:
                            buffered = _buffer_tool_name_suffix(decoded.text)
                            if not buffered:
                                continue
                        else:
                            if recovery_probe:
                                buffered = "".join(recovery_buffer)
                                _reset_recovery_probe()
                            buffered += decoded.text
                        if not had_buffered_text:
                            text_origin = decoded.relay_origin
                    if buffered:
                        # Close the reasoning block before the first answer delta so
                        # the UI accordion ends cleanly ahead of the response.
                        closed = _close_model_native_thought()
                        if closed is not None:
                            yield closed
                        assistant_event = _assistant_delta(buffered, text_origin)
                        if assistant_event is not None:
                            yield assistant_event
                    continue

                if mode == "subgraph" and self._collect_subgraph_artifacts:
                    for message in _extract_messages_from_update(update):
                        if not isinstance(message, ToolMessage):
                            continue
                        if message.additional_kwargs.get("fred_tool_approval_rejected"):
                            continue
                        artifact = _normalize_tool_artifact(message.artifact)
                        if artifact is not None:
                            collected_sources = _merge_sources(
                                collected_sources, artifact.sources
                            )
                            child_parts = tuple(
                                part
                                for part in artifact.ui_parts
                                if not (
                                    isinstance(part, LinkPart)
                                    and part.kind == LinkKind.download
                                )
                            )
                            collected_ui_parts = _merge_ui_parts(
                                collected_ui_parts, child_parts
                            )
                        # The chat can reopen the image even when a native child inspected it.
                        uid = read_image_uid(artifact)
                        if uid is not None and message.status != "error":
                            name = message.name or TOOL_REF_READ_IMAGE
                            yield ToolCallRuntimeEvent(
                                sequence=sequence,
                                call_id=message.tool_call_id,
                                tool_name=name,
                                arguments={"document_uid": uid},
                            )
                            sequence += 1
                            yield ToolResultRuntimeEvent(
                                sequence=sequence,
                                call_id=message.tool_call_id,
                                tool_name=name,
                                content=_stringify_content(message.content),
                            )
                            sequence += 1
                    continue

                if mode != "updates":
                    continue

                interrupt_request = _extract_interrupt_request(update)
                if interrupt_request is not None:
                    awaiting_requests.append(interrupt_request)
                    continue

                for message in _extract_messages_from_update(update):
                    if isinstance(message, ToolMessage):
                        # Approval feedback is model context, not an executed tool result.
                        if message.additional_kwargs.get("fred_tool_approval_rejected"):
                            continue
                        artifact = _normalize_tool_artifact(message.artifact)
                        sources = artifact.sources if artifact is not None else ()
                        ui_parts = artifact.ui_parts if artifact is not None else ()
                        collected_sources = _merge_sources(collected_sources, sources)
                        collected_ui_parts = _merge_ui_parts(
                            collected_ui_parts, ui_parts
                        )
                        # Either signal alone means failure — mirrors
                        # ToolObservabilityMiddleware's already-correct rule.
                        status_is_error = message.status == "error"
                        artifact_is_error = artifact is not None and artifact.is_error
                        is_error = status_is_error or artifact_is_error
                        tool_result_content = (
                            _user_facing_tool_error_text(artifact)
                            if is_error
                            else _stringify_content(message.content)
                        )
                        if is_error:
                            if not round_had_tool_success:
                                last_tool_error = tool_result_content
                                # Only an answer written after this failure
                                # may replace it.
                                last_assistant_message = None
                        else:
                            round_had_tool_success = True
                            # A sibling (or later round's) call succeeded: the
                            # round is a partial failure, not a dead end.
                            last_tool_error = None
                        thought_id = active_thought_ids.pop(message.tool_call_id, None)
                        thought_started_at = active_thought_started_at.pop(
                            message.tool_call_id, None
                        )
                        tool_latency_ms = (
                            _elapsed_ms_since(thought_started_at)
                            if thought_started_at is not None
                            else None
                        )
                        yield ToolResultRuntimeEvent(
                            sequence=sequence,
                            call_id=message.tool_call_id,
                            content=tool_result_content,
                            tool_name=message.name,
                            is_error=is_error,
                            sources=sources,
                            ui_parts=ui_parts,
                            latency_ms=tool_latency_ms,
                        )
                        sequence += 1
                        if thought_id:
                            yield ThoughtEndEvent(
                                sequence=sequence,
                                thought_id=thought_id,
                                conclusion="Error" if is_error else "Done",
                                duration_ms=tool_latency_ms,
                            )
                            sequence += 1
                        continue

                    if not isinstance(message, AIMessage):
                        continue
                    preparing_format = None
                    if recovery_probe:
                        recovered = message.response_metadata.get(
                            RECOVERED_TOOL_CALL_TEXT_METADATA_KEY
                        )
                        if not recovered and not (
                            message.tool_calls
                            and _has_tool_call_reference(message.content)
                        ):
                            buffered = "".join(recovery_buffer)
                            closed = _close_model_native_thought()
                            if closed is not None:
                                yield closed
                            assistant_event = _assistant_delta(buffered)
                            if assistant_event is not None:
                                yield assistant_event
                        _reset_recovery_probe()

                    if message.tool_calls:
                        # The reasoning that led to this round is over: close its
                        # block here so the next round opens a fresh one, ranked
                        # after these tool calls. Without this the block stays open
                        # until the answer text and swallows every later round's
                        # reasoning, collapsing the whole turn into one entry.
                        closed = _close_model_native_thought()
                        if closed is not None:
                            yield closed
                        # The completed tool round confirms that the streamed prose
                        # is an intermediate update. Reuse the thought protocol and
                        # reserved title so existing clients still retain the text.
                        preamble = _confirmed_progress_preamble(
                            message, round_preamble, round_preamble_chars
                        )
                        if preamble:
                            preamble_id = uuid.uuid4().hex
                            yield ThoughtStartEvent(
                                sequence=sequence,
                                thought_id=preamble_id,
                                phase="planning",
                                title=ASSISTANT_PROGRESS_THOUGHT_TITLE,
                                source="model_native",
                            )
                            sequence += 1
                            yield ThoughtDeltaEvent(
                                sequence=sequence,
                                thought_id=preamble_id,
                                delta=preamble,
                            )
                            sequence += 1
                            yield ThoughtEndEvent(
                                sequence=sequence,
                                thought_id=preamble_id,
                                duration_ms=_elapsed_ms_since(round_preamble_started_at)
                                if round_preamble_started_at is not None
                                else None,
                            )
                            sequence += 1
                        round_preamble = []
                        round_preamble_chars = 0
                        round_preamble_started_at = None
                        # A new round of tool calls begins: its outcome is
                        # judged on its own results. A prior round's error
                        # stays claimed (sticky) until one of THIS round's
                        # calls succeeds — success anywhere hands the final
                        # response back to the LLM's synthesis.
                        round_had_tool_success = False
                        # Bill the requesting model response once, even when it
                        # requests several tools.
                        tool_model_name, tool_call_token_usage, _ = (
                            _runtime_metadata_from_message(message)
                        )
                        if tool_model_name is not None:
                            last_model_name = tool_model_name
                        total_token_usage = _sum_token_usage(
                            total_token_usage, tool_call_token_usage
                        )
                        observe_model_call(tool_call_token_usage)
                        for tool_call in message.tool_calls:
                            name = str(tool_call.get("name") or "")
                            call_id = str(tool_call.get("id") or "")
                            thought_id = uuid.uuid4().hex
                            active_thought_ids[call_id] = thought_id
                            active_thought_started_at[call_id] = time.monotonic()
                            yield ThoughtStartEvent(
                                sequence=sequence,
                                thought_id=thought_id,
                                phase="tool_use",
                                title=_tool_thought_title(name),
                            )
                            sequence += 1
                            yield ToolCallRuntimeEvent(
                                sequence=sequence,
                                tool_name=name,
                                call_id=call_id,
                                arguments=cast(
                                    dict[str, object], tool_call.get("args") or {}
                                ),
                            )
                            sequence += 1
                        continue

                    model_name, token_usage, finish_reason = (
                        _runtime_metadata_from_message(message)
                    )
                    if model_name is not None:
                        last_model_name = model_name
                    total_token_usage = _sum_token_usage(total_token_usage, token_usage)
                    observe_model_call(token_usage)
                    if finish_reason is not None:
                        last_finish_reason = finish_reason
                    last_assistant_message = _from_langchain_message_adapter(
                        message,
                        sanitize_tool_name=_sanitize_tool_name,
                    )

            # Close a model-native reasoning block that never saw answer text
            # (e.g. the answer arrived via an updates AIMessage, not a delta).
            closed = _close_model_native_thought()
            if closed is not None:
                yield closed

            if awaiting_requests:
                for index, request in enumerate(awaiting_requests):
                    yield AwaitingHumanRuntimeEvent(
                        sequence=sequence,
                        request=request,
                        sources=collected_sources if index == 0 else (),
                        ui_parts=collected_ui_parts if index == 0 else (),
                        model_name=last_model_name if index == 0 else None,
                        token_usage=total_token_usage if index == 0 else None,
                        context_tokens=context_tokens if index == 0 else None,
                    )
                    sequence += 1
                if span is not None and self._services.tracer is not None:
                    span.set_usage(
                        model=last_model_name,
                        usage=to_langfuse_usage(total_token_usage),
                    )
            elif last_tool_error is not None or last_assistant_message is not None:
                answer = (
                    last_assistant_message.content
                    if last_assistant_message is not None
                    else ""
                )
                if last_tool_error is not None and not answer.strip():
                    final_content = last_tool_error
                    logger.info(
                        "[V2][REACT] event=final_from_tool_error reason=no_model_answer"
                    )
                else:
                    final_content = answer
                yield FinalRuntimeEvent(
                    sequence=sequence,
                    content=final_content,
                    sources=collected_sources,
                    ui_parts=collected_ui_parts,
                    model_name=last_model_name,
                    token_usage=total_token_usage,
                    context_tokens=context_tokens,
                    finish_reason=last_finish_reason,
                )
                if span is not None and self._services.tracer is not None:
                    # Turn-level totals, summed across every model call of the
                    # turn — the per-call breakdown already lives on the child
                    # generation spans.
                    span.set_usage(
                        model=last_model_name,
                        usage=to_langfuse_usage(total_token_usage),
                    )
                    if last_finish_reason is not None:
                        span.set_attribute("finish_reason", str(last_finish_reason))
                    if self._services.tracer.captures_content:
                        span.set_io(output=final_content)
        except RunStopError as stop_error:
            # The platform ended this run. Children and in-flight parallel work
            # are cancelled, nothing is retried, and the terminal event is built
            # from the reason alone so no upstream detail can ride out on it.
            run_scope.record_stop(stop_error)
            run_scope.end_owner_authority()
            run_scope.cancel_descendants()
            if phase_dims is not None:
                # Otherwise the turn's phase sample reads as a healthy call that
                # merely took a while.
                phase_dims["status"] = "error"
                phase_dims["error_code"] = stop_error.reason
            await complete_cleanup(_aclose_agent_stream(agent_stream))
            if span is not None:
                span.set_attribute("status", "error")
                span.set_attribute("error_type", type(stop_error).__name__)
            logger.warning(
                "[V2][REACT] event=run_stopped outcome=stopped reason=%s",
                stop_error.reason,
            )
            for event in _close_pending_tool_pairs():
                yield event
            yield terminal_stop_event(stop_error, sequence=sequence)
        except Exception:
            run_scope.end_owner_authority()
            # Mark the turn failed so the trace list shows it as an error
            # instead of a turn that merely produced no answer.
            if span is not None:
                span.set_attribute("status", "error")
            for event in _close_pending_tool_pairs():
                yield event
            raise
        finally:
            run_scope.end_owner_authority()
            try:
                run_scope_ctx.__exit__(None, None, None)
                phase_timer_ctx.__exit__(None, None, None)
                if span_token is not None:
                    try:
                        active_agent_span.reset(span_token)
                    except ValueError:
                        logger.debug("[V2][REACT] span reset skipped: foreign context")
                if span is not None:
                    span.end()
            finally:

                async def finish_stream() -> None:
                    try:
                        if owns_scope:
                            await run_scope.cancel_and_wait()
                    finally:
                        await _aclose_agent_stream(agent_stream)

                await complete_cleanup(finish_stream())


class ReActRuntime(AgentRuntime[ReActAgentDefinition, ReActInput, ReActOutput]):
    """
    Runtime implementation for `ReActAgentDefinition`.

    A ReActRuntime is created by the runtime factory when a ReActAgentDefinition is activated. It is responsible for:
    - binding to runtime services such as tool providers, artifact publishers, and resource readers
    - building the compiled agent executor with the resolved tools and system prompt
    - streaming runtime events from the compiled agent and converting them to `RuntimeEvent` values

    Boundary of this class:
    - this class is for the ReAct family only
    - graph agents do not use it
    - deep agents subclass it because they keep the same input/output/events and
      only replace the internal LangChain/deepagents executor

    Where to look when customizing behavior:
    - tool wiring: `build_executor(...)` and `_create_compiled_react_agent(...)`
    - streaming/final event shape: `_TransportBackedReActExecutor`
    - bind/activation logic: `on_bind(...)` and `on_activate(...)`
    """

    def __init__(
        self,
        *,
        definition: ReActAgentDefinition,
        services: RuntimeServices,
        capability_block: CapabilityAgentBlock | None = None,
    ):
        super().__init__(definition=definition, services=services)
        self._skill_source = services.skills
        self._model: BaseChatModel | None = None
        self._model_supports_vision = False
        # Selected capabilities, pre-assembled into the frame block (#1974):
        # id-sorted middleware stacks + HitlSpec bindings for the single
        # platform HITL gate. None when the agent selects no capabilities.
        self._capability_block = capability_block

    def on_bind(self, binding: BoundRuntimeContext) -> None:
        self._scope_skills(binding)
        if self.services.tool_provider is not None:
            self.services.tool_provider.bind(binding)
        if self.services.workspace_fs is not None:
            self.services.workspace_fs.bind(binding)

    def _scope_skills(self, binding: BoundRuntimeContext) -> None:
        if isinstance(self._skill_source, PlatformSkills):
            self._services = replace(
                self.services,
                skills=self._skill_source.for_execution(
                    tuple(s.name for s in binding.runtime_context.selected_skills),
                    binding.disabled_platform_skills,
                    resuming=binding.is_resuming,
                ),
            )

    async def on_activate(self, binding: BoundRuntimeContext) -> None:
        if self.services.chat_model_factory is None:
            raise RuntimeError(
                "ReActRuntime requires RuntimeServices.chat_model_factory."
            )
        factory = self.services.chat_model_factory
        if isinstance(factory, RoutedChatModelFactory):
            model, selection = factory.build_for_chat(
                definition=self.definition, binding=binding
            )
            self._model_supports_vision = selection.supports_vision
        else:
            model = factory.build(self.definition, binding)
            self._model_supports_vision = False
        self._model = with_openai_reasoning(cast(BaseChatModel, model))
        if self.services.tool_provider is not None:
            await self.services.tool_provider.activate()
        if delegation_enabled():
            logger.info(
                "[AGENT VERSION] *** V2 BasicReAct/%s *** activated tools=%d",
                type(self).__name__,
                len(self.definition.declared_tool_refs),
            )
        else:
            logger.info(
                "[AGENT VERSION] *** V2 BasicReAct/%s *** activated"
                " agent_id=%s profile=%s session_id=%s tools=%s",
                type(self).__name__,
                self.definition.agent_id,
                getattr(self.definition, "react_profile_id", "N/A"),
                binding.portable_context.session_id,
                [r.tool_ref for r in self.definition.declared_tool_refs],
            )

    async def build_executor(
        self, binding: BoundRuntimeContext
    ) -> Executor[ReActInput, ReActOutput]:
        self._scope_skills(binding)
        if self._model is None:
            raise RuntimeError("ReActRuntime model is not initialized.")

        policy = self.definition.policy()
        if delegation_enabled():
            logger.debug(
                "[V2][EXECUTOR] build start runtime=%s declared_tools=%d",
                type(self).__name__,
                len(self.definition.declared_tool_refs),
            )
        else:
            logger.debug(
                "[V2][EXECUTOR] build start runtime=%s agent=%s "
                "declared_tool_refs=%r toolset_key=%r",
                type(self).__name__,
                self.definition.agent_id,
                [r.tool_ref for r in self.definition.declared_tool_refs],
                self._toolset_key(),
            )
        vision = self._session_vision(binding)
        runtime_tools = ReActRuntimeToolResolver(
            declared_tool_refs=self.definition.declared_tool_refs,
            toolset_key=self._toolset_key(),
            services=self.services,
            binding=binding,
            capability_tool_names=tuple(
                tool.name for tool in self._capability_block.tools
            )
            if self._capability_block is not None
            else (),
            vision=vision,
        ).resolve_tools()
        bound_tools = ReActToolBinder(
            runtime_tools=runtime_tools,
            tracer=self.services.tracer,
            binding=binding,
        ).build_tools()
        if delegation_enabled():
            logger.debug("[V2][EXECUTOR] bound_tools=%d", len(bound_tools))
        else:
            logger.debug(
                "[V2][EXECUTOR] bound_tools=%d names=%r",
                len(bound_tools),
                [bt.tool.name for bt in bound_tools],
            )
        tuning_tokens = {
            k.replace(".", "_"): str(v)
            for k, v in self.definition.tuning_values.items()
            if isinstance(v, str) and v.strip()
        }
        system_prompt = _render_prompt_template(
            policy.system_prompt_template or "",
            binding=binding,
            agent_id=self.definition.agent_id,
            extra_tokens=tuning_tokens or None,
        )
        # No content preview here — this logger feeds the generic app-log
        # store (see docs/swift/platform/OBSERVABILITY-AND-AUDIT.md §7:
        # "Content ... Nowhere in any observability or audit stream").
        logger.debug("[V2][EXECUTOR] system_prompt_len=%d", len(system_prompt))
        system_prompt = _compose_system_prompt(
            system_prompt,
            skills_prompt=self.services.skills.prompt
            if self.services.skills is not None
            else "",
            binding=binding,
            agent_id=self.definition.agent_id,
            tool_suffix=_build_runtime_tool_prompt_suffix(
                bound_tools,
                mcp_prompt_groups=(
                    self._capability_block.mcp_prompt_groups
                    if self._capability_block is not None
                    else ()
                ),
                capability_tools=(
                    self._capability_block.tools
                    if self._capability_block is not None
                    else ()
                ),
            ),
            tabular_tools_available=_tabular_tools_bound(bound_tools),
            read_image_tool=read_image_tool_name(bound_tools),
        )
        if delegation_enabled():
            logger.debug("[LLM][SYSTEM PROMPT] total_len=%d", len(system_prompt))
        else:
            logger.debug(
                "[LLM][SYSTEM PROMPT] agent=%s total_len=%d",
                self.definition.agent_id,
                len(system_prompt),
            )
        available_tool_names = collect_available_tool_names(
            (bound_tool.runtime_name for bound_tool in bound_tools),
            self._capability_block,
        )

        compiled_agent = _create_compiled_react_agent(
            model=self._model,
            skills=self.services.skills,
            tools=[bound_tool.tool for bound_tool in bound_tools],
            system_prompt=system_prompt,
            binding=binding,
            approval_policy=policy.tool_approval,
            checkpointer=cast(Checkpointer, self.services.checkpointer),
            tracer=self.services.tracer,
            kpi=self.services.kpi_writer,
            definition=self.definition,
            available_tool_names=available_tool_names,
            max_tool_calls_per_turn=policy.tool_selection.max_tool_calls_per_turn,
            capability_block=self._capability_block,
            session_images=vision,
        )
        return _TransportBackedReActExecutor(
            compiled_agent=compiled_agent,
            binding=binding,
            services=self.services,
            runtime_class_name=type(self).__name__,
            available_tool_names=available_tool_names,
            model_name=_extract_model_name_from_object(self._model),
        )

    def _session_images(self) -> SessionImageSource | None:
        source = self.services.document_content
        if self._model_supports_vision and isinstance(source, SessionImageSource):
            return source
        return None

    def _session_vision(self, binding: BoundRuntimeContext) -> SessionVision | None:
        source = self._session_images()
        return (
            SessionVision.for_binding(source, binding) if source is not None else None
        )

    async def on_dispose(self) -> None:
        if self.services.tool_provider is not None:
            await self.services.tool_provider.aclose()
        self._model = None

    def _toolset_key(self) -> str | None:
        """
        Return the optional toolset registry key for this definition.

        Why this exists:
        - registered toolsets are keyed separately from the agent id
        - the runtime should normalize that optional key once before tool binding

        How to use:
        - call before resolving registered tool specs

        Example:
        - `toolset_key = self._toolset_key()`
        """

        raw = getattr(self.definition, "toolset_key", None)
        if not isinstance(raw, str):
            return None
        cleaned = raw.strip()
        return cleaned or None


def _create_compiled_react_agent(
    *,
    model: BaseChatModel,
    tools: Sequence[BaseTool],
    system_prompt: str,
    binding: BoundRuntimeContext,
    approval_policy: ToolApprovalPolicy,
    checkpointer: Checkpointer,
    tracer: TracerPort | None,
    kpi: BaseKPIWriter | None,
    definition: ReActAgentDefinition,
    available_tool_names: Collection[str],
    max_tool_calls_per_turn: int | None = None,
    capability_block: CapabilityAgentBlock | None = None,
    skills: SkillsPort | None = None,
    session_images: SessionImageSource | SessionVision | None = None,
) -> _CompiledReActAgent:
    """
    Create the compiled ReAct agent implementation used at runtime.

    Why this exists:
    - plain ReAct and HITL should run through the same tool loop so message memory,
      tool execution, and deterministic filesystem continuation behave the same
    - runtime construction still needs one place to wire model routing, approval,
      tracing, and checkpointing together

    Who calls it:
    - `ReActRuntime.build_executor(...)` during runtime build

    When it is called:
    - once per fresh runtime instance

    Expected inputs / invariants:
    - `model` is a base chat model already selected by runtime factory
    - `tools` are validated and ready to bind
    - `checkpointer` is available for resumability

    Return / side effects:
    - returns one compiled agent implementing `_CompiledReActAgent`
    - no immediate side effects beyond graph/agent object construction

    Fallback / errors:
    - construction errors propagate directly

    Observability signals to look at:
    - model resolution path: `[V2][MODEL_ROUTING]` logs (once per turn, at
      runtime activation)
    - model-call tracing path: `v2.react.model` spans
    """
    return cast(
        _CompiledReActAgent,
        build_tool_loop_compiled_react_agent(
            model=model,
            tools=tools,
            system_prompt=system_prompt,
            binding=binding,
            approval_policy=approval_policy,
            checkpointer=checkpointer,
            definition=definition,
            available_tool_names=available_tool_names,
            tracer=tracer,
            kpi=kpi,
            max_tool_calls_per_turn=max_tool_calls_per_turn,
            skills_middleware=build_skills_middleware(skills),
            capability_middleware=(
                capability_block.middleware if capability_block is not None else ()
            ),
            capability_hitl=(
                capability_block.hitl if capability_block is not None else None
            ),
            session_images=session_images,
        ),
    )
