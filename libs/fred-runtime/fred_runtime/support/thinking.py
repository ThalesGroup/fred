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
Model-native reasoning block handling (RUNTIME-05 Layer 2b / 2c).

Why this module exists:
- reasoning-capable models (Mistral with `reasoning_effort`, Claude extended
  thinking, DeepSeek/OpenAI-compatible gateways) interleave reasoning blocks with
  the answer inside `AIMessage(Chunk).content`
- those blocks MUST NOT leak into the plain assistant transcript or the final answer
  text. The admitted offer controls how they can be replayed
- they belong on the `THOUGHT_*` stream as `source="model_native"`

This lives in `support/` because both the ReAct stream/codec layer (`react/`) and
the shared tool loop (`support/tool_loop.py`) need it; `support/` is below `react/`
so there is no layering inversion.

Design note — be permissive (RFC AGENT-THINKING-API §7.3):
- the Fred catalogue routes Mistral through the OpenAI-compatible client
  (`provider: openai`, `base_url: .../v1`), so reasoning may arrive as dict-shaped
  content blocks (`type="thinking"` / `type="reasoning"`), as a top-level
  `reasoning_content`, OR as provider SDK objects (e.g. Mistral `ThinkChunk`) when
  a native client is used
- this module duck-types all of those shapes instead of importing any provider SDK,
  so a missing optional dependency never breaks the path

How to use:
- `is_thinking_block(item)` — does one content block carry model reasoning?
- `extract_thinking_text(item)` — pull the plain reasoning text out of one block
- `content_to_text(content)` — render message content as text, dropping reasoning
- `strip_reasoning_from_history(messages)` — sanitise assistant messages before replay
- `thread_reasoning_within_open_turn` and `keep_native_reasoning` handle legacy
  callers without an admitted offer. Managed models use `reasoning_replay.py`.
"""

from __future__ import annotations

from collections.abc import Sequence

from fred_sdk.contracts.prompt_utils import is_context_data
from langchain_core.messages import AIMessage, BaseMessage

# Content-block `type` discriminators that mark provider-native reasoning.
# `thinking` covers Anthropic extended thinking and Mistral `ThinkChunk`;
# `reasoning` covers OpenAI-compatible reasoning blocks.
THINKING_BLOCK_TYPES = frozenset({"thinking", "reasoning", "redacted_thinking"})
FLAT_REASONING_METADATA_KEY = "fred_flat_reasoning"
# Provider blocks that carry no answer text (Mistral's call `reference`, tool-call
# blocks); rendering them would put their Python repr in the answer and history.
_NON_TEXT_BLOCK_TYPES = frozenset(
    {"reference", "tool_use", "tool_call", "function_call", "input_json_delta"}
)
_PAYLOADLESS_KEYS = frozenset({"type", "index", "id"})


def is_payloadless_block(item: object) -> bool:
    """Recognize empty provider deltas without accepting malformed text or references."""
    return (
        isinstance(item, dict)
        and item.get("type") not in ("text", "reference")
        and item.keys() <= _PAYLOADLESS_KEYS
    )


def block_type(item: object) -> str | None:
    """
    Return the `type` discriminator of one content block, or None.

    Handles both dict-shaped blocks (`{"type": ...}`) and provider SDK objects
    exposing a `.type` attribute.
    """

    if isinstance(item, dict):
        candidate = item.get("type")
    else:
        candidate = getattr(item, "type", None)
    return candidate if isinstance(candidate, str) else None


def is_thinking_block(item: object) -> bool:
    """Return True when one content block carries model-native reasoning."""

    return block_type(item) in THINKING_BLOCK_TYPES


def _join_text_chunks(chunks: object) -> str:
    """
    Concatenate a nested list of text chunks into one plain string.

    Mistral wraps reasoning as `thinking: [{"type": "text", "text": "..."}]`; this
    flattens that list (and the SDK-object equivalent) into a single fragment.
    """

    if isinstance(chunks, str):
        return chunks
    if not isinstance(chunks, (list, tuple)):
        return ""
    parts: list[str] = []
    for chunk in chunks:
        if isinstance(chunk, str):
            parts.append(chunk)
        elif isinstance(chunk, dict):
            text = chunk.get("text")
            if isinstance(text, str):
                parts.append(text)
        else:
            text = getattr(chunk, "text", None)
            if isinstance(text, str):
                parts.append(text)
    return "".join(parts)


def extract_thinking_text(item: object) -> str:
    """
    Extract the plain reasoning text from one thinking/reasoning content block.

    Permissive across shapes:
    - dict `{"type": "thinking", "thinking": [{"text": "..."}]}` (Mistral nested)
    - dict `{"type": "thinking", "thinking": "..."}` / `{"type": "reasoning",
      "reasoning": "..."}` (string forms)
    - dict `{"type": "thinking", "text": "..."}` (Anthropic-style)
    - provider SDK object (e.g. Mistral `ThinkChunk`) exposing `.thinking`,
      `.reasoning`, or `.text`

    Returns "" when no reasoning text can be recovered.
    """

    if block_type(item) == "redacted_thinking":
        return ""
    if isinstance(item, dict):
        if "encrypted_content" in item or "summary" in item:
            return ""
        for key in ("thinking", "reasoning"):
            value = item.get(key)
            if isinstance(value, str):
                return value
            if isinstance(value, (list, tuple)):
                joined = _join_text_chunks(value)
                if joined:
                    return joined
        text = item.get("text")
        return text if isinstance(text, str) else ""

    nested = getattr(item, "thinking", None)
    if nested is not None:
        joined = _join_text_chunks(nested)
        if joined:
            return joined
    for attr in ("reasoning", "text"):
        value = getattr(item, attr, None)
        if isinstance(value, str):
            return value
    return ""


def content_to_text(
    content: object,
    *,
    out_fragments: list[str] | None = None,
    include_summaries: bool = False,
) -> str:
    """
    Render LangChain message content as one plain string, dropping reasoning blocks.

    Provider-native reasoning blocks (Mistral `ThinkChunk`, Claude thinking) are
    excluded from the returned text — they surface separately as `THOUGHT_*` events
    and must never appear as plain assistant text.

    When ``out_fragments`` is given, each reasoning block's text is appended to it so
    the caller can split reasoning from the answer in a single pass (used by the
    stream adapter); otherwise reasoning is simply dropped (used by the transcript
    codec). Non-reasoning blocks render identically in both modes.
    """

    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return str(content)
    rendered_parts: list[str] = []
    for item in content:
        if is_thinking_block(item):
            if out_fragments is not None:
                # Responses summaries are display-only, never assistant reasoning for replay.
                if (
                    include_summaries
                    and isinstance(item, dict)
                    and item.get("type") == "reasoning"
                    and isinstance(item.get("summary"), list)
                ):
                    out_fragments.extend(
                        part["text"]
                        for part in item["summary"]
                        if isinstance(part, dict)
                        and part.get("type") == "summary_text"
                        and isinstance(part.get("text"), str)
                        and part["text"]
                    )
                    continue
                fragment = extract_thinking_text(item)
                if fragment:
                    out_fragments.append(fragment)
            continue
        if not isinstance(item, dict):
            rendered_parts.append(str(item))
        elif "text" in item:
            rendered_parts.append(str(item["text"]))
        elif item.get("type") == "refusal" and isinstance(item.get("refusal"), str):
            rendered_parts.append(item["refusal"])
        elif item.get("type") not in _NON_TEXT_BLOCK_TYPES and not is_payloadless_block(
            item
        ):
            # Unknown blocks with payloads stay visible.
            rendered_parts.append(str(item))
    # Text blocks may split a token or Markdown fence; preserve their exact bytes.
    return "".join(rendered_parts)


def strip_reasoning_from_history(
    messages: Sequence[BaseMessage],
) -> list[BaseMessage]:
    """
    Return a copy of the transcript safe to replay to the model.

    Why this exists (RUNTIME-05 Layer 2c):
    - reasoning-capable models leave provider reasoning blocks inside the assistant
      message stored in the LangGraph checkpoint (e.g. `content=[''], reasoning in
      additional_kwargs`, or a list of `type="thinking"` blocks)
    - on the next tool-loop step the whole transcript is replayed; Mistral rejects
      such assistant content with HTTP 422 ("content … should be a valid string")
      and replaying raw reasoning pollutes the model context

    What it does:
    - only `AIMessage` content with a list shape is collapsed to clean text (reasoning
      dropped); a `model_copy` preserves `tool_calls`, `id`, and metadata
    - `HumanMessage` / `ToolMessage` / `SystemMessage` are left untouched, so
      multimodal human content (e.g. base64 image blocks) is preserved verbatim

    The dropped reasoning is not lost for the UI — it was already streamed as
    `THOUGHT_*` events with `source="model_native"`.
    """

    sanitised: list[BaseMessage] = []
    for message in messages:
        if isinstance(message, AIMessage) and isinstance(message.content, list):
            sanitised.append(
                message.model_copy(update={"content": content_to_text(message.content)})
            )
        else:
            sanitised.append(message)
    return sanitised


# Marker prefixing re-homed reasoning. Deliberately explicit: the text lands in
# an ordinary assistant `content` field, so the model must be able to tell its
# own recalled reasoning from something it said to the user.
RECALLED_REASONING_PREFIX = "[your reasoning so far this turn] "


def _rehome_reasoning_as_text(message: AIMessage) -> AIMessage:
    """
    Collapse one assistant message to text, KEEPING its reasoning.

    The counterpart of `strip_reasoning_from_history`'s per-message branch: same
    flattening, opposite decision about the reasoning blocks.
    """

    fragments: list[str] = []
    answer = content_to_text(message.content, out_fragments=fragments)
    reasoning = "".join(fragments).strip()
    if not reasoning:
        return message.model_copy(update={"content": answer})
    recalled = f"{RECALLED_REASONING_PREFIX}{reasoning}"
    merged = f"{recalled}\n\n{answer}" if answer else recalled
    return message.model_copy(update={"content": merged})


def thread_reasoning_within_open_turn(
    messages: Sequence[BaseMessage],
) -> list[BaseMessage]:
    """
    Replay the model's reasoning inside the turn it belongs to; strip it elsewhere.

    Why this exists (GH #1780 — root-cause fix + guardrail):
    - a reasoning model that calls a tool gets its own message back with the
      content emptied, so it re-derives the same plan and re-issues the same
      call — measured at 10/10 turns, 2.8 duplicate calls per question
    - provider-native `thinking` blocks cannot carry that reasoning back:
      `langchain_openai._format_message_content` drops them on both
      `chat/completions` and `responses`, and the native `langchain_mistralai`
      client blanks assistant content entirely whenever tool calls are present.
      An ordinary `text` block is the only channel that survives either client
      (Mistral through `MistralReasoningReplayChatOpenAI` uses
      `keep_native_reasoning` instead)
    - reasoning from turns the user has already closed is NOT replayed: it costs
      context on every later request and its value expires with the question

    The open turn is everything after the last `HumanMessage` that is not a
    context-data note — the same boundary `trim_to_human_boundary` uses.

    Wired into `CheckpointHygieneMiddleware.awrap_model_call`
    (`checkpoint_hygiene.py`), before the size-budget trim so a re-homed
    reasoning trace is counted. Re-homed reasoning does suppress the
    duplicate calls the way verbatim replay did: measured 9/12 turns with
    duplicates without this, 0/12 with it (p = 1.7e-4) — see
    `RUNTIME-EXECUTION-CONTRACT.md` §8.37.
    """

    last_human = -1
    for index, message in enumerate(messages):
        if message.type == "human" and not is_context_data(message):
            last_human = index

    threaded: list[BaseMessage] = []
    for index, message in enumerate(messages):
        if not (isinstance(message, AIMessage) and isinstance(message.content, list)):
            threaded.append(message)
        elif index > last_human and not message.response_metadata.get(
            FLAT_REASONING_METADATA_KEY
        ):
            threaded.append(_rehome_reasoning_as_text(message))
        else:
            # Flat vLLM reasoning is display-only by default, even during a tool turn.
            threaded.append(
                message.model_copy(update={"content": content_to_text(message.content)})
            )
    return threaded


def native_reasoning_content(content: object) -> str | list[dict[str, object]]:
    """
    Render assistant content as Mistral's native shape: one reasoning chunk, then text.

    Content without reasoning collapses to its plain text. Idempotent, so the
    model client can apply it again to history the middleware already shaped.
    """

    fragments: list[str] = []
    answer = content_to_text(content, out_fragments=fragments)
    reasoning = "".join(fragments)
    if not reasoning:
        return answer
    chunks = [mistral_thinking_block(reasoning)]
    if answer:
        chunks.append({"type": "text", "text": answer})
    return chunks


def mistral_thinking_block(text: str) -> dict[str, object]:
    return {"type": "thinking", "thinking": [{"type": "text", "text": text}]}


def store_flat_reasoning(message: AIMessage) -> None:
    """Write the completed vLLM reasoning as one normal checkpoint block."""
    if not message.response_metadata.get(FLAT_REASONING_METADATA_KEY):
        return
    reasoning = message.additional_kwargs.pop("reasoning", None)
    if isinstance(reasoning, str) and reasoning:
        content = message.content
        if isinstance(content, list) and any(
            is_thinking_block(item) for item in content
        ):
            return
        if isinstance(content, str):
            content = [{"type": "text", "text": content}] if content else []
        message.content = [mistral_thinking_block(reasoning), *content]


def keep_native_reasoning(messages: Sequence[BaseMessage]) -> list[BaseMessage]:
    """
    Keep every assistant message's reasoning, in every turn, as a native chunk.

    For models that take their reasoning back natively (Mistral, see
    `support/reasoning_replay.py`); others use `thread_reasoning_within_open_turn`.
    """

    return [
        message.model_copy(
            update={"content": native_reasoning_content(message.content)}
        )
        if isinstance(message, AIMessage) and isinstance(message.content, list)
        else message
        for message in messages
    ]
