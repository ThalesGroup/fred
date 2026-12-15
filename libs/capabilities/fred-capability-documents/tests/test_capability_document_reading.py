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

"""Paginated document reading, server-side extraction and their error handling."""

from __future__ import annotations

from importlib.metadata import EntryPoint
from typing import Any

import pytest
from fred_capability_documents.document_extract import DocumentExtractCapability
from fred_capability_documents.document_extract.capability import DocumentExtractConfig
from fred_capability_documents.document_read_common import (
    DEFAULT_PAGE_MAX_CHARS,
    DocumentReadConfig,
    resolve_page_max_chars,
)
from fred_capability_documents.document_verbatim import DocumentVerbatimCapability
from fred_runtime.capabilities import (
    CapabilityRegistry,
    build_capability_context,
)
from fred_runtime.capabilities.registry import FRED_CAPABILITIES_ENTRY_POINT_GROUP
from fred_runtime.integrations.v2_runtime.adapters import paginate_markdown
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    HitlGateRequest,
)
from fred_sdk.contracts.context import FailureReason, ToolFailure, ToolFailureCode
from fred_sdk.contracts.models import TeamScopePolicy
from fred_sdk.contracts.runtime import (
    DocumentExtractionPort,
    DocumentExtractionResult,
    DocumentMarkdownPort,
    DocumentMarkdownResult,
    DocumentPortCallError,
    DocumentScopeRefusedError,
    RuntimeServices,
)
from langchain_core.utils.function_calling import convert_to_openai_tool

_VERBATIM_EP = "fred_capability_documents.document_verbatim:DocumentVerbatimCapability"
_EXTRACT_EP = "fred_capability_documents.document_extract:DocumentExtractCapability"
# Document uids are UUIDs; the tools refuse anything else before calling.
_DOC = "7d0c5f6e-2b1a-4c3d-9e8f-0a1b2c3d4e5f"


def _identity() -> CapabilityIdentity:
    return CapabilityIdentity(user_id="u-1", session_id="s-1", team_id=None)


class _FakeMarkdownPort(DocumentMarkdownPort):
    """Fake port slicing a fixed document via the real pagination helper, so the
    tool's footer formatting is exercised against realistic `next_offset`s."""

    def __init__(self, full: str = "", error: Exception | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self._full = full
        self._error = error

    async def fetch_markdown(
        self, document_uid: str, *, offset: int = 0, max_chars: int = 8000
    ) -> DocumentMarkdownResult:
        self.calls.append(
            {"document_uid": document_uid, "offset": offset, "max_chars": max_chars}
        )
        if self._error is not None:
            raise self._error
        return paginate_markdown(
            document_uid=document_uid,
            full=self._full,
            offset=offset,
            max_chars=max_chars,
        )


class _FakeExtractionPort(DocumentExtractionPort):
    """Fake server-side extraction port recording calls, returning a canned
    consolidated result (or raising)."""

    def __init__(
        self,
        result: DocumentExtractionResult | None = None,
        error: Exception | None = None,
    ) -> None:
        self.calls: list[dict[str, Any]] = []
        self._result = result
        self._error = error

    async def extract(
        self, document_uid: str, *, instruction: str
    ) -> DocumentExtractionResult:
        self.calls.append({"document_uid": document_uid, "instruction": instruction})
        if self._error is not None:
            raise self._error
        return self._result or DocumentExtractionResult(
            document_uid=document_uid,
            extraction="- item one\n- item two",
            item_count=2,
            chunks_processed=3,
        )


def _services(port: _FakeMarkdownPort | None = None) -> RuntimeServices:
    return RuntimeServices(document_markdown=port or _FakeMarkdownPort())


def _extract_services(port: _FakeExtractionPort | None = None) -> RuntimeServices:
    return RuntimeServices(document_extraction=port or _FakeExtractionPort())


def _tools(cap: Any, ctx: CapabilityContext[Any, Any]) -> dict[str, Any]:
    middleware = cap.middleware(ctx)
    assert len(middleware) == 1
    return {t.name: t for t in middleware[0].tools}  # type: ignore[attr-defined]


async def _invoke(cap: Any, ctx: Any, name: str, args: dict[str, Any]):
    the_tool = _tools(cap, ctx)[name]
    return await the_tool.ainvoke(
        {"type": "tool_call", "name": name, "args": args, "id": "call-1"}
    )


def test_read_uid_guidance_reaches_provider_schema() -> None:
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(), config={}
    )
    schema = convert_to_openai_tool(_tools(cap, ctx)["read_document"])
    field = schema["function"]["parameters"]["properties"]["document_uid"]

    assert field["type"] == "string"
    assert "pattern" not in field
    description = field.get("description", "").lower()
    for guidance in ("unchanged", "search", "file name", "folder", "first"):
        assert guidance in description


# ---------------------------------------------------------------------------
# Pure pagination contract
# ---------------------------------------------------------------------------


def test_paginate_markdown_pages_and_signals_end() -> None:
    first = paginate_markdown(document_uid="d", full="abcdef", offset=0, max_chars=4)
    assert (first.text, first.offset, first.next_offset, first.total_chars) == (
        "abcd",
        0,
        4,
        6,
    )
    last = paginate_markdown(document_uid="d", full="abcdef", offset=4, max_chars=4)
    assert (last.text, last.next_offset) == ("ef", None)


def test_paginate_markdown_folds_tiny_tail_into_current_page() -> None:
    folded = paginate_markdown(
        document_uid="d", full=("A" * 100) + ("B" * 10), offset=0, max_chars=100
    )
    assert (folded.text, folded.next_offset) == ("A" * 100 + "B" * 10, None)

    paged = paginate_markdown(
        document_uid="d", full=("A" * 100) + ("B" * 11), offset=0, max_chars=100
    )
    assert (paged.text, paged.next_offset) == ("A" * 100, 100)


def test_paginate_markdown_clamps_bounds() -> None:
    # Negative offset starts at 0.
    assert (
        paginate_markdown(document_uid="d", full="abc", offset=-5, max_chars=2).offset
        == 0
    )
    # Offset past the end yields an empty final page, never an exception.
    past = paginate_markdown(document_uid="d", full="abc", offset=99, max_chars=2)
    assert (past.text, past.offset, past.next_offset) == ("", 3, None)
    # Non-positive max_chars falls back to the default (whole short doc fits).
    dflt = paginate_markdown(document_uid="d", full="abc", offset=0, max_chars=0)
    assert dflt.text == "abc" and dflt.next_offset is None


# ---------------------------------------------------------------------------
# Registration + boot invariant + team scope
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("cap_id", "ep_value", "cap_cls"),
    [
        ("document_verbatim", _VERBATIM_EP, DocumentVerbatimCapability),
        ("document_extract", _EXTRACT_EP, DocumentExtractCapability),
    ],
)
def test_registers_via_entry_point_and_boots(cap_id, ep_value, cap_cls) -> None:
    registry = CapabilityRegistry()
    entry = EntryPoint(
        name=cap_id, value=ep_value, group=FRED_CAPABILITIES_ENTRY_POINT_GROUP
    )
    assert registry.discover(entry_points=[entry]) == [cap_id]
    assert isinstance(registry.capability(cap_id), cap_cls)
    registry.validate(env={})


def test_both_register_together_and_validate() -> None:
    registry = CapabilityRegistry()
    registry.register(DocumentVerbatimCapability())
    registry.register(DocumentExtractCapability())
    registry.validate(env={})


def test_team_scope_defaults_to_admin_gated() -> None:
    assert DocumentVerbatimCapability.manifest.team_scope == TeamScopePolicy.ADMIN_GATED
    assert DocumentExtractCapability.manifest.team_scope == TeamScopePolicy.ADMIN_GATED


# ---------------------------------------------------------------------------
# read_document (verbatim) — tool behaviour + continuation footer
# ---------------------------------------------------------------------------


def test_verbatim_tool_registered() -> None:
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(), config={}
    )
    assert set(_tools(cap, ctx)) == {"read_document"}


@pytest.mark.asyncio
async def test_read_document_returns_page_and_continuation() -> None:
    # Page size 200 is the wire minimum resolve_page_max_chars clamps to, so the
    # document must exceed it to page. full=500 → first page 0..200, more remains.
    port = _FakeMarkdownPort(full="A" * 500)
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(port), config={}
    )

    msg = await _invoke(
        cap, ctx, "read_document", {"document_uid": _DOC, "max_chars": 200}
    )

    assert port.calls[0] == {"document_uid": _DOC, "offset": 0, "max_chars": 200}
    assert msg.content.startswith("AAAA")
    # The verbatim footer offers (not commands) continuation with the next offset.
    assert "More text remains" in msg.content
    assert "You have NOT seen the whole document yet" in msg.content
    assert "do not present this page as the complete document" in msg.content
    assert "offset=200" in msg.content
    # content_and_artifact: the same text must ride the artifact blocks too.
    assert msg.artifact.blocks[0].text == msg.content
    assert msg.artifact.blocks[0].data == {"document_uid": _DOC}
    assert msg.artifact.is_error is False


@pytest.mark.asyncio
async def test_read_document_signals_end_of_document() -> None:
    port = _FakeMarkdownPort(full="A" * 500)
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(port), config={}
    )

    msg = await _invoke(
        cap,
        ctx,
        "read_document",
        {"document_uid": _DOC, "offset": 400, "max_chars": 200},
    )
    assert "End of document" in msg.content


# ---------------------------------------------------------------------------
# extract_from_document — exhaustive continuation directive
# ---------------------------------------------------------------------------


def test_extract_tool_registered() -> None:
    cap = DocumentExtractCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_extract_services(), config={}
    )
    assert set(_tools(cap, ctx)) == {"extract_from_document"}


@pytest.mark.asyncio
async def test_extract_makes_one_server_side_call_and_returns_the_list() -> None:
    port = _FakeExtractionPort(
        DocumentExtractionResult(
            document_uid=_DOC,
            extraction="- req A\n- req B\n- req C",
            item_count=3,
            chunks_processed=5,
        )
    )
    cap = DocumentExtractCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_extract_services(port), config={}
    )

    msg = await _invoke(
        cap,
        ctx,
        "extract_from_document",
        {"document_uid": _DOC, "what_to_extract": "requirements"},
    )

    # Exactly one server-side call — no agent-side paging loop.
    assert port.calls == [{"document_uid": _DOC, "instruction": "requirements"}]
    assert msg.content == (
        "- req A\n- req B\n- req C\n\n"
        "[Document extraction: 3 matching items in 5 processed text chunks.]"
    )
    assert msg.artifact.blocks[0].text == msg.content
    assert msg.artifact.blocks[0].data == {"document_uid": _DOC}
    assert msg.artifact.is_error is False


@pytest.mark.asyncio
async def test_extract_reports_empty_result_clearly() -> None:
    port = _FakeExtractionPort(
        DocumentExtractionResult(
            document_uid=_DOC, extraction="", item_count=0, chunks_processed=3
        )
    )
    cap = DocumentExtractCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_extract_services(port), config={}
    )
    msg = await _invoke(
        cap,
        ctx,
        "extract_from_document",
        {"document_uid": _DOC, "what_to_extract": "penalties"},
    )
    assert "No items matching" in msg.content and "penalties" in msg.content
    assert "0 matching items in 3 processed text chunks" in msg.content
    assert msg.artifact.blocks[0].text == msg.content


@pytest.mark.asyncio
@pytest.mark.parametrize("extraction,item_count", [("- x", 1), ("", 0)])
async def test_extract_flags_truncation(extraction: str, item_count: int) -> None:
    port = _FakeExtractionPort(
        DocumentExtractionResult(
            document_uid=_DOC,
            extraction=extraction,
            item_count=item_count,
            truncated=True,
        )
    )
    cap = DocumentExtractCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_extract_services(port), config={}
    )
    msg = await _invoke(
        cap,
        ctx,
        "extract_from_document",
        {"document_uid": _DOC, "what_to_extract": "x"},
    )
    assert "middle content may be omitted" in msg.content
    assert msg.artifact.blocks[0].text == msg.content


@pytest.mark.asyncio
async def test_extract_missing_port_fails_loud() -> None:
    cap = DocumentExtractCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=RuntimeServices(), config={}
    )
    with pytest.raises(RuntimeError, match="document_extraction"):
        await _invoke(
            cap,
            ctx,
            "extract_from_document",
            {"document_uid": _DOC, "what_to_extract": "x"},
        )


# ---------------------------------------------------------------------------
# Config page cap, missing port, error shaping
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_page_cap_is_default_and_hard_bound() -> None:
    port = _FakeMarkdownPort(full="A" * 2000)
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=_services(port),
        config={"page_max_chars": 300},
    )

    # Caller asks for more than the cap → clamped down.
    await _invoke(cap, ctx, "read_document", {"document_uid": _DOC, "max_chars": 4000})
    assert port.calls[0]["max_chars"] == 300
    # Caller asks for nothing → the cap is the default.
    await _invoke(cap, ctx, "read_document", {"document_uid": _DOC})
    assert port.calls[1]["max_chars"] == 300
    # Caller asks under the cap → honored.
    await _invoke(cap, ctx, "read_document", {"document_uid": _DOC, "max_chars": 250})
    assert port.calls[2]["max_chars"] == 250


def test_resolve_page_max_chars_bounds() -> None:
    assert resolve_page_max_chars(None, None) == DEFAULT_PAGE_MAX_CHARS
    assert resolve_page_max_chars(None, 50) == 200
    assert resolve_page_max_chars(None, 999_999) == 50_000


@pytest.mark.asyncio
async def test_missing_markdown_port_fails_loud() -> None:
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=RuntimeServices(), config={}
    )
    with pytest.raises(RuntimeError, match="document_markdown"):
        await _invoke(cap, ctx, "read_document", {"document_uid": _DOC})


@pytest.mark.asyncio
async def test_403_failure_teaches_uid_recovery() -> None:
    port = _FakeExtractionPort(
        error=DocumentPortCallError("403 Forbidden", status_code=403)
    )
    cap = DocumentExtractCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_extract_services(port), config={}
    )

    msg = await _invoke(
        cap,
        ctx,
        "extract_from_document",
        {"document_uid": _DOC, "what_to_extract": "x"},
    )
    assert msg.artifact.failure == ToolFailure(
        code=ToolFailureCode.resource_unavailable, status=403
    )
    assert "opaque uid" in msg.content
    assert "not a file name or Workspace path" in msg.content
    # The recovery hint must also land in the artifact blocks (Graph agent path).
    assert msg.artifact.blocks[0].text == msg.content


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [403, 404])
async def test_read_refusal_gives_bounded_guidance_without_claiming_existence(
    status: int,
) -> None:
    marker = "private upstream body https://internal.invalid/token?secret=value"
    port = _FakeMarkdownPort(error=DocumentPortCallError(marker, status_code=status))
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(port), config={}
    )
    msg = await _invoke(cap, ctx, "read_document", {"document_uid": _DOC})

    assert msg.artifact.failure == ToolFailure(
        code=ToolFailureCode.resource_unavailable, status=status
    )
    assert "exact opaque uid" in msg.content
    # A folder_id from the tree is the observed wrong argument (2026-11-19).
    assert "'folder_id' designates a folder, never a document" in msg.content
    assert "does not establish whether the document exists" in msg.content
    assert "continue with accessible sources" in msg.content
    assert marker not in msg.content
    assert msg.artifact.blocks[0].text == msg.content


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("tool_name", "args"),
    [
        ("read_document", {}),
        ("extract_from_document", {"what_to_extract": "x"}),
    ],
)
async def test_a_file_name_is_refused_before_any_call(
    tool_name: str, args: dict[str, Any]
) -> None:
    # Observed 2026-11-19: a deep agent passed a Workspace file name.
    read_port, extract_port = _FakeMarkdownPort(), _FakeExtractionPort()
    services = RuntimeServices(
        document_markdown=read_port, document_extraction=extract_port
    )
    cap = (
        DocumentVerbatimCapability()
        if tool_name == "read_document"
        else DocumentExtractCapability()
    )
    ctx = build_capability_context(
        cap, identity=_identity(), services=services, config={}
    )
    msg = await _invoke(
        cap,
        ctx,
        tool_name,
        {"document_uid": "05-candidate-capabilities.md", **args},
    )

    assert read_port.calls == [] and extract_port.calls == []
    assert msg.artifact.failure == ToolFailure(
        code=ToolFailureCode.invalid_arguments,
        reason=FailureReason.not_a_document_uid,
    )
    assert "it looks like a file name, title, path or shortened uid" in msg.content
    assert "'uid' of the document entry in the document tree" in msg.content
    assert "never a 'folder_id'" in msg.content
    assert msg.artifact.blocks[0].text == msg.content


@pytest.mark.asyncio
@pytest.mark.parametrize("wrapped", [False, True], ids=["direct", "wrapped"])
@pytest.mark.parametrize("extract", [False, True], ids=["read", "extract"])
async def test_read_authority_loss_escapes_instead_of_becoming_an_artifact(
    wrapped: bool,
    extract: bool,
) -> None:
    stop = AuthorityLostError()
    error: Exception = stop
    if wrapped:
        try:
            raise stop
        except AuthorityLostError as exc:
            try:
                raise DocumentPortCallError("port wrapper") from exc
            except DocumentPortCallError as wrapper:
                error = wrapper
    cap = DocumentExtractCapability() if extract else DocumentVerbatimCapability()
    services = (
        _extract_services(_FakeExtractionPort(error=error))
        if extract
        else _services(_FakeMarkdownPort(error=error))
    )
    ctx = build_capability_context(
        cap, identity=_identity(), services=services, config={}
    )
    name = "extract_from_document" if extract else "read_document"
    args = {"document_uid": _DOC}
    if extract:
        args["what_to_extract"] = "requirements"
    with pytest.raises(AuthorityLostError):
        await _invoke(cap, ctx, name, args)


@pytest.mark.asyncio
async def test_scope_refusal_is_not_told_as_a_service_failure() -> None:
    """A refused uid must not read as a broken service, or the model retries it
    (and, worse, may report the document as empty)."""

    port = _FakeMarkdownPort(
        error=DocumentScopeRefusedError("out of scope", requested_uids=[_DOC])
    )
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(port), config={}
    )

    msg = await _invoke(cap, ctx, "read_document", {"document_uid": _DOC})
    assert msg.artifact.failure == ToolFailure(code=ToolFailureCode.scope_refused)
    assert "restricted this conversation" in msg.content
    assert "Knowledge Flow" not in msg.content
    assert msg.artifact.blocks[0].text == msg.content


@pytest.mark.asyncio
async def test_extract_scope_refusal_is_not_told_as_a_service_failure() -> None:
    port = _FakeExtractionPort(
        error=DocumentScopeRefusedError("out of scope", requested_uids=[_DOC])
    )
    cap = DocumentExtractCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_extract_services(port), config={}
    )

    msg = await _invoke(
        cap,
        ctx,
        "extract_from_document",
        {"document_uid": _DOC, "what_to_extract": "every risk"},
    )
    assert msg.artifact.failure == ToolFailure(code=ToolFailureCode.scope_refused)
    assert "restricted this conversation" in msg.content
    assert "Knowledge Flow" not in msg.content


@pytest.mark.asyncio
async def test_timeout_failure_names_the_document() -> None:
    port = _FakeMarkdownPort(
        error=DocumentPortCallError("read timeout", timed_out=True)
    )
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(port), config={}
    )

    msg = await _invoke(cap, ctx, "read_document", {"document_uid": _DOC})
    assert msg.artifact.failure == ToolFailure(code=ToolFailureCode.timeout)
    assert "timed out" in msg.content
    assert f"document_uid={_DOC}" in msg.content


@pytest.mark.asyncio
async def test_downstream_500_is_a_service_error_with_its_status() -> None:
    # The 2026-11-10 incident: Knowledge Flow answered read_document with a 500.
    port = _FakeMarkdownPort(
        error=DocumentPortCallError("server error", status_code=500)
    )
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(port), config={}
    )

    msg = await _invoke(cap, ctx, "read_document", {"document_uid": _DOC})
    assert msg.artifact.failure == ToolFailure(
        code=ToolFailureCode.service_error, status=500
    )
    assert "HTTP 500" in msg.content


def test_config_model_accepts_empty() -> None:
    assert DocumentReadConfig().page_max_chars is None


# ---------------------------------------------------------------------------
# document_extract HITL gate — token-heavy, so confirm by default
# ---------------------------------------------------------------------------


def _extract_hitl_request(config: dict[str, Any]) -> HitlGateRequest:
    ctx = build_capability_context(
        DocumentExtractCapability(),
        identity=_identity(),
        services=_extract_services(),
        config=config,
    )
    return HitlGateRequest(
        tool_call={"name": "extract_from_document", "args": {}, "id": "call-1"},
        tool=None,
        context=ctx,
    )


def test_extract_declares_configurable_hitl_gate() -> None:
    specs = list(DocumentExtractCapability().hitl_specs())
    assert len(specs) == 1
    assert specs[0].tool == "extract_from_document"
    # require=False + a `when` predicate — decided from resolved config at gate
    # time, not hardcoded (same pattern as document_summarize).
    assert specs[0].require is False
    assert specs[0].when is not None


def test_extract_confirmation_on_by_default() -> None:
    spec = list(DocumentExtractCapability().hitl_specs())[0]
    assert spec.when is not None
    assert spec.when(_extract_hitl_request({})) is True


def test_extract_confirmation_can_be_disabled_per_instance() -> None:
    spec = list(DocumentExtractCapability().hitl_specs())[0]
    assert spec.when is not None
    assert spec.when(_extract_hitl_request({"require_confirmation": False})) is False


def test_extract_config_defaults_confirmation_on() -> None:
    assert DocumentExtractConfig().require_confirmation is True


@pytest.mark.asyncio
async def test_a_platform_failure_tells_the_model_which_setting_and_not_the_request() -> (
    None
):
    from fred_core.history.history_schema import FailureOrigin

    failure = ToolFailure(
        code=ToolFailureCode.misconfigured,
        status=502,
        origin=FailureOrigin.object_storage,
        setting="KF_ARTIFACT_ACCESS_KEY",
    )
    port = _FakeMarkdownPort(
        error=DocumentPortCallError(
            "A dependency refused this service's configuration.",
            status_code=502,
            failure=failure,
        )
    )
    cap = DocumentVerbatimCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_services(port), config={}
    )
    msg = await _invoke(cap, ctx, "read_document", {"document_uid": _DOC})

    assert msg.artifact.failure == failure
    assert "document storage" in msg.content
    assert "not a problem with the user's request" in msg.content
    assert "KF_ARTIFACT_ACCESS_KEY" in msg.content


@pytest.mark.asyncio
async def test_extraction_server_failure_is_an_error_not_no_matches() -> None:
    cap = DocumentExtractCapability()
    port = _FakeExtractionPort(
        error=DocumentPortCallError("Internal Server Error", status_code=500)
    )
    ctx = build_capability_context(
        cap, identity=_identity(), services=_extract_services(port), config={}
    )
    msg = await _invoke(
        cap,
        ctx,
        "extract_from_document",
        {"document_uid": _DOC, "what_to_extract": "deadlines"},
    )
    assert msg.artifact.failure == ToolFailure(
        code=ToolFailureCode.service_error, status=500
    )
    assert "HTTP 500" in msg.content
    assert "No items matching" not in msg.content
    assert msg.artifact.blocks[0].text == msg.content


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["read", "summary", "extract"])
@pytest.mark.parametrize("attachment", [False, True])
async def test_direct_read_source_survives_tool_and_transport(operation, attachment):
    from fred_capability_documents.document_summarize import DocumentSummarizeCapability
    from fred_runtime.react.react_stream_adapter import merge_ui_parts
    from fred_sdk.contracts.context import LinkKind, LinkPart, ToolInvocationResult
    from fred_sdk.contracts.runtime import DocumentSummarizePort, DocumentSummaryResult

    source = LinkPart(
        kind=LinkKind.download if attachment else LinkKind.citation,
        href=f"/control-plane/v1/spaces/s/sessions/c/attachments/{_DOC}/content"
        if attachment
        else f"/documents/{_DOC}",
        title="Input.pdf" if attachment else "Document",
        document_uid=_DOC,
    )

    class Port(DocumentMarkdownPort, DocumentSummarizePort, DocumentExtractionPort):
        async def fetch_markdown(self, document_uid, **kwargs):
            return DocumentMarkdownResult(
                document_uid=document_uid,
                text="verbatim",
                offset=12,
                total_chars=20,
                source=source,
            )

        async def summarize(self, document_uid, **kwargs):
            return DocumentSummaryResult(
                document_uid=_DOC, summary="generated overview", source=source
            )

        async def extract(self, document_uid, **kwargs):
            return DocumentExtractionResult(
                document_uid=document_uid,
                extraction="- generated item",
                item_count=1,
                source=source,
            )

    port = Port()
    caps = {
        "read": DocumentVerbatimCapability,
        "summary": DocumentSummarizeCapability,
        "extract": DocumentExtractCapability,
    }
    names = {
        "read": "read_document",
        "summary": "summarize_document",
        "extract": "extract_from_document",
    }
    cap = caps[operation]()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(
            document_markdown=port, document_summarize=port, document_extraction=port
        ),
        config={},
    )
    args = {"document_uid": _DOC}
    if operation == "extract":
        args["what_to_extract"] = "all"
    message = await _invoke(cap, ctx, names[operation], args)
    artifact = ToolInvocationResult.model_validate_json(
        message.artifact.model_dump_json()
    )
    assert (
        artifact.sources == ()
    )  # No fabricated retrieval hit or generated source text.
    assert artifact.ui_parts == (source,)
    assert artifact.blocks[0].text == message.content
    assert artifact.blocks[0].data == {"document_uid": _DOC}
    assert source.href in message.content
    assert source.title in message.content
    assert merge_ui_parts(artifact.ui_parts, artifact.ui_parts) == (source,)
