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
Core conversation message schema shared across Fred backends.

Why this module exists:
- ``agentic-backend`` and ``fred-runtime`` pods both need to construct, persist,
  and retrieve typed conversation messages
- defining the schema here in ``fred-core`` means both backends import from one
  canonical source without any layer-rule violation

How to use it:
- use ``ChatMessage`` as the unit of history storage and retrieval
- use ``Role`` and ``Channel`` to classify messages
- use the ``make_*`` factories for the most common message shapes

Example:
    from fred_core.history.history_schema import ChatMessage, Role, Channel, TextPart

    msg = ChatMessage(
        session_id="s1",
        exchange_id="ex1",
        rank=0,
        timestamp=datetime.now(timezone.utc),
        role=Role.user,
        channel=Channel.final,
        parts=[TextPart(text="Hello")],
    )

Note on MessagePart coverage:
- this module defines the core structural parts (text, code, image, tool_call,
  tool_result) that are sufficient for pod-agent history storage
- ``agentic-backend`` extends the part union with UI-specific types (LinkPart,
  GeoPart) in its own ``chat_schema`` module
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from enum import Enum, StrEnum
from typing import Annotated, Any, Dict, List, Literal, Optional, TypeAlias, Union

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    PrivateAttr,
    field_validator,
    model_validator,
)

from fred_core.store import VectorSearchHit

SESSION_BINDING_HEADER = "X-Fred-Session-Id"
OWNER_VISIBILITY_BATCH = 100

# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------


class Role(str, Enum):
    user = "user"
    assistant = "assistant"
    tool = "tool"
    system = "system"


class Channel(str, Enum):
    # Main response shown to the user
    final = "final"
    # Planned steps
    plan = "plan"
    # High-level reasoning summary
    thought = "thought"
    # Observations / tool logs not shown as the final answer
    observation = "observation"
    # Tool invocation record
    tool_call = "tool_call"
    # Tool invocation result
    tool_result = "tool_result"
    # Agent-level error (transport errors use a separate event type)
    error = "error"
    # Injected context, tips, HITL events
    system_note = "system_note"
    # Full structured record of a HITL pause (question + choices presented)
    hitl_request = "hitl_request"
    # User's selection after a HITL gate (choice_id + optional label)
    hitl_response = "hitl_response"


class FinishReason(str, Enum):
    """
    Why a model call ended, normalized across providers.

    Why this exists:
    - LangChain providers report this under different keys and vocabularies
      (OpenAI: response_metadata["finish_reason"] = "stop"/"length"/"tool_calls";
      Gemini/Vertex: "STOP"/"MAX_TOKENS", or "UNKNOWN_<n>" for an enum value the
      installed SDK doesn't recognize yet; Anthropic: response_metadata["stop_reason"]
      = "end_turn"/"max_tokens"/"tool_use") — the raw value is provider- and even
      SDK-version-dependent, so it can never be fully enumerated
    - a small, Fred-owned vocabulary with a deliberate ``other`` catch-all keeps
      this typed end-to-end (live SSE event and persisted history) without ever
      rejecting a value this build doesn't recognize
    """

    stop = "stop"
    length = "length"
    content_filter = "content_filter"
    tool_calls = "tool_calls"
    error = "error"
    other = "other"


# Raw provider values (lower-cased) known to map onto the Fred vocabulary above.
# Anything absent from this table — a new provider, a new SDK enum value, a typo —
# normalizes to FinishReason.other rather than failing validation.
_FINISH_REASON_ALIASES: Dict[str, FinishReason] = {
    "stop": FinishReason.stop,
    "end_turn": FinishReason.stop,  # Anthropic
    "stop_sequence": FinishReason.stop,  # Anthropic
    "length": FinishReason.length,
    "max_tokens": FinishReason.length,  # Anthropic, Gemini/Vertex
    "content_filter": FinishReason.content_filter,
    "safety": FinishReason.content_filter,  # Gemini/Vertex
    "recitation": FinishReason.content_filter,  # Gemini/Vertex
    "tool_calls": FinishReason.tool_calls,
    "tool_use": FinishReason.tool_calls,  # Anthropic
    "function_call": FinishReason.tool_calls,  # OpenAI legacy
    "error": FinishReason.error,  # Fred's own synthetic value (agent_app.py)
}


def coerce_finish_reason(raw: object) -> Optional[FinishReason]:
    """
    Normalize any raw finish-reason value (provider string, legacy DB value, or
    already-canonical) to a `FinishReason`, `None`, or `other`.

    Why this exists:
    - shared by `ChatMetadata`'s validator (write AND read, so a row persisted
      before this normalization existed still loads without error) and by
      `fred-runtime`'s `model_metadata.py` (so the live SSE event and the
      persisted history agree on the same value for the same turn)
    """
    if raw is None:
        return None
    if isinstance(raw, FinishReason):
        return raw
    return _FINISH_REASON_ALIASES.get(str(raw).strip().lower(), FinishReason.other)


class ToolFailureCode(StrEnum):
    """
    Closed vocabulary of tool failures, shared by every tool producer.

    Why this exists:
    - the tool result, the live runtime event and the persisted history must
      classify a failure the same way; the model-facing text guides the model
      and is never parsed to classify the failure
    """

    invalid_arguments = "invalid_arguments"
    # The person declined the proposed call: a decision, not an incident.
    not_approved = "not_approved"
    authentication_required = "authentication_required"
    resource_unavailable = "resource_unavailable"
    scope_refused = "scope_refused"
    rate_limited = "rate_limited"
    # A dependency refused the credentials or a setting of the component.
    misconfigured = "misconfigured"
    service_busy = "service_busy"
    timeout = "timeout"
    service_error = "service_error"
    unexpected = "unexpected"


class FailureOrigin(StrEnum):
    """
    Where a failure reported by Knowledge Flow comes from: Knowledge Flow itself
    or one of the dependencies it calls for a tool.

    Why this exists:
    - the code says what went wrong; the origin says which component to look at,
      so nobody has to read a log to find it
    """

    knowledge_flow = "knowledge_flow"
    object_storage = "object_storage"
    search_index = "search_index"
    database = "database"


class FailureReason(StrEnum):
    """
    What exactly a tool refused, when the code alone is too coarse for the person.

    Why this exists:
    - the runtime writes the person's sentence from this closed value, so a
      producer can make it precise without supplying any text
    """

    # The value is not a document uid: a file name, a path, a shortened uid.
    not_a_document_uid = "not_a_document_uid"
    # The turn reached its limit of calls to other agents: retrying in this
    # turn is refused too.
    delegation_limit_reached = "delegation_limit_reached"
    # An agent called by another agent cannot ask a person for an approval.
    approval_unavailable = "approval_unavailable"


# The one code each reason refines.
_REASON_CODES: Dict[FailureReason, ToolFailureCode] = {
    FailureReason.not_a_document_uid: ToolFailureCode.invalid_arguments,
    FailureReason.delegation_limit_reached: ToolFailureCode.rate_limited,
    FailureReason.approval_unavailable: ToolFailureCode.not_approved,
}


# The name of an environment variable; never its value.
SETTING_NAME_PATTERN = r"^[A-Z][A-Z0-9_]{0,63}$"

_ORIGIN_LABELS: Dict[FailureOrigin, str] = {
    FailureOrigin.knowledge_flow: "Knowledge Flow",
    FailureOrigin.object_storage: "The document storage used by Knowledge Flow",
    FailureOrigin.search_index: "The search index used by Knowledge Flow",
    FailureOrigin.database: "The database used by Knowledge Flow",
}


_HTTP_FAILURE_CODES: Dict[int, ToolFailureCode] = {
    401: ToolFailureCode.authentication_required,
    403: ToolFailureCode.resource_unavailable,
    404: ToolFailureCode.resource_unavailable,
    408: ToolFailureCode.timeout,
    429: ToolFailureCode.rate_limited,
    503: ToolFailureCode.service_busy,
    504: ToolFailureCode.timeout,
}


class ToolFailure(BaseModel):
    """
    Why one tool call failed: a code, plus the downstream HTTP status when one exists.

    How to use it:
    - ``ToolFailure.from_http_status(exc.status_code)`` for a downstream HTTP failure
    - ``ToolFailure(code=ToolFailureCode.invalid_arguments)`` when the tool itself
      refuses the call
    - ``origin`` and ``setting`` come only from Knowledge Flow's own report; the
      runtime believes no other server
    - ``message`` is the runtime's to write; a producer leaves it unset
    """

    model_config = ConfigDict(frozen=True)

    # In-process provenance only: remote JSON cannot authorize a diagnostic for
    # display or logging. The runtime sets these after filtering credentials;
    # serialization carries only the localized public message below.
    _runtime_messages: dict[str, str] = PrivateAttr(default_factory=dict)
    _runtime_log_fields: dict[str, object] = PrivateAttr(default_factory=dict)

    code: ToolFailureCode
    status: Optional[int] = None
    origin: Optional[FailureOrigin] = None
    # The setting to correct, only for ``misconfigured``.
    setting: Optional[str] = Field(default=None, pattern=SETTING_NAME_PATTERN)
    # Refines ``invalid_arguments`` when the tool knows what it refused.
    reason: Optional[FailureReason] = None
    # The person's sentence, in their language, shown verbatim. The runtime
    # writes it from the code when the failure leaves the turn, replacing any
    # value a tool or a dependency set; rows stored before it have none.
    message: Optional[str] = None

    @model_validator(mode="after")
    def _facets_fit_code(self) -> "ToolFailure":
        if self.setting is not None and self.code is not ToolFailureCode.misconfigured:
            raise ValueError("a setting names what to correct in a misconfiguration")
        if self.reason is not None and self.code is not _REASON_CODES.get(self.reason):
            raise ValueError("a reason refines the one code it belongs to")
        return self

    def platform_explanation(self) -> Optional[str]:
        """Fred's sentence for the model when the platform, not the request, failed.

        None when the failure names no origin or is not a platform problem; the
        caller keeps its own sentence then. Never a dependency's own text.
        """
        if self.origin is None:
            return None
        label = _ORIGIN_LABELS[self.origin]
        if self.code is ToolFailureCode.misconfigured:
            setting = f" (setting to check: {self.setting})" if self.setting else ""
            return (
                f"PLATFORM_MISCONFIGURED: {label} refused the credentials of "
                "Knowledge Flow. This is a platform configuration problem, not a "
                "problem with the user's request. Tell the user that an administrator "
                f"must correct the Knowledge Flow configuration{setting}. Do not retry."
            )
        if self.code is ToolFailureCode.service_busy:
            return (
                f"PLATFORM_UNAVAILABLE: {label} is unreachable. This is a platform "
                "availability problem, not a problem with the user's request. Tell "
                "the user to try again later and, if it persists, to ask an "
                "administrator to check this service."
            )
        return None

    @classmethod
    def from_http_status(
        cls, status: Optional[int], *, timed_out: bool = False
    ) -> "ToolFailure":
        """The one translation of a downstream HTTP status into a failure code.

        Any other 4xx is a refused request (``invalid_arguments``), any other 5xx
        a ``service_error``; no status at all is ``unexpected`` unless the call
        timed out.
        """
        if timed_out:
            code = ToolFailureCode.timeout
        elif status is None:
            code = ToolFailureCode.unexpected
        elif status in _HTTP_FAILURE_CODES:
            code = _HTTP_FAILURE_CODES[status]
        elif 400 <= status < 500:
            code = ToolFailureCode.invalid_arguments
        elif 500 <= status < 600:
            code = ToolFailureCode.service_error
        else:
            code = ToolFailureCode.unexpected
        return cls(code=code, status=status)


# ---------------------------------------------------------------------------
# Message parts
# ---------------------------------------------------------------------------


class TextPart(BaseModel):
    """
    Why this exists:
    - the most common message content; keeps the union discriminated by ``type``
    """

    type: Literal["text"] = "text"
    text: str


class CodePart(BaseModel):
    """
    Why this exists:
    - code snippets need language tagging so the UI can apply syntax highlighting
    """

    type: Literal["code"] = "code"
    language: Optional[str] = None
    code: str


class ImageUrlPart(BaseModel):
    """
    Why this exists:
    - agents can return image references that the UI should render inline
    """

    type: Literal["image_url"] = "image_url"
    url: str
    alt: Optional[str] = None


class ToolCallPart(BaseModel):
    """
    Why this exists:
    - tool invocations must be stored as structured records so the UI can display
      them in a timeline and analytics can aggregate tool usage

    How to use it:
    - ``args`` accepts a dict, a JSON string, or any scalar; it is always normalized
      to a dict before storage
    """

    type: Literal["tool_call"] = "tool_call"
    call_id: str
    name: str
    display_name: str | None = None
    args: Dict[str, Any]

    @field_validator("args", mode="before")
    @classmethod
    def _parse_args(cls, v: Any) -> Dict[str, Any]:
        if isinstance(v, dict):
            return v
        if isinstance(v, str):
            try:
                parsed = json.loads(v)
                if isinstance(parsed, dict):
                    return parsed
                return {"_raw": parsed}
            except Exception:
                return {"_raw": v}
        return {"_raw": str(v)}


class ToolResultPart(BaseModel):
    """
    Why this exists:
    - tool results must be stored alongside the call so history is self-contained
      for audit and replay

    How to use it:
    - ``content`` accepts str, dict, or list; non-str values are JSON-serialized
    - ``failure`` is ``None`` for a successful call
    """

    type: Literal["tool_result"] = "tool_result"
    call_id: str
    failure: Optional[ToolFailure] = None
    latency_ms: Optional[int] = None
    content: str
    # Read-only fork evidence, owned and purged with this history row.
    delegation_snapshot: Optional["DelegationSnapshot"] = None

    @field_validator("content", mode="before")
    @classmethod
    def _ensure_str(cls, v: Any) -> str:
        if isinstance(v, (dict, list)):
            return json.dumps(v, ensure_ascii=False)
        if not isinstance(v, str):
            return str(v)
        return v


class HitlChoiceRecord(BaseModel):
    """
    One option that was presented to the user in a HITL gate.

    Why this exists:
    - the full choice list must survive in history for audit and UI replay;
      storing only the question text loses the structured options that were shown
    """

    id: str
    label: str


class HitlPendingCallRecord(BaseModel):
    """
    One tool call a persisted HITL gate covers, mirroring the live event's
    ``PendingToolCall`` (fred-sdk ``contracts/runtime.py``). Kept as its own
    record here (rather than importing fred-sdk's) because ``fred-core`` sits
    below the sdk layer and must stay self-contained.
    """

    tool_call_id: str = ""
    tool_name: str
    args_preview: str = ""


class HitlRequestPart(BaseModel):
    """
    Full structured record of a HITL pause presented to the user.

    Why this exists:
    - the ``awaiting_human`` SSE event carries the complete gate definition
      (question, choices, stage, title); storing it verbatim lets audit logs
      show exactly what the agent asked and what options were available
    - the UI can reconstruct an interactive choice card from this record when
      replaying history, instead of showing a flat system note
    - ``interrupt_id``/``pending_calls`` (added alongside the
      original fields, 2026-08) are the resume identity + gated tool calls: the
      original fields alone let the UI SHOW a reconstructed card but never
      ANSWER it — a page reload while a gate was still open left the turn
      genuinely un-resumable and the gated tool call stuck rendering as
      "running" (no way to correlate it as awaiting confirmation). These make
      reconstruction after a reload fully interactive again, not just readable.

    How to use it:
    - one ``HitlRequestPart`` per ``awaiting_human`` event, stored in a
      ``Channel.hitl_request`` message with ``Role.system``
    """

    type: Literal["hitl_request"] = "hitl_request"
    stage: Optional[str] = None
    title: Optional[str] = None
    question: str
    choices: List[HitlChoiceRecord]
    free_text: bool = False
    interrupt_id: Optional[str] = None
    occurrence_id: Optional[str] = None
    pending_calls: List[HitlPendingCallRecord] = Field(default_factory=list)
    resume_status: Optional[Literal["pending", "unavailable", "unknown"]] = Field(
        default=None,
        description="Read-time availability; absent in stored history and older runtimes.",
    )


class HitlResponsePart(BaseModel):
    """
    User's selection after a HITL gate.

    Why this exists:
    - the resume payload (which option was picked, or what text was typed) is
      the user's half of the HITL exchange; omitting it from history breaks
      audit trails and makes replay incomplete
    - free-form input is stored in ``text`` rather than overloading
      ``choice_id``; old persisted rows remain readable as written

    How to use it:
    - one ``HitlResponsePart`` per HITL resume turn, stored in a
      ``Channel.hitl_response`` message with ``Role.user``
    - ``label`` is denormalized from the matching ``HitlChoiceRecord`` when
      known; it may be absent for free-text responses
    """

    type: Literal["hitl_response"] = "hitl_response"
    choice_id: Optional[str] = None
    text: Optional[str] = None
    skipped: bool = False
    occurrence_id: Optional[str] = None
    label: Optional[str] = None


MessagePart: TypeAlias = Annotated[
    Union[
        TextPart,
        CodePart,
        ImageUrlPart,
        ToolCallPart,
        ToolResultPart,
        HitlRequestPart,
        HitlResponsePart,
    ],
    Field(discriminator="type"),
]
"""
Discriminated union of all core message parts.

Note: ``agentic-backend`` extends this union with LinkPart and GeoPart in its
own ``chat_schema`` module. The fred-core version covers all parts needed for
pod-agent history storage.
"""


# ---------------------------------------------------------------------------
# Token usage and metadata
# ---------------------------------------------------------------------------


class ChatTokenUsage(BaseModel):
    """Token counts attached to an assistant message."""

    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    cache_read_tokens: int = 0
    cache_creation_tokens: int = 0


# Same bound as fred-sdk's `MAX_TURN_PROMPTS`, which this package cannot import.
MAX_COMMAND_PROMPTS = 16


class CommandPromptDescriptor(BaseModel):
    """One prompt command of a stored user turn, and where its text sits.

    Offsets are the client's string indices (UTF-16 code units), so they are
    never compared to the Python length of the turn's text.
    """

    model_config = ConfigDict(extra="allow")

    command: str = Field(min_length=1)
    prompt_id: Optional[str] = None
    prompt_name: Optional[str] = None
    draft_offset: int = Field(ge=0)
    text_offset: int = Field(ge=0)
    text_length: int = Field(ge=1)


# The `@` mention kinds a reader acts on; any other kind is kept and ignored.
MENTION_AGENT = "agent"


class MentionOccurrence(BaseModel):
    """Presentation at selection time; offsets use the draft's UTF-16 indices."""

    model_config = ConfigDict(frozen=True)

    name: str = Field(min_length=1)
    draft_offset: int = Field(ge=0)


class Mention(BaseModel):
    """Something the user picked with `@` in a message (#3799).

    An agent today; a document, a wiki page or a knowledge base later. The kind
    is open text so a stored message never fails to load on a kind its reader
    does not know yet: each reader acts on the kinds it handles.
    """

    model_config = ConfigDict(frozen=True)

    kind: str = Field(min_length=1, max_length=40)
    id: str = Field(min_length=1, max_length=200)
    # One identity may be picked repeatedly, including before and after a rename.
    # These client-supplied labels/positions never authorize or resolve an agent.
    occurrences: Optional[List[MentionOccurrence]] = None


class CommandDescriptor(BaseModel):
    """What a user turn ran, when it was launched by a prompt command.

    Side data: the turn's parts still hold the full assembled text, which is
    what replays to the model. This only says "render that turn as its
    command instead of its text". `prompt_id` is attribution, never a pointer
    to resolve at display time — a prompt is overwritten on edit and can be
    deleted.
    """

    model_config = ConfigDict(extra="allow")

    command: str
    appended_text: str = ""
    prompt_id: Optional[str] = None
    prompt_name: Optional[str] = None
    draft_text: Optional[str] = None
    draft_command_offset: Optional[int] = Field(default=None, ge=0)
    # Every prompt command of the turn; the single fields describe the first.
    prompts: Optional[List[CommandPromptDescriptor]] = Field(
        default=None, min_length=1, max_length=MAX_COMMAND_PROMPTS
    )


class TraceFailureCategory(str, Enum):
    """Bounded failure labels shared by operational metrics, chat history and traces."""

    CONTENT_POLICY_BLOCKED = "content_policy_blocked"
    HTTP_5XX = "http_5xx"
    HTTP_429 = "http_429"
    HTTP_400 = "http_400"
    HTTP_OTHER_4XX = "http_other_4xx"
    STREAM_INTERRUPTED = "stream_interrupted"
    TIMEOUT_OR_CONNECTION = "timeout_or_connection"
    CONTEXT_LIMIT = "context_limit"
    TOOL_OR_CAPABILITY = "tool_or_capability"
    INTERNAL_OR_UNKNOWN = "internal_or_unknown"


ContentNoticeKind: TypeAlias = Literal[
    "prompt_blocked", "output_filtered", "model_refusal", "content_blocked"
]
ContentPolicyReason: TypeAlias = Literal["thales_data_protection"]
ContentPolicyExplanation: TypeAlias = Literal["review_sharing", "contact_support"]
ContentInputKind: TypeAlias = Literal[
    "system_instructions",
    "current_message",
    "conversation_history",
    "tool_results",
    "model_input",
]
ContentDocumentUid: TypeAlias = Annotated[
    str, Field(min_length=1, max_length=255, pattern=r"^[A-Za-z0-9_-]+$")
]
MAX_CONTENT_DOCUMENTS = 5
ContentCategory: TypeAlias = Literal[
    "hate",
    "harassment",
    "self_harm",
    "sexual",
    "violence",
    "dangerous",
    "protected_material_code",
    "protected_material_text",
    "privacy",
    "prompt_attack",
    "blocklist",
    "illicit",
    "health",
    "financial",
    "legal",
]


class ContentNotice(BaseModel):
    """Fred's public, language-neutral description of a confirmed model stop."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    code: Literal["content_policy_blocked"] = "content_policy_blocked"
    kind: ContentNoticeKind
    categories: tuple[ContentCategory, ...] = Field(default=(), max_length=11)
    origin: Literal["user_message", "tool"] | None = None


class ContentPolicyContext(BaseModel):
    """Bounded provenance kept beside the notice for mixed runtime versions."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    system_instructions_are_origin: bool = False
    evaluated_inputs: tuple[ContentInputKind, ...] = Field(default=(), max_length=4)
    related_document_uids: tuple[ContentDocumentUid, ...] = Field(
        default=(), max_length=MAX_CONTENT_DOCUMENTS
    )
    tool_name: str | None = Field(default=None, min_length=1, max_length=128)


class ChatForkModelChoice(BaseModel):
    source_id: str
    upstream_model_id: str


class ChatForkSettings(BaseModel):
    """Inert composer choices; current admission must authorize them again."""

    ask_user: bool | None = None
    model_choice: ChatForkModelChoice | None = None
    reasoning: bool | None = None
    reasoning_effort: (
        Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"] | None
    ) = None
    search_policy: Literal["strict", "hybrid", "semantic"] | None = None
    search_rag_scope: Literal["corpus_only", "hybrid", "general_only"] | None = None
    include_session_scope: bool | None = None
    include_corpus_scope: bool | None = None
    deep_search: bool | None = None
    selected_document_libraries_ids: list[str] | None = None
    selected_document_uids: list[str] | None = None
    turn_options: dict[str, dict[str, JsonValue]] | None = None


class ChatMetadata(BaseModel):
    """
    Small structured metadata attached to each stored message.

    Why this exists:
    - analytics queries need model name, token counts, and agent identity without
      deserializing the full message parts
    - ``extra="allow"`` lets subclasses and external callers attach extra fields
      without breaking storage
    """

    model_config = ConfigDict(extra="allow")

    # Derived from the committed private anchor, never trusted from metadata_json.
    forkable: bool = False
    fork_settings: ChatForkSettings | None = None
    model: Optional[str] = None
    # The admitted offer identifies the source even when providers report the same alias.
    model_choice: ChatForkModelChoice | None = None
    token_usage: Optional[ChatTokenUsage] = None
    # Assistant-final rows: size of the context at the end of the turn, i.e.
    # the input_tokens of the turn's last model call (#2403). Persisted so a
    # reloaded conversation can recompute each turn's MARGINAL cost the same
    # way the live stream does — `token_usage` alone only says what was
    # billed, which re-counts the whole history once per model call.
    # Absent on runtimes where context growth is not measurable (Graph
    # agents, whose nodes do not share one growing context).
    context_tokens: Optional[int] = None
    agent_id: Optional[str] = None
    latency_ms: Optional[int] = None
    finish_reason: Optional[FinishReason] = None
    sources: List[VectorSearchHit] = Field(default_factory=list)
    # Assistant-final rows: the turn's chat parts, so a reloaded conversation
    # renders the same cards the live stream did. Raw objects because `UiPart` is
    # open. Full rationale: RUNTIME-EXECUTION-CONTRACT.md §8.59.
    ui_parts: List[Dict[str, Any]] = Field(default_factory=list)
    # User rows: set when the turn was launched by a prompt command. A reader
    # that does not know it renders the turn as plain text.
    command: Optional[CommandDescriptor] = None
    # User rows: what the user mentioned with `@` (#3799), as sent. A reader
    # shows the ones it can still name and ignores the others.
    mentions: Optional[List[Mention]] = None
    # Runtime-generated terminal error correlation, written only on error rows.
    support_error_ref: Optional[str] = Field(default=None, pattern=r"^[0-9a-f]{32}$")

    trace_failure_category: TraceFailureCategory | None = None
    content_notice: ContentNotice | None = None
    content_context: ContentPolicyContext | None = None
    content_policy_reason: ContentPolicyReason | None = None
    content_policy_explanation: ContentPolicyExplanation | None = None

    @field_validator("content_notice", mode="before")
    @classmethod
    def _read_legacy_notice(cls, value: Any) -> Any:
        # Keep notices written by earlier versions of the branch readable.
        retired = {"analysis_state", "explanation"}
        if isinstance(value, dict) and retired.intersection(value):
            return {key: item for key, item in value.items() if key not in retired}
        return value

    @field_validator("finish_reason", mode="before")
    @classmethod
    def _normalize_finish_reason(cls, v: Any) -> Optional[FinishReason]:
        return coerce_finish_reason(v)


# ---------------------------------------------------------------------------
# Message
# ---------------------------------------------------------------------------


class ChatMessage(BaseModel):
    """
    The unit of conversation history storage.

    Invariants:
    - ``rank`` strictly increases per ``session_id``
    - exactly one ``assistant``/``final`` per ``exchange_id``
    - tool_call and tool_result are separate messages (not buried in blocks)

    Why this exists:
    - a single, queryable row per message keeps history linear, auditable,
      and independent of the LangGraph checkpoint blob format
    """

    session_id: str
    exchange_id: str
    rank: int
    timestamp: datetime
    role: Role
    channel: Channel
    parts: List[MessagePart]
    metadata: ChatMetadata = Field(default_factory=ChatMetadata)


class DelegationSnapshot(BaseModel):
    """Retained delegation evidence; never a runnable child conversation."""

    status: Literal["copied", "partial", "unavailable"]
    messages: List[ChatMessage] = Field(default_factory=list, max_length=1000)
    # Historical Markdown remains unchanged. Only known structured destinations
    # acquire aliases, scoped by message rank to preserve distinct file versions.
    links: Dict[str, Dict[str, Optional[str]]] = Field(
        default_factory=dict, max_length=1000
    )


ToolResultPart.model_rebuild()
ChatMessage.model_rebuild()


# ---------------------------------------------------------------------------
# Factory helpers
# ---------------------------------------------------------------------------


def make_user_text(
    session_id: str,
    exchange_id: str,
    rank: int,
    text: str,
    *,
    command: Optional[CommandDescriptor] = None,
    mentions: Optional[List[Mention]] = None,
) -> ChatMessage:
    """
    Build a user message with a single TextPart.

    How to use it:
    - call once per user turn before invoking the runtime
    - pass `command` when the turn was launched by a prompt command; `text`
      is the assembled text either way, so the parts are identical
    """
    return ChatMessage(
        session_id=session_id,
        exchange_id=exchange_id,
        rank=rank,
        timestamp=datetime.now(timezone.utc),
        role=Role.user,
        channel=Channel.final,
        parts=[TextPart(text=text)],
        metadata=ChatMetadata(command=command, mentions=mentions or None),
    )


def make_assistant_final(
    session_id: str,
    exchange_id: str,
    rank: int,
    text: str,
    *,
    model: Optional[str] = None,
    model_choice: ChatForkModelChoice | None = None,
    usage: Optional[ChatTokenUsage] = None,
    sources: Optional[List[VectorSearchHit]] = None,
    ui_parts: Optional[List[Dict[str, Any]]] = None,
    finish_reason: Optional[str] = None,
    context_tokens: Optional[int] = None,
) -> ChatMessage:
    """
    Build the terminal assistant message for a turn.

    How to use it:
    - call after accumulating all assistant delta tokens into ``text``
    - ``context_tokens``: context size at turn end, see ``ChatMetadata``
    """
    return ChatMessage(
        session_id=session_id,
        exchange_id=exchange_id,
        rank=rank,
        timestamp=datetime.now(timezone.utc),
        role=Role.assistant,
        channel=Channel.final,
        parts=[TextPart(text=text)] if text else [],
        metadata=ChatMetadata(
            model=model,
            model_choice=model_choice,
            token_usage=usage,
            context_tokens=context_tokens,
            finish_reason=coerce_finish_reason(finish_reason),
            sources=sources or [],
            ui_parts=ui_parts or [],
        ),
    )


def make_tool_call(
    session_id: str,
    exchange_id: str,
    rank: int,
    call_id: str,
    name: str,
    args: Dict[str, Any],
    display_name: str | None = None,
) -> ChatMessage:
    """
    Build a tool-call record message.

    How to use it:
    - call when a ``ToolCallRuntimeEvent`` is received
    - model token usage is accounted for by the turn, not the tool call.
    """
    return ChatMessage(
        session_id=session_id,
        exchange_id=exchange_id,
        rank=rank,
        timestamp=datetime.now(timezone.utc),
        role=Role.assistant,
        channel=Channel.tool_call,
        parts=[
            ToolCallPart(
                call_id=call_id, name=name, args=args, display_name=display_name
            )
        ],
        metadata=ChatMetadata(),
    )


def make_tool_result(
    session_id: str,
    exchange_id: str,
    rank: int,
    call_id: str,
    content: str,
    *,
    failure: Optional[ToolFailure] = None,
    latency_ms: Optional[int] = None,
) -> ChatMessage:
    """
    Build a tool-result record message.

    How to use it:
    - call when a ``ToolResultRuntimeEvent`` is received
    """
    return ChatMessage(
        session_id=session_id,
        exchange_id=exchange_id,
        rank=rank,
        timestamp=datetime.now(timezone.utc),
        role=Role.tool,
        channel=Channel.tool_result,
        parts=[
            ToolResultPart(
                call_id=call_id,
                failure=failure,
                latency_ms=latency_ms,
                content=content,
            )
        ],
    )


def make_hitl_request(
    session_id: str,
    exchange_id: str,
    rank: int,
    *,
    question: str,
    choices: List[Dict[str, str]],
    stage: Optional[str] = None,
    title: Optional[str] = None,
    free_text: bool = False,
    interrupt_id: Optional[str] = None,
    occurrence_id: Optional[str] = None,
    pending_calls: Optional[List[Dict[str, str]]] = None,
) -> ChatMessage:
    """
    Build the HITL gate record from an ``awaiting_human`` SSE event.

    Why this exists:
    - the full gate definition (question + all presented options) must survive
      in history for audit and UI replay; a flat text note loses the choices
    - ``interrupt_id``/``pending_calls`` are the resume
      identity — persisting them (not just the display text) is what lets the
      UI reconstruct a FULLY INTERACTIVE prompt after a page reload while the
      gate is still open, not just a readable-but-dead one

    How to use it:
    - call when an ``awaiting_human`` runtime event is received
    - pass ``choices`` as the raw list of ``{id, label}`` dicts from the event
      payload; extra keys are ignored
    - pass ``interrupt_id``/``pending_calls`` straight from
      the same event's ``request`` (``HumanInputRequest``) — omit only for a
      caller that genuinely has none (e.g. a non-tool-approval gate)

    Example:
    - ``make_hitl_request(sid, xid, rank, question="Proceed?",
        choices=[{"id": "yes", "label": "Yes"}, {"id": "no", "label": "No"}])``
    """
    choice_records = [
        HitlChoiceRecord(id=c["id"], label=c.get("label", c["id"]))
        for c in choices
        if "id" in c
    ]
    pending_call_records = [
        HitlPendingCallRecord(
            tool_call_id=c.get("tool_call_id", ""),
            tool_name=c.get("tool_name", ""),
            args_preview=c.get("args_preview", ""),
        )
        for c in (pending_calls or [])
    ]
    return ChatMessage(
        session_id=session_id,
        exchange_id=exchange_id,
        rank=rank,
        timestamp=datetime.now(timezone.utc),
        role=Role.system,
        channel=Channel.hitl_request,
        parts=[
            HitlRequestPart(
                stage=stage,
                title=title,
                question=question,
                choices=choice_records,
                free_text=free_text,
                interrupt_id=interrupt_id,
                occurrence_id=occurrence_id,
                pending_calls=pending_call_records,
            )
        ],
    )


def make_hitl_response(
    session_id: str,
    exchange_id: str,
    rank: int,
    *,
    choice_id: Optional[str] = None,
    text: Optional[str] = None,
    skipped: bool = False,
    occurrence_id: Optional[str] = None,
    label: Optional[str] = None,
) -> ChatMessage:
    """
    Build the user's HITL selection record from a resume turn.

    Why this exists:
    - the user's choice is the second half of the HITL exchange; without it
      the audit record is incomplete and the UI cannot show what was selected

    How to use it:
    - call at the start of a HITL resume turn, before processing agent events
    - ``choice_id`` is the selected option id when one exists
    - ``text`` is the user's free-form answer or comment when one exists
    - ``occurrence_id`` pairs the response with the exact request when present
    - ``label`` is denormalized from the matching choice when known

    Example:
    - ``make_hitl_response(sid, xid, rank, choice_id="yes", label="Yes")``
    """
    return ChatMessage(
        session_id=session_id,
        exchange_id=exchange_id,
        rank=rank,
        timestamp=datetime.now(timezone.utc),
        role=Role.user,
        channel=Channel.hitl_response,
        parts=[
            HitlResponsePart(
                choice_id=choice_id,
                text=text,
                skipped=skipped,
                occurrence_id=occurrence_id,
                label=label,
            )
        ],
    )
