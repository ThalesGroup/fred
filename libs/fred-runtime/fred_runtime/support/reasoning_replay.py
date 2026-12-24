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

"""Capture assistant reasoning once and replay it in the admitted model's format."""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any, TypeVar, cast
from urllib.parse import urlsplit

from fred_core.model.openai_chat import FredChatOpenAI
from fred_sdk.contracts.weaver import InferenceAdmission, ModelMetadata
from langchain_core.language_models import LanguageModelInput
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    SystemMessage,
)
from langchain_core.outputs import ChatGenerationChunk, ChatResult
from langchain_openai import ChatOpenAI
from openai import BaseModel as OpenAIModel

from fred_runtime.react.react_tool_utils import sanitize_tool_name

from .thinking import (
    FLAT_REASONING_METADATA_KEY,
    content_to_text,
    is_thinking_block,
    keep_native_reasoning,
    native_reasoning_content,
    store_flat_reasoning,
    strip_reasoning_from_history,
    thread_reasoning_within_open_turn,
)

_ChatModel = TypeVar("_ChatModel", bound=BaseChatModel)

_MISTRAL_TOOL_NAME_LENGTH = 64
_MISTRAL_TOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")


def _sanitize_history_tool_names(
    messages: list[dict[str, Any]], tools: list[dict[str, Any]]
) -> None:
    occupied: set[str] = set()
    invalid_batches: dict[int, list[dict[str, Any]]] = {}
    for index, entry in enumerate(messages):
        if entry["role"] != "assistant":
            continue
        for call in entry.get("tool_calls") or ():
            if call.get("type") != "function":
                continue
            function = call["function"]
            name = function.get("name")
            if not isinstance(name, str):
                continue
            if _MISTRAL_TOOL_NAME.fullmatch(name):
                occupied.add(name)
            else:
                invalid_batches.setdefault(index, []).append(call)
    if not invalid_batches:
        return

    occupied.update(
        tool["function"]["name"] for tool in tools if tool.get("type") == "function"
    )
    aliases: dict[str, str] = {}
    repaired_errors: dict[str, tuple[str, str]] = {}
    suffix = 2
    for index, entry in enumerate(messages):
        if entry["role"] != "tool":
            repaired_errors.clear()
            for call in invalid_batches.get(index, ()):
                function = call["function"]
                name = function["name"]
                if name not in aliases:
                    ascii_name = name.encode("ascii", errors="ignore").decode("ascii")
                    base = sanitize_tool_name(ascii_name)[:_MISTRAL_TOOL_NAME_LENGTH]
                    alias = base
                    while alias in occupied:
                        ending = f"_{suffix}"
                        alias = base[: _MISTRAL_TOOL_NAME_LENGTH - len(ending)] + ending
                        suffix += 1
                    aliases[name] = alias
                    occupied.add(alias)
                alias = aliases[name]
                # LangChain can borrow the function mapping from an old checkpoint.
                call["function"] = {**function, "name": alias}
                repaired_errors[call["id"]] = (name, alias)
            continue
        repair = repaired_errors.get(entry["tool_call_id"])
        if repair is None:
            continue
        name, alias = repair
        content = entry.get("content")
        # The unknown-tool result names the same call as the assistant history.
        prefix = f"Error: {name} is not a valid tool, try one of ["
        if isinstance(content, str) and content.startswith(prefix):
            entry["content"] = f"Error: {alias}" + content[len(f"Error: {name}") :]


def is_mistral_model_name(model_name: str | None) -> bool:
    """Return whether one configured/effective model name is Mistral."""

    if model_name is None:
        return False
    normalized = model_name.lower()
    return normalized.startswith("mistral") or "/mistral" in normalized


_FLAT_FIELDS = ("reasoning", "reasoning_content")


def reasoning_field(transport: str | None) -> str | None:
    """Return a plain message field, never an arbitrary path or structured block."""
    if transport in _FLAT_FIELDS:
        return transport
    if transport and re.fullmatch(r"field:[A-Za-z][A-Za-z0-9_]{0,25}", transport):
        name = transport[6:]
        if name.lower() not in {
            "id",
            "role",
            "name",
            "content",
            "refusal",
            "audio",
            "function_call",
            "tool_calls",
            "tool_call_id",
            "annotations",
            "reasoning_details",
            "signature",
            "encrypted_content",
            "reasoning",
            "reasoning_content",
            "model_extra",
            "model_fields_set",
        }:
            return name
    return None


@dataclass(frozen=True, slots=True)
class ReasoningReplay:
    """The selected offer owns the wire contract, regardless of its model alias."""

    origin: dict[str, str | int]
    read_transport: str | None
    target: str | None
    requires_tools: bool = False

    @classmethod
    def from_admission(
        cls, admission: InferenceAdmission, metadata: ModelMetadata | None
    ) -> ReasoningReplay:
        connection, selection = admission.connection, admission.selection
        origin: dict[str, str | int] = {
            "source_id": selection.key.source_id,
            "upstream_model_id": selection.key.upstream_model_id,
            "source_revision": selection.source_revision,
            "wire": connection.wire,
            "dialect": connection.dialect,
        }
        return cls.resolve(
            origin,
            hostname=urlsplit(connection.api_root).hostname,
            enabled=not metadata or metadata.reasoning is not False,
            read_transport=metadata.reasoning_transport if metadata else None,
            write_transport=metadata.reasoning_write_transport if metadata else None,
            replay=metadata.reasoning_replay if metadata else None,
        )

    @classmethod
    def resolve(
        cls,
        origin: dict[str, str | int],
        *,
        hostname: str | None,
        enabled: bool,
        read_transport: str | None,
        write_transport: str | None,
        replay: str | None,
    ) -> ReasoningReplay:
        """One format decision for admitted calls and the editor's offline preview."""
        wire, dialect = origin["wire"], origin["dialect"]
        mistral = wire == "openai_chat" and dialect == "mistral"
        deepseek = (
            wire == "openai_chat"
            and dialect == "openai_compatible"
            and hostname == "openrouter.ai"
            and origin["upstream_model_id"] == "deepseek/deepseek-v4.1-flash-1214"
        )
        if replay == "auto":
            if wire == "openai_responses":
                read_transport = read_transport or "responses"
                replay = "opaque_items"
            else:
                replay = "assistant_message"
        if mistral and read_transport is None:
            read_transport = "content_blocks"
        if deepseek and read_transport is None:
            read_transport = "reasoning"
        # Only an absent write format inherits the read format. An unrecognized
        # value must never become a JSON key or implicitly enable another format.
        if write_transport is None:
            write_transport = read_transport
        if replay is None and (
            mistral
            and read_transport == write_transport == "content_blocks"
            or deepseek
            and write_transport in _FLAT_FIELDS
        ):
            replay = "assistant_message"
        target = None
        if enabled:
            if wire == "openai_chat":
                if replay == "assistant_message" and (
                    write_transport == "content_blocks"
                    or reasoning_field(write_transport)
                ):
                    target = write_transport
            elif (
                wire == "openai_responses"
                and write_transport in (None, "responses")
                and replay in ("opaque_items", "server_reference")
            ):
                target = replay
        return cls(
            origin,
            read_transport,
            target,
            requires_tools=deepseek,
        )

    def matches(self, message: AIMessage) -> bool:
        return (
            message.additional_kwargs.get("fred_replay", {}).get("origin")
            == self.origin
        )


def _capture_flat_reasoning(
    message: AIMessage, fields: object, preferred: str | None
) -> None:
    """Read either extension before LangChain drops it. Never add both aliases."""
    keys: tuple[str, ...] = (
        ("reasoning_content", "reasoning")
        if preferred == "reasoning_content"
        else _FLAT_FIELDS
    )
    if preferred and preferred.startswith("field:"):
        custom = reasoning_field(preferred)
        if not custom:
            return
        keys = (custom,)
    reasoning = None
    for key in keys:
        value = (
            fields.get(key)
            if isinstance(fields, Mapping)
            else getattr(fields, key, None)
        )
        if isinstance(value, str):
            reasoning = value
            if value:
                break
    if reasoning is None:
        return

    content = message.content
    if isinstance(content, list) and any(is_thinking_block(block) for block in content):
        return
    # LangChain merges strings efficiently. A block per token would grow quadratically.
    message.additional_kwargs["reasoning"] = reasoning
    message.response_metadata[FLAT_REASONING_METADATA_KEY] = True


def store_reasoning(model: object, message: AIMessage) -> None:
    """Finalize the pivot only after streaming deltas have been assembled."""
    store_flat_reasoning(message)
    if isinstance(model, OpenAICompatibleReasoningChat) and (policy := model.replay):
        has_blocks = isinstance(message.content, list) and any(
            is_thinking_block(item) for item in message.content
        )
        message.additional_kwargs["fred_replay"] = {
            "origin": policy.origin.copy(),
            "has_reasoning": has_blocks,
        }


def prepare_reasoning_history(
    model: object, messages: list[BaseMessage]
) -> list[BaseMessage]:
    """Budget the selected history without changing any checkpoint messages."""
    if isinstance(model, OpenAICompatibleReasoningChat):
        if model.replay:
            if model.replay.target:
                return messages
            return strip_reasoning_from_history(messages)
        if isinstance(model, MistralReasoningReplayChatOpenAI):
            return keep_native_reasoning(messages)
        if is_mistral_model_name(model.model_name):
            return strip_reasoning_from_history(messages)
    return thread_reasoning_within_open_turn(messages)


def _render_assistant(
    message: AIMessage,
    entry: dict[str, Any],
    policy: ReasoningReplay | None,
    tools: bool,
) -> None:
    """Only the request copy can receive a different provider's field names."""
    target = policy.target if policy else "content_blocks"
    saved = message.additional_kwargs.get("fred_replay", {})
    content = message.content
    same_origin = policy is not None and policy.matches(message)
    flat = message.response_metadata.get(FLAT_REASONING_METADATA_KEY)
    if not isinstance(content, list) or not any(
        is_thinking_block(item) for item in content
    ):
        if tools and same_origin and target and saved.get("has_reasoning"):
            raise ValueError(
                "Missing reasoning for a saved assistant message with tools"
            )
        # An explicitly empty field is different from an absent or lost field.
        if (
            same_origin
            and flat
            and not saved.get("has_reasoning")
            and (name := reasoning_field(target))
        ):
            entry[name] = ""
        return

    # Opaque items and signatures are bound to their issuer. Only readable
    # assistant reasoning can cross that boundary, never a Responses summary.
    if target == "content_blocks" and same_origin and not flat:
        entry["content"] = content
        return
    fragments: list[str] = []
    answer = content_to_text(content, out_fragments=fragments)
    entry["content"] = answer or (None if message.tool_calls else "")
    if not fragments or saved.get("origin", {}).get("wire") == "openai_responses":
        return
    if name := reasoning_field(target):
        separator = (
            "" if message.response_metadata.get("fred_thinking_deltas") else "\n"
        )
        entry[name] = separator.join(fragments)
    elif target == "content_blocks":
        entry["content"] = native_reasoning_content(content)


def _responses_history(
    messages: list[BaseMessage], policy: ReasoningReplay, kwargs: dict[str, Any]
) -> list[BaseMessage]:
    """Never look past an intervening model to resume a server-side conversation."""
    kwargs.pop("previous_response_id", None)
    if policy.target == "opaque_items":
        kwargs.setdefault("store", False)
    if policy.target == "server_reference" and kwargs.get("store") is not False:
        for index in range(len(messages) - 1, -1, -1):
            last = messages[index]
            if isinstance(last, AIMessage):
                previous = last.response_metadata.get("id")
                if (
                    policy.matches(last)
                    and isinstance(previous, str)
                    and re.fullmatch(r"resp_\S+", previous)
                ):
                    kwargs["previous_response_id"] = previous
                    return [
                        m for m in messages[:index] if isinstance(m, SystemMessage)
                    ] + messages[index + 1 :]
                break

    history: list[BaseMessage] = []
    for message in messages:
        if not isinstance(message, AIMessage) or (
            policy.target == "opaque_items" and policy.matches(message)
        ):
            history.append(message)
            continue
        # The Responses serializer can restore item IDs from either the content
        # blocks or legacy additional_kwargs. Rebuild only the public conversation.
        history.append(
            message.model_copy(
                update={
                    "content": content_to_text(message.content),
                    "additional_kwargs": {},
                    "response_metadata": {},
                    "id": None,
                }
            )
        )
    return history


class OpenAICompatibleReasoningChat(FredChatOpenAI):
    """Keep the original LangChain clients, callbacks and tool message serializer."""

    @property
    def replay(self) -> ReasoningReplay | None:
        return getattr(self, "_fred_replay", None)

    def _get_request_payload(
        self,
        input_: LanguageModelInput,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> dict:
        policy = self.replay
        if not policy and not isinstance(self, MistralReasoningReplayChatOpenAI):
            return super()._get_request_payload(input_, stop=stop, **kwargs)
        messages = self._convert_input(input_).to_messages()
        if policy and policy.origin["wire"] == "openai_responses":
            messages = _responses_history(messages, policy, kwargs)
            payload = super()._get_request_payload(messages, stop=stop, **kwargs)
            reasoning = payload.get("reasoning")
            if isinstance(reasoning, dict) and reasoning.get("effort"):
                if policy.read_transport == "responses":
                    payload["reasoning"] = {"summary": "auto", **reasoning}
                if policy.target == "opaque_items":
                    include = payload.get("include") or []
                    if "reasoning.encrypted_content" not in include:
                        payload["include"] = [*include, "reasoning.encrypted_content"]
            return payload

        payload = super()._get_request_payload(messages, stop=stop, **kwargs)
        tools = bool(payload.get("tools"))
        if policy and policy.requires_tools and not tools:
            # DeepSeek includes historical reasoning in its prompt only with tools.
            policy = replace(policy, target=None)
        wire = payload.get("messages")
        if isinstance(wire, list):
            for source, entry in zip(messages, wire, strict=True):
                if isinstance(source, AIMessage):
                    _render_assistant(source, entry, policy, tools)
        return payload

    def _convert_chunk_to_generation_chunk(
        self,
        chunk: dict,
        default_chunk_class: type,
        base_generation_info: dict | None,
    ) -> ChatGenerationChunk | None:
        result = super()._convert_chunk_to_generation_chunk(
            chunk, default_chunk_class, base_generation_info
        )
        if result is not None and isinstance(result.message, AIMessageChunk):
            content = result.message.content
            if isinstance(content, list) and any(
                is_thinking_block(item) for item in content
            ):
                result.message.response_metadata["fred_thinking_deltas"] = True
            choices = chunk.get("choices") or chunk.get("chunk", {}).get("choices")
            if choices:
                if observe := getattr(self, "_observe_reasoning_delta", None):
                    observe(choices[0]["delta"])
                _capture_flat_reasoning(
                    result.message,
                    choices[0]["delta"],
                    self.replay.read_transport if self.replay else None,
                )
        return result

    def _create_chat_result(
        self,
        response: dict | OpenAIModel,
        generation_info: dict | None = None,
    ) -> ChatResult:
        result = super()._create_chat_result(response, generation_info)
        choices = (
            response["choices"]
            if isinstance(response, dict)
            else getattr(response, "choices", ())
        )
        for generation, choice in zip(result.generations, choices, strict=True):
            if isinstance(generation.message, AIMessage):
                fields = (
                    choice["message"] if isinstance(choice, dict) else choice.message
                )
                _capture_flat_reasoning(
                    generation.message,
                    fields,
                    self.replay.read_transport if self.replay else None,
                )
                store_reasoning(self, generation.message)
        return result


class _MistralToolHistoryChatOpenAI(OpenAICompatibleReasoningChat):
    """Repair historical tool calls for Mistral Chat Completions."""

    def _get_request_payload(
        self,
        input_: LanguageModelInput,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> dict:
        payload = super()._get_request_payload(input_, stop=stop, **kwargs)
        wire = payload.get("messages")
        if "max_completion_tokens" in payload:
            payload["max_tokens"] = payload.pop("max_completion_tokens")
        payload.pop("stream_options", None)
        if isinstance(wire, list):
            _sanitize_history_tool_names(wire, payload.get("tools") or [])
        return payload


class MistralReasoningReplayChatOpenAI(_MistralToolHistoryChatOpenAI):
    """`ChatOpenAI` that formats assistant history for Mistral Chat Completions."""


def _with_chat_adapter(model: _ChatModel, adapter: type[ChatOpenAI]) -> _ChatModel:
    adapted = model.model_copy()
    # The subclasses share ChatOpenAI's fields and reuse its configured clients.
    object.__setattr__(adapted, "__class__", adapter)
    return adapted


def with_mistral_reasoning_replay(model: _ChatModel) -> _ChatModel:
    if type(model) in (ChatOpenAI, FredChatOpenAI):
        return _with_chat_adapter(model, MistralReasoningReplayChatOpenAI)
    return model


def with_mistral_tool_history(model: _ChatModel) -> _ChatModel:
    if type(model) in (ChatOpenAI, FredChatOpenAI) and is_mistral_model_name(
        cast(ChatOpenAI, model).model_name
    ):
        return _with_chat_adapter(model, _MistralToolHistoryChatOpenAI)
    return model


def with_openai_reasoning(model: _ChatModel) -> _ChatModel:
    """Use in runtimes that can store and render model-native thought blocks."""
    if type(model) in (ChatOpenAI, FredChatOpenAI):
        return _with_chat_adapter(model, OpenAICompatibleReasoningChat)
    return model


def replays_native_reasoning(model: object) -> bool:
    """Return whether the history should keep reasoning blocks for this model."""

    if isinstance(model, OpenAICompatibleReasoningChat) and model.replay:
        return model.replay.target is not None
    return isinstance(model, MistralReasoningReplayChatOpenAI)
