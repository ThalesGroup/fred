# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.
"""Normalize structured provider content-policy decisions at model boundaries."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from itertools import islice

import httpx
from fred_core.history.history_schema import (
    MAX_CONTENT_DOCUMENTS,
    ContentCategory,
    ContentInputKind,
    ContentNotice,
    ContentPolicyContext,
    ContentPolicyReason,
)
from fred_core.model.azure_chat import AzureFilteredCompletion
from fred_core.model.openai_chat import StructuredOpenAIRefusal
from fred_sdk.contracts.context import ToolInvocationResult
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_openai import AzureChatOpenAI, ChatOpenAI
from openai import APIStatusError, ContentFilterFinishReasonError

from fred_runtime.execution_errors import UserFacingExecutionError

from .llm_diagnostics import exception_chain

_AZURE = frozenset({"azure-openai", "azure-apim"})
_OPENAI = _AZURE | {"openai"}
_GEMINI = "vertex-ai"
_MAX_ERROR_BYTES = 16 * 1024
_DOCUMENT_UID = re.compile(r"[A-Za-z0-9_-]{1,255}")
_GEMINI_HARM_REASONS = frozenset(
    {"SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY"}
)
_GEMINI_PROMPT_BLOCKS = _GEMINI_HARM_REASONS | {"MODEL_ARMOR", "JAILBREAK"}
_GEMINI_OUTPUT_BLOCKS = _GEMINI_HARM_REASONS | {
    "RECITATION",
    "SPII",
    "IMAGE_PROHIBITED_CONTENT",
    "IMAGE_RECITATION",
}
_AZURE_CATEGORIES: dict[str, ContentCategory] = {
    "hate": "hate",
    "self_harm": "self_harm",
    "sexual": "sexual",
    "violence": "violence",
    "protected_material_code": "protected_material_code",
    "protected_material_text": "protected_material_text",
    "jailbreak": "prompt_attack",
    "custom_blocklists": "blocklist",
}
_GEMINI_CATEGORIES: dict[str, ContentCategory] = {
    "HARM_CATEGORY_HATE_SPEECH": "hate",
    "HARM_CATEGORY_HARASSMENT": "harassment",
    "HARM_CATEGORY_SEXUALLY_EXPLICIT": "sexual",
    "HARM_CATEGORY_DANGEROUS_CONTENT": "dangerous",
}
_MISTRAL_CATEGORIES: dict[str, ContentCategory] = {
    "sexual": "sexual",
    "selfharm": "self_harm",
    "violence_and_threats": "violence",
    "hate_and_discrimination": "hate",
    "pii": "privacy",
    "jailbreaking": "prompt_attack",
    "criminal": "illicit",
    "dangerous": "dangerous",
    "health": "health",
    "financial": "financial",
    "law": "legal",
}


class ContentPolicyError(UserFacingExecutionError):
    def __init__(
        self,
        notice: ContentNotice,
        *,
        context: ContentPolicyContext | None = None,
        reason: ContentPolicyReason | None = None,
    ) -> None:
        if notice.origin == "tool":
            message = "A tool blocked content in this turn."
        elif notice.kind == "model_refusal":
            message = "The model declined to answer."
        else:
            message = "The model provider blocked content in this turn."
        french = (
            "Un outil a bloqué du contenu dans ce tour."
            if notice.origin == "tool"
            else "Le modèle a refusé de répondre."
            if notice.kind == "model_refusal"
            else "Le fournisseur du modèle a bloqué du contenu dans ce tour."
        )
        super().__init__({"en": message, "fr": french})
        self.notice = notice
        self.context = context
        self.reason: ContentPolicyReason | None = reason


def content_policy_error_from_exception(
    exc: BaseException,
) -> ContentPolicyError | None:
    """Find the typed decision after model or tool middleware wraps it."""
    chain, _ = exception_chain(exc)
    return next((item for item in chain if isinstance(item, ContentPolicyError)), None)


def notice_from_exception(exc: BaseException) -> ContentNotice | None:
    error = content_policy_error_from_exception(exc)
    return error.notice if error is not None else None


def _mapping(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def _provider(model: BaseChatModel) -> str | None:
    configured = (model.metadata or {}).get("fred_model_provider")
    if isinstance(configured, str):
        return configured
    if isinstance(model, AzureChatOpenAI):
        return "azure-openai"
    if isinstance(model, ChatOpenAI):
        return "openai"
    return None


def _azure_categories(value: object) -> tuple[ContentCategory, ...]:
    fields = _mapping(value)
    return tuple(
        category
        for key, category in _AZURE_CATEGORIES.items()
        if _mapping(fields.get(key)).get("filtered") is True
    )


def _gemini_categories(value: object) -> tuple[ContentCategory, ...]:
    if not isinstance(value, (list, tuple)):
        return ()
    categories: dict[ContentCategory, None] = {}
    for item in value[:16]:
        rating = _mapping(item)
        raw = rating.get("category")
        if rating.get("blocked") is True and isinstance(raw, str):
            category = _GEMINI_CATEGORIES.get(raw)
            if category is not None:
                categories[category] = None
    return tuple(categories)


def _http_body(exc: APIStatusError | httpx.HTTPStatusError) -> dict:
    try:
        buffered = exc.response.content
        if len(buffered) > _MAX_ERROR_BYTES:
            return {}
        return _mapping(json.loads(buffered))
    except (httpx.ResponseNotRead, ValueError, RecursionError):
        return {}


def _azure_http(exc: APIStatusError | httpx.HTTPStatusError) -> ContentNotice | None:
    if exc.response.status_code != 400:
        return None
    envelope = _http_body(exc)
    body = _mapping(envelope.get("error", envelope))
    if body.get("code") != "content_filter":
        return None
    # APIM may expose an arbitrary prefix. Check the actual operation suffix.
    responses = exc.request.url.path.rstrip("/").endswith("/responses")
    param = body.get("param")
    if param != "prompt" and (not responses or param not in (None, "input")):
        return None
    inner = _mapping(body.get("innererror"))
    return ContentNotice(
        kind="prompt_blocked",
        categories=_azure_categories(inner.get("content_filter_result")),
    )


def _is_thales_data_protection(exc: APIStatusError | httpx.HTTPStatusError) -> bool:
    if exc.response.status_code != 422:
        return False
    body = _mapping(_http_body(exc).get("error"))
    return (
        body.get("type") == "Dataprotection"
        and body.get("code") == "Stopped"
        and body.get("param") == "scanDetected"
    )


def _mistral_categories(*decisions: object) -> tuple[ContentCategory, ...]:
    return tuple(
        category
        for key, category in _MISTRAL_CATEGORIES.items()
        if any(
            _mapping(_mapping(fields).get(key)).get("violated") is True
            for fields in decisions
        )
    )


def _mistral_direct_http(
    exc: APIStatusError | httpx.HTTPStatusError,
) -> ContentNotice | None:
    url = exc.request.url
    if (
        exc.response.status_code != 403
        or url.scheme != "https"
        or url.host != "api.mistral.ai"
        or url.port not in (None, 443)
        or url.path.rstrip("/") != "/v1/chat/completions"
    ):
        return None

    body = _http_body(exc)
    guardrails = body.get("guardrails")
    if body.get("type") != "guardrail_violation" or not isinstance(guardrails, list):
        return None

    verdicts = (
        _mapping(_mapping(guard).get("moderation_llm_v2")) for guard in guardrails[:16]
    )
    decisions = tuple(
        verdict.get("categories")
        for verdict in verdicts
        if verdict.get("action") == "block" and "error" not in verdict
    )
    if decisions:
        return ContentNotice(
            kind="prompt_blocked", categories=_mistral_categories(*decisions)
        )
    return None


def _mistral_http(exc: httpx.HTTPStatusError) -> ContentNotice | None:
    # Only reached for Fred's Mistral Model Garden route. Require the full
    # documented guardrail verdict; a generic 403 or evaluator failure is unrelated.
    if exc.response.status_code != 403:
        return None
    body = _http_body(exc)
    results = _mapping(_mapping(body.get("guardrails")).get("results"))
    moderation = _mapping(results.get("moderation_llm_v2"))
    if moderation.get("action") == "block" and moderation.get("violated") is True:
        return ContentNotice(
            kind="prompt_blocked",
            categories=_mistral_categories(moderation.get("decisions")),
        )
    return None


def content_document_uids(values: Iterable[object]) -> tuple[str, ...]:
    """Bound trusted references before they enter a public error envelope."""
    selected: dict[str, None] = {}
    for uid in values:
        if isinstance(uid, str) and _DOCUMENT_UID.fullmatch(uid):
            selected[uid] = None
            if len(selected) == MAX_CONTENT_DOCUMENTS:
                break
    return tuple(selected)


def _tool_document_uids(results: Sequence[ToolMessage]) -> Iterator[object]:
    for message in reversed(results):
        artifact = message.artifact
        if (
            not isinstance(artifact, ToolInvocationResult)
            or artifact.is_error
            or message.status == "error"
        ):
            continue
        if artifact.tool_ref in {
            "read_document",
            "summarize_document",
            "extract_from_document",
        }:
            yield from (
                block.data.get("document_uid")
                for block in islice(artifact.blocks, 32)
                if block.text and block.data
            )
        for block in islice(artifact.blocks, 32):
            if (document_uids := block.document_context_uids) is not None:
                yield from islice(document_uids, 128)
        yield from (hit.uid for hit in islice(artifact.sources, 32) if hit.content)


def _with_context(
    notice: ContentNotice,
    messages: Sequence[BaseMessage],
    *,
    has_other_inputs: bool,
    has_system_message: bool,
    conversation_messages: bool,
    reason: ContentPolicyReason | None = None,
) -> ContentPolicyError:
    """Describe the blocked call without promoting context to a known cause."""
    inputs: list[ContentInputKind] = []
    if has_system_message or any(isinstance(m, SystemMessage) for m in messages):
        inputs.append("system_instructions")
    last_human = next(
        (
            i
            for i in range(len(messages) - 1, -1, -1)
            if isinstance(messages[i], HumanMessage)
        ),
        None,
    )
    if conversation_messages and last_human is not None:
        inputs.append("current_message")
        if any(not isinstance(messages[i], SystemMessage) for i in range(last_human)):
            inputs.append("conversation_history")
    elif any(
        not isinstance(message, (SystemMessage, ToolMessage)) for message in messages
    ):
        inputs.append("model_input")
    tool_results = [m for m in messages if isinstance(m, ToolMessage)]
    if tool_results:
        inputs.append("tool_results")

    system_origin = False
    if (
        notice.kind == "prompt_blocked"
        and len(messages) == 1
        and not (has_other_inputs or has_system_message)
    ):
        message = messages[0]
        if (
            isinstance(message, (HumanMessage, SystemMessage))
            and isinstance(message.content, str)
            and not message.additional_kwargs
            and not message.name
        ):
            if isinstance(message, HumanMessage) and conversation_messages:
                notice = notice.model_copy(update={"origin": "user_message"})
            elif isinstance(message, SystemMessage):
                system_origin = True
    return ContentPolicyError(
        notice,
        context=ContentPolicyContext(
            system_instructions_are_origin=system_origin,
            evaluated_inputs=tuple(inputs),
            related_document_uids=content_document_uids(
                _tool_document_uids(tool_results)
            ),
        ),
        reason=reason,
    )


@contextmanager
def normalize_model_error(
    model: BaseChatModel,
    messages: Sequence[BaseMessage],
    *,
    has_other_inputs: bool = False,
    has_system_message: bool = False,
    conversation_messages: bool = True,
) -> Iterator[None]:
    try:
        yield
    except Exception as exc:
        provider = _provider(model)
        notice = None
        reason: ContentPolicyReason | None = None
        chain, _ = exception_chain(exc)
        for error in chain:
            if isinstance(error, ContentPolicyError):
                raise
            if (
                provider == "azure-apim"
                and isinstance(error, (APIStatusError, httpx.HTTPStatusError))
                and _is_thales_data_protection(error)
            ):
                notice = ContentNotice(kind="content_blocked")
                reason = "thales_data_protection"
            elif provider in _AZURE and isinstance(error, AzureFilteredCompletion):
                notice = ContentNotice(
                    kind="output_filtered",
                    categories=_azure_categories(error.filter_results),
                )
            elif provider in _OPENAI and isinstance(
                error, ContentFilterFinishReasonError
            ):
                choices = error.completion.choices[:16] if error.completion else ()
                categories: tuple[ContentCategory, ...] = ()
                if provider in _AZURE:
                    categories = tuple(
                        dict[ContentCategory, None].fromkeys(
                            category
                            for choice in choices
                            for category in _azure_categories(
                                getattr(choice, "content_filter_results", None)
                            )
                        )
                    )
                notice = ContentNotice(kind="output_filtered", categories=categories)
            elif provider in _OPENAI and isinstance(error, StructuredOpenAIRefusal):
                notice = ContentNotice(kind="model_refusal")
            elif provider in _AZURE and isinstance(
                error, (APIStatusError, httpx.HTTPStatusError)
            ):
                notice = _azure_http(error)
            elif provider == "openai" and isinstance(
                error, (APIStatusError, httpx.HTTPStatusError)
            ):
                notice = _mistral_direct_http(error)
            elif (
                provider == "vertex-ai-model-garden"
                and model._llm_type == "mistralai-chat"
                and isinstance(error, httpx.HTTPStatusError)
            ):
                notice = _mistral_http(error)
            if notice is not None:
                raise _with_context(
                    notice,
                    messages,
                    has_other_inputs=has_other_inputs,
                    has_system_message=has_system_message,
                    conversation_messages=conversation_messages,
                    reason=reason,
                ) from exc
        raise


def check_model_message(
    model: BaseChatModel,
    message: BaseMessage,
    messages: Sequence[BaseMessage],
    *,
    has_other_inputs: bool = False,
    has_system_message: bool = False,
    conversation_messages: bool = True,
) -> None:
    provider = _provider(model)
    metadata = message.response_metadata
    reason = metadata.get("finish_reason")
    notice = None
    if provider in _OPENAI:
        incomplete = _mapping(metadata.get("incomplete_details"))
        if reason == "content_filter" or incomplete.get("reason") == "content_filter":
            notice = ContentNotice(
                kind="output_filtered",
                categories=_azure_categories(metadata.get("content_filter_results"))
                if provider in _AZURE
                else (),
            )
        else:
            refusal = message.additional_kwargs.get("refusal")
            blocks = message.content
            if (isinstance(refusal, str) and refusal) or (
                isinstance(blocks, list)
                and any(_mapping(block).get("type") == "refusal" for block in blocks)
            ):
                notice = ContentNotice(kind="model_refusal")
    elif provider == _GEMINI:
        feedback = _mapping(metadata.get("prompt_feedback"))
        block_reason = feedback.get("block_reason")
        if isinstance(block_reason, str) and block_reason in _GEMINI_PROMPT_BLOCKS:
            notice = ContentNotice(
                kind="prompt_blocked",
                categories=_gemini_categories(feedback.get("safety_ratings")),
            )
        elif isinstance(reason, str) and reason in _GEMINI_OUTPUT_BLOCKS:
            notice = ContentNotice(
                kind="output_filtered",
                categories=_gemini_categories(metadata.get("safety_ratings")),
            )
    if notice is not None:
        raise _with_context(
            notice,
            messages,
            has_other_inputs=has_other_inputs,
            has_system_message=has_system_message,
            conversation_messages=conversation_messages,
        )
