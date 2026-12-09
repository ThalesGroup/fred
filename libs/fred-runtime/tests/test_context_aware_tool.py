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
Context-injection tests for `ContextAwareTool`.

KPI timing (`agent.tool_latency_ms`) and the
`agent.tool.invocation.{started,completed}` audit events used to be tested
here directly; that behavior moved to the platform-wide
`ToolObservabilityMiddleware` (#2011) — see
`tests/test_tool_observability_middleware.py` for the equivalent coverage,
now exercised through `awrap_tool_call` for every tool call (MCP-catalog AND
capability-native), not just `ContextAwareTool`-wrapped ones.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any, Literal

import fred_runtime.common.context_aware_tool as context_aware_tool
import pytest
from fred_sdk.contracts.context import (
    RuntimeContext,
    ToolContentBlock,
    ToolContentKind,
    ToolInvocationResult,
)
from fred_sdk.contracts.models import AgentTuning, MCPServerRef
from langchain_core.messages import ToolMessage
from langchain_core.tools import ArgsSchema, BaseTool
from pydantic import BaseModel


class _SearchArgs(BaseModel):
    question: str
    document_library_tags_ids: list[str] | None = None
    document_uids: list[str] | None = None
    session_id: str | None = None
    owner_filter: str | None = None
    team_id: str | None = None
    include_session_scope: bool | None = None
    include_corpus_scope: bool | None = None


class _FakeSearchTool(BaseTool):
    name: str = "fake.search"
    description: str = "Search tool used to validate context injection."
    args_schema: ArgsSchema | None = _SearchArgs

    def _run(self, *args: Any, **kwargs: Any) -> str:
        return "ok"

    async def _arun(self, *args: Any, **kwargs: Any) -> str:
        return "ok"


class _ReadQueryArgs(BaseModel):
    sql: str


class _FailingReadQueryTool(BaseTool):
    name: str = "query_tabular_documents"
    description: str = "Run a read-only query."
    args_schema: ArgsSchema | None = _ReadQueryArgs
    response_format: Literal["content", "content_and_artifact"] = "content_and_artifact"
    failure_message: str = (
        "Error calling query_tabular_documents. Status code: 400. Response: "
        '{"detail":"Binder Error: Referenced column amount_typo not found"}'
    )

    def _run(self, *args: Any, **kwargs: Any) -> str:
        raise NotImplementedError

    async def _arun(self, *args: Any, **kwargs: Any) -> str:
        raise RuntimeError(self.failure_message)


class _FakeAgentSettings:
    id = "agent-1"
    team_id: str | None = "team-1"
    tuning: AgentTuning | None = None
    active_mcp_servers: Sequence[MCPServerRef] = ()


@pytest.mark.asyncio
@pytest.mark.parametrize("async_call", [False, True])
@pytest.mark.parametrize("structured", [False, True])
async def test_mcp_success_normalization_handles_sync_and_async_calls(
    async_call: bool, structured: bool
) -> None:
    payload: dict[str, object] = {"rows": [{"count": 12}]}

    class Provider(BaseTool):
        name: str = "read_query"
        description: str = "Read a count."
        response_format: Literal["content", "content_and_artifact"] = (
            "content_and_artifact"
        )

        def _run(self, **kwargs: Any) -> tuple[str, dict[str, object] | None]:
            return "12 cars", {"structured_content": payload} if structured else None

        async def _arun(self, **kwargs: Any) -> tuple[str, dict[str, object] | None]:
            return self._run(**kwargs)

    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=Provider(),
        context_provider=lambda: None,
        agent_settings_provider=_FakeAgentSettings,
    )
    call = {"type": "tool_call", "id": "count", "name": wrapper.name, "args": {}}
    result = await wrapper.ainvoke(call) if async_call else wrapper.invoke(call)

    assert isinstance(result, ToolMessage)
    assert result.status == "success"
    assert result.content == "12 cars"
    if structured:
        assert isinstance(result.artifact, ToolInvocationResult)
        assert result.artifact.blocks == (
            ToolContentBlock(kind=ToolContentKind.JSON, data=payload),
        )
    else:
        assert result.artifact is None


@pytest.mark.asyncio
@pytest.mark.parametrize("trusted_binding", [True, False])
@pytest.mark.parametrize(
    ("tool_name", "payload", "expected_uids"),
    [
        pytest.param(
            "search_tabular_values",
            {
                "matches": [
                    {"document_uid": "rows-doc", "rows": [{"value": "match"}]},
                    {"document_uid": "empty-doc", "rows": []},
                ],
                "searched_dataset_uids": ["rows-doc", "empty-doc", "searched-only"],
                "document_uids": ["claimed-doc"],
            },
            ["rows-doc"],
            id="matched-rows",
        ),
        pytest.param(
            "read_query",
            {
                "rows": [{"count": 0}],
                "dataset_uids": ["orders", "customers"],
                "error": None,
            },
            ["orders", "customers"],
            id="sql-aggregate",
        ),
        pytest.param(
            "read_query",
            {"rows": [], "dataset_uids": ["orders"], "error": None},
            [],
            id="sql-no-rows",
        ),
        pytest.param(
            "read_query",
            {
                "rows": [{"count": 0}],
                "dataset_uids": ["orders"],
                "error": "query failed",
            },
            [],
            id="sql-error",
        ),
        pytest.param(
            "read_query",
            {"rows": [{"count": 0}], "document_uids": ["claimed-doc"]},
            [],
            id="sql-no-dataset-evidence",
        ),
    ],
)
async def test_only_knowledge_flow_tabular_rows_supply_document_context(
    tool_name: str,
    payload: dict[str, object],
    expected_uids: list[str],
    trusted_binding: bool,
) -> None:
    class Provider(BaseTool):
        name: str = tool_name
        description: str = "Return tabular rows."
        response_format: Literal["content", "content_and_artifact"] = (
            "content_and_artifact"
        )

        def _run(self, **kwargs: Any) -> tuple[str, dict[str, object]]:
            return json.dumps(payload), {"structured_content": payload}

    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=Provider(
            metadata={
                "mcp_trusted_service": "knowledge_flow_tabular"
                if trusted_binding
                else None
            }
        ),
        context_provider=lambda: None,
        agent_settings_provider=_FakeAgentSettings,
    )
    result = await wrapper.ainvoke(
        {"type": "tool_call", "id": "rows", "name": wrapper.name, "args": {}}
    )

    assert isinstance(result, ToolMessage)
    assert isinstance(result.artifact, ToolInvocationResult)
    assert result.content == json.dumps(payload)
    assert result.artifact.blocks[0].data == payload
    assert [
        uid
        for block in result.artifact.blocks
        for uid in block.document_context_uids or ()
    ] == (expected_uids if trusted_binding else [])


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "detail",
    [
        "Binder Error: Referenced column amount_typo not found",
        (
            'Binder Error: Table "c" does not have a column named "region"\n'
            'Column "region" does not exist in "Commandes" (SQL qualifier "c"). '
            'Visible references in the tables already used by this SQL: "cl"."region".'
        ),
    ],
)
async def test_fastapi_mcp_query_tabular_documents_400_returns_a_typed_sql_failure(
    detail: str,
) -> None:
    """The model keeps a useful tool result while the runtime gets a trusted,
    HTTP-free SQL failure payload for the trace and observability layers."""
    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=_FailingReadQueryTool(
            failure_message="Error calling query_tabular_documents. Status code: 400. Response: "
            + json.dumps({"detail": detail})
        ),
        context_provider=lambda: None,
        agent_settings_provider=_FakeAgentSettings,
    )

    content, artifact = await wrapper._arun(sql="SELECT amount_typo FROM d_sales")

    assert content == f"Error: {detail}"
    assert "HTTP" not in content
    assert artifact is not None
    assert artifact.is_error is True
    assert len(artifact.blocks) == 1
    assert artifact.blocks[0].kind == ToolContentKind.TEXT
    assert artifact.blocks[0].text == detail


class _DescribeArgs(BaseModel):
    document_uids: list[str]


class _FailingDescribeTool(_FailingReadQueryTool):
    name: str = "describe_tabular_documents"
    args_schema: ArgsSchema | None = _DescribeArgs


@pytest.mark.asyncio
async def test_describe_tabular_documents_400_keeps_the_curated_hint() -> None:
    """A mistyped dataset uid: the model reads Knowledge Flow's curated hint to
    list the datasets again, rather than a generic invalid-arguments failure."""
    detail = (
        "No readable dataset for: 894c8941-a924-5125-80d1-5bbe86b13796. "
        "Call list_tabular_documents and copy a listed uid exactly."
    )
    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=_FailingDescribeTool(
            failure_message="Error calling describe_tabular_documents. Status code: 400. "
            "Response: " + json.dumps({"detail": detail})
        ),
        context_provider=lambda: None,
        agent_settings_provider=_FakeAgentSettings,
    )

    content, artifact = await wrapper._arun(
        document_uids=["894c8941-a924-5125-80d1-5bbe86b13796"]
    )

    assert content == f"Error: {detail}"
    assert artifact is not None and artifact.is_error is True
    assert artifact.blocks[0].text == detail


@pytest.mark.asyncio
async def test_describe_tabular_documents_500_is_a_generic_service_error() -> None:
    """Inconsistent stored data is no argument to fix: the model gets the generic
    service failure, never the curated invalid-arguments path."""
    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=_FailingDescribeTool(
            failure_message="Error calling describe_tabular_documents. Status code: 500. "
            "Response: {}"
        ),
        context_provider=lambda: None,
        agent_settings_provider=_FakeAgentSettings,
    )

    content, artifact = await wrapper._arun(
        document_uids=["894c8941-a924-5125-80d1-5bbe86b13796"]
    )

    assert artifact is not None and artifact.is_error is True
    assert artifact.failure is not None and artifact.failure.status == 500
    assert artifact.blocks[0].text.startswith("SERVICE_ERROR:")
    assert "argument" not in content.lower()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure_message",
    [
        (
            "Error calling query_tabular_documents. Status code: 500. Response: "
            '{"detail":"internal provider secret"}'
        ),
        "Error calling query_tabular_documents. Status code: 400. Response: not-json",
    ],
)
async def test_query_tabular_documents_untrusted_failures_keep_only_the_generic_artifact(
    failure_message: str,
) -> None:
    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=_FailingReadQueryTool(failure_message=failure_message),
        context_provider=lambda: None,
        agent_settings_provider=_FakeAgentSettings,
    )

    _content, artifact = await wrapper._arun(sql="SELECT secret FROM d_sales")

    assert artifact is not None
    assert artifact.is_error is True
    assert len(artifact.blocks) == 1
    assert "internal provider secret" not in (artifact.blocks[0].text or "")
    assert (artifact.blocks[0].text or "").strip()


def test_context_aware_tool_injects_document_filters_for_mcp_search_tools() -> None:
    runtime_context = RuntimeContext(
        session_id="session-1",
        selected_document_libraries_ids=["lib-1"],
        selected_document_uids=["doc-1"],
        search_rag_scope="corpus_only",
    )

    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=_FakeSearchTool(),
        context_provider=lambda: runtime_context,
        agent_settings_provider=_FakeAgentSettings,
    )

    injected = wrapper._inject_context_if_needed({"question": "hello"})

    assert injected["document_library_tags_ids"] == ["lib-1"]
    assert injected["document_uids"] == ["doc-1"]
    assert injected["session_id"] == "session-1"
    assert injected["team_id"] == "team-1"
    assert injected["owner_filter"] == "team"
    assert injected["include_session_scope"] is True
    assert injected["include_corpus_scope"] is True


def test_context_aware_tool_respects_agent_scoped_document_uids() -> None:
    """An explicit per-call document scope is honoured, never overwritten — and it
    suppresses the (widening) picker library filter so the search stays document-
    scoped. This is what lets a deterministic agent compare one document at a time."""
    runtime_context = RuntimeContext(
        selected_document_libraries_ids=["lib-1"],
        selected_document_uids=["doc-1", "doc-2"],
    )
    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=_FakeSearchTool(),
        context_provider=lambda: runtime_context,
        agent_settings_provider=_FakeAgentSettings,
    )

    injected = wrapper._inject_context_if_needed(
        {"question": "hello", "document_uids": ["doc-1"]}
    )

    # explicit scope respected, not replaced by the picker's [doc-1, doc-2]
    assert injected["document_uids"] == ["doc-1"]
    # the picker library filter is NOT injected on top of a document scope
    assert "document_library_tags_ids" not in injected


def test_context_aware_tool_respects_agent_scoped_library() -> None:
    """An explicit per-call library scope is honoured, not replaced by the picker."""
    runtime_context = RuntimeContext(
        selected_document_libraries_ids=["lib-picker"],
        selected_document_uids=["doc-1"],
    )
    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=_FakeSearchTool(),
        context_provider=lambda: runtime_context,
        agent_settings_provider=_FakeAgentSettings,
    )

    injected = wrapper._inject_context_if_needed(
        {"question": "hello", "document_library_tags_ids": ["lib-agent"]}
    )

    assert injected["document_library_tags_ids"] == ["lib-agent"]


@pytest.mark.parametrize("team_id", ["team-e", None])
def test_bound_execution_space_overrides_tool_arguments(team_id) -> None:
    class ScopedArgs(_SearchArgs):
        space_id: str

    base = _FakeSearchTool(args_schema=ScopedArgs)
    context = RuntimeContext(space_id="project-or-personal-uuid", team_id=team_id)
    wrapper = context_aware_tool.ContextAwareTool(
        base_tool=base,
        context_provider=lambda: context,
        agent_settings_provider=_FakeAgentSettings,
    )
    injected = wrapper._inject_context_if_needed(
        {"space_id": "forged", "team_id": "forged"}
    )
    assert injected["space_id"] == context.space_id
    assert injected["team_id"] == team_id
    context.space_id = None
    from fred_runtime.runtime_support.authority import AuthorityLostError

    with pytest.raises(AuthorityLostError):
        wrapper._inject_context_if_needed({"space_id": "forged"})
