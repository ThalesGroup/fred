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
`DocumentSummarizeCapability` (RFC §3, §10) — on-demand document summarization.

Why this module exists:
- `summarize_document` used to be bundled inside `document_access`, but its
  invocation is decided purely by the LLM from the tool docstring — there is
  no query-shaped config condition (unlike `list_document_tree`'s
  `team_documents`) that tells the runtime when the tool should even exist
  for an agent. This capability is its own admin-gated, per-agent opt-in (an
  agent selecting `document_access` does NOT get this tool for free) — the
  admission control that governs it today.
- commonly paired with `document_access` (its `list_document_tree` /
  `search_documents` hits are the usual source of the
  `document_uid` this tool's caller needs), but there is no runtime coupling:
  the uid can equally come from the conversation's attached-files list.

`hitl_specs()` (RFC §5.4) gates `summarize_document` behind human approval by
default — defense in depth alongside admission control (`ADMIN_GATED` below):
admission decides whether an agent can select this tool at all, HITL decides
whether each individual call still needs a human's proceed/cancel. The gate
is configurable per agent instance via `require_confirmation` (default
`True`), not hardcoded — an admin who has already reviewed and trusts this
agent's usage can turn it off. (#2179, ReAct V2 HITL resume dead-ending in a
409, blocked this until it was fixed — see `RUNTIME-EXECUTION-CONTRACT.md`.)

Doctrine (RFC §3.5, §3.8, §10) — same as `document_access`:
- the capability reaches the platform ONLY through the typed
  `RuntimeServices.document_summarize` port; the per-turn binding and the raw
  access token NEVER enter `CapabilityContext`
- the tool signature exposes ONLY LLM arguments; scope and identity reach the
  tool through the middleware closure, never the tool schema

Identifier hygiene (hard rule, shared with `document_access`): the
`document_uid` argument is an internal working identifier for the agent's own
tool calls. The docstring instructs the model to NEVER repeat it to the end
user — answers refer to documents by display name only.
"""

from __future__ import annotations

import time
from collections.abc import Sequence
from typing import Annotated

from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
    HitlGateRequest,
    HitlSpec,
)
from fred_sdk.contracts.context import (
    ToolContentBlock,
    ToolContentKind,
    ToolFailure,
    ToolInvocationResult,
)
from fred_sdk.contracts.models import FieldSpec, UIHints
from fred_sdk.contracts.runtime import (
    DocumentPortCallError,
    DocumentScopeRefusedError,
    DocumentSummaryResult,
    unwrap_run_stop_error,
)
from langchain_core.tools import BaseTool, tool
from pydantic import BaseModel, Field

from fred_capability_documents.document_read_common import (
    DOCUMENT_UID_DESCRIPTION,
    document_scope_refusal,
    document_uid_refusal,
)

_KF_SERVICE = "Knowledge Flow"

# Built-in default summary length when neither the caller (the LLM) nor the
# capability config specifies one.
DEFAULT_SUMMARIZE_MAX_CHARS = 5000
# Wire bounds of the Knowledge Flow endpoint's `max_chars` validation — clamp
# client-side so an out-of-range LLM value degrades gracefully instead of 422ing.
_SUMMARIZE_MAX_CHARS_BOUNDS = (200, 20_000)


def _clamp(value: int, bounds: tuple[int, int]) -> int:
    low, high = bounds
    return max(low, min(value, high))


def resolve_summarize_max_chars(cap: int | None, requested: int | None) -> int:
    """
    Resolve the effective summary length from the configured cap and the
    caller's request.

    The per-agent cap (`summarize_max_chars` config) is both the default (when
    the caller asks for nothing) and a hard upper bound on whatever the caller
    requests; without one, the built-in default applies and the caller's
    request is honored verbatim (within wire bounds).
    """

    default = cap if cap is not None else DEFAULT_SUMMARIZE_MAX_CHARS
    effective = requested if requested is not None else default
    if cap is not None:
        effective = min(effective, cap)
    return _clamp(effective, _SUMMARIZE_MAX_CHARS_BOUNDS)


def _document_tool_failure(
    *,
    tool_ref: str,
    action: str,
    exc: Exception,
    elapsed_s: float,
    document_uid: str | None = None,
) -> tuple[str, ToolInvocationResult]:
    """Turn any document tool-call failure into a non-empty, actionable error
    message plus a ``failure`` artifact.

    The v2 ReAct runtime surfaces ``ToolInvocationResult.failure`` directly to
    the user (and suppresses LLM hallucination), so a failing tool MUST return
    such a result instead of raising — a raised exception is re-raised by the
    default ``ToolNode`` handler, which leaves the tool call pending in the
    trace and yields an empty error detail to the UI.

    Transport detail (timeout, HTTP status) arrives via the SDK-typed
    `DocumentPortCallError` attributes the adapters stamp — this module never
    imports the adapter's HTTP stack.
    """

    err_type = type(exc).__name__
    raw = str(exc).strip()
    timed_out = bool(getattr(exc, "timed_out", False))
    status_code = getattr(exc, "status_code", None)

    if timed_out:
        cause = f"the {_KF_SERVICE} service timed out after {elapsed_s:.0f}s"
    elif status_code is not None:
        cause = f"the {_KF_SERVICE} service returned HTTP {status_code}"
    else:
        cause = f"the {_KF_SERVICE} service call failed after {elapsed_s:.0f}s"

    target = f" (document_uid={document_uid})" if document_uid else ""
    failure = (
        exc.failure
        if isinstance(exc, DocumentPortCallError)
        else ToolFailure.from_http_status(status_code, timed_out=timed_out)
    )
    platform = failure.platform_explanation()
    if platform:
        message = f"Could not {action}{target}: {platform}"
    else:
        detail = f": {raw}" if raw else ""
        message = f"Could not {action}{target}: {cause} [{err_type}{detail}]."
    return message, ToolInvocationResult(
        tool_ref=tool_ref,
        failure=failure,
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=message),),
    )


class DocumentSummarizeConfig(BaseModel):
    """
    Agent-creation / stored config of the document-summarize capability
    (RFC §3.2, #2177).
    """

    # Per-agent default AND hard cap for summarize_document's summary length
    # (chars). None = built-in default, caller's request honored verbatim.
    summarize_max_chars: int | None = Field(default=None, ge=200, le=20_000)
    # Whether summarize_document pauses for human proceed/cancel before each
    # call (RFC §5.4). Defaults to on — an admin who trusts this agent's
    # usage can turn it off per instance; see `hitl_specs()`.
    require_confirmation: bool = True


class DocumentSummarizeCapability(
    AgentCapability[DocumentSummarizeConfig, DocumentSummarizeConfig, EmptyModel]
):
    """
    On-demand document summarization, wired through the `document_summarize`
    port. Single tool, no chat controls, no turn options — see the module
    docstring for the admission/execution split with `document_access`.
    """

    manifest = CapabilityManifest(
        id="document_summarize",
        version="0.1.3",
        name="capability.document_summarize.name",
        description="capability.document_summarize.description",
        icon="summarize",
        config_fields=[
            FieldSpec(
                key="require_confirmation",
                type="boolean",
                title="capability.document_summarize.fields.require_confirmation.title",
                description="capability.document_summarize.fields.require_confirmation.description",
                default=True,
                ui=UIHints(group="safety"),
            ),
            FieldSpec(
                key="summarize_max_chars",
                type="integer",
                title="capability.document_summarize.fields.summarize_max_chars.title",
                description="capability.document_summarize.fields.summarize_max_chars.description",
                min=200,
                max=20_000,
                ui=UIHints(group="retrieval", advanced=True),
            ),
        ],
        # No new chat part / side panel / router / owned table.
        # team_scope intentionally left at the class default (ADMIN_GATED,
        # RFC §7, §8.3): unlike document_access's baseline search/tree, this
        # tool has no config-shaped trigger a user can reason about — a team
        # admin must explicitly enable it before any agent in that team can
        # even select it.
    )
    ConfigModel = DocumentSummarizeConfig

    def tools(
        self,
        ctx: CapabilityContext[DocumentSummarizeConfig, EmptyModel],
    ) -> Sequence[BaseTool]:
        """
        Build the single summarize tool, bound to the turn's typed context
        (RFC §3.2, §5). `AgentCapability.middleware()`'s default wraps this
        for `create_agent()`; no ReAct-loop-specific hook is needed.

        Return-convention note:
        kept as `@tool(..., response_format="content_and_artifact")` returning
        a `(content, ToolInvocationResult)` tuple — see `document_access`'s
        `tools()` docstring for the full rationale; identical constraint here.
        """

        config = ctx.config
        services = ctx.services
        summarize_cap = config.summarize_max_chars

        @tool("summarize_document", response_format="content_and_artifact")
        async def summarize_document(
            document_uid: Annotated[str, Field(description=DOCUMENT_UID_DESCRIPTION)],
            instruction: str | None = None,
            max_chars: int | None = None,
        ) -> tuple[str, ToolInvocationResult]:
            """Summarize the content of one already identified document.

            Discover its uid first if it is not available in context. A fresh
            model produces a selective overview (using map-reduce for large
            documents). Use read_document to check source wording and
            extract_from_document to collect information matching a criterion.

            `document_uid` MUST be the document's opaque uid, not its name or
            title. Get it from a prior search_documents hit's 'uid' field, from
            a document entry's 'uid' field in list_document_tree, or from the
            conversation's attached-files list (the bracketed value after the
            file name). If you only know a document's name, resolve its uid with
            one of those first — never pass the name here. The uid is an internal working
            identifier for YOUR tool calls only: NEVER repeat it in your answer
            to the user — always refer to the document by its display name.

            Pass `instruction` to steer the summary: focus area, what to look
            for, audience, tone, desired length — e.g. "summarize the main financial risks". Without it, you get a generic abstract.

            `max_chars` bounds the returned summary length; raise it for a more
            detailed summary, lower it for a terse one. Leave it unset to use
            the agent's configured default. The agent may also impose a hard
            maximum, in which case a larger request is clamped down to it.
            """

            port = services.document_summarize
            if port is None:
                raise RuntimeError(
                    "document_summarize: RuntimeServices.document_summarize is "
                    "not available on this execution path."
                )

            refusal = document_uid_refusal(
                tool_ref="summarize_document",
                action="summarize the document",
                document_uid=document_uid,
            )
            if refusal is not None:
                return refusal

            effective_max_chars = resolve_summarize_max_chars(summarize_cap, max_chars)
            started = time.monotonic()
            try:
                result: DocumentSummaryResult = await port.summarize(
                    document_uid,
                    instruction=instruction,
                    max_chars=effective_max_chars,
                )
            except DocumentScopeRefusedError as exc:
                return document_scope_refusal(
                    tool_ref="summarize_document",
                    action="summarize the document",
                    exc=exc,
                )
            except Exception as exc:
                run_stop = unwrap_run_stop_error(exc)
                if run_stop is not None:
                    raise run_stop from None
                message, artifact = _document_tool_failure(
                    tool_ref="summarize_document",
                    action="summarize the document",
                    exc=exc,
                    elapsed_s=time.monotonic() - started,
                    document_uid=document_uid,
                )
                # A non-UUID value is refused before the call, so a 403/404
                # here means a well-formed uid that is not a readable document:
                # a stale/foreign uid or a FOLDER's tag id from a
                # list_document_tree folder line (observed live, issue #2244).
                # Tell the model how to recover instead of letting it give up.
                if getattr(exc, "status_code", None) in (403, 404):
                    message += (
                        " Likely cause: document_uid was not the uid of a "
                        "readable document. Use a document's uid: it is in the "
                        "conversation's attached-files list (the bracketed "
                        "value after the file name), in a "
                        "search hit's 'uid' field, or a document entry's 'uid' "
                        "field in list_document_tree. A 'folder_id' identifies "
                        "a folder, not a document - summarize each "
                        "document listed under that folder instead. Then call "
                        "summarize_document again with a real document uid; "
                        "if other documents already summarized fine, continue "
                        "with those results. Do not repeat the uid to the "
                        "user."
                    )
                    # CAPAB-02: `_document_tool_failure` already baked the
                    # (shorter) pre-hint message into `artifact.blocks`; the
                    # recovery hint appended above must reach `blocks` too, or
                    # a Graph agent — which keeps only the artifact half of
                    # this return — loses exactly the guidance a model needs
                    # to self-correct and retry.
                    artifact = artifact.model_copy(
                        update={
                            "blocks": (
                                ToolContentBlock(
                                    kind=ToolContentKind.TEXT, text=message
                                ),
                            )
                        }
                    )
                return message, artifact
            # `blocks` carries the same summary text as `content` (CAPAB-02):
            # a Graph agent's plain-dict invocation keeps only the artifact
            # half of a `content_and_artifact` return.
            artifact = ToolInvocationResult(
                tool_ref="summarize_document",
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.TEXT,
                        text=result.summary,
                        data={"document_uid": document_uid} if result.summary else None,
                    ),
                ),
            )
            return result.summary, artifact

        return [summarize_document]

    def hitl_specs(self) -> Sequence[HitlSpec]:
        """
        `summarize_document` is gated by default, per instance configurable
        (#2177) — `require=False` defers to `_confirmation_required` instead
        of hardcoding the decision, the same `when`-predicate mechanism
        `document_access` already relies on for its own conditional scope
        fields (RFC §5.4). The predicate reads the resolved instance config
        fresh at gate time (`request.context.config`), so it always reflects
        the CURRENT `require_confirmation` value, not whatever was true when
        `hitl_specs()` itself was called (assembly time, no per-turn context
        yet).
        """

        return [
            HitlSpec(
                tool="summarize_document",
                require=False,
                when=_confirmation_required,
            )
        ]


def _confirmation_required(request: HitlGateRequest) -> bool:
    """Whether this agent instance still wants a human's proceed/cancel
    before `summarize_document` runs — the resolved `require_confirmation`
    config value (default `True`, see `DocumentSummarizeConfig`)."""

    return bool(request.context.config.require_confirmation)
