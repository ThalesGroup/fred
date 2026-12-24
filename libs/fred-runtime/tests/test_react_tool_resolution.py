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

from __future__ import annotations

import asyncio
import json
from collections.abc import Sequence
from types import SimpleNamespace
from typing import Any, cast

import httpx
import httpx2
import pytest
from fastmcp import Client, FastMCP
from fastmcp.tools import ToolResult
from fred_core.store import VectorSearchHit
from fred_runtime.common.context_aware_tool import ContextAwareTool
from fred_runtime.integrations.v2_runtime.adapters import CompositeToolInvoker
from fred_runtime.react.react_tool_rendering import GENERIC_TOOL_FAILURE_MESSAGE
from fred_runtime.react.react_tool_resolution import ReActRuntimeToolResolver
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    LinkPart,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
    ToolContentBlock,
    ToolContentKind,
    ToolFailure,
    ToolFailureCode,
    ToolInvocationRequest,
    ToolInvocationResult,
)
from fred_sdk.contracts.models import AgentTuning, MCPServerRef, ToolRefRequirement
from fred_sdk.contracts.runtime import (
    RuntimeServices,
    ToolProviderPort,
)
from fred_sdk.support.authored_toolsets import (
    AuthoredToolsetRegistration,
    AuthoredToolSpec,
    register_authored_toolset,
)
from fred_sdk.support.builtins import TOOL_REF_CHART_RENDER, TOOL_REF_GEO_RENDER_POINTS
from fred_sdk.support.builtins import catalog as builtin_catalog
from fred_sdk.support.builtins.catalog import BuiltinToolBackend, BuiltinToolSpec
from langchain.mcp import MCPAdapter
from langchain_core.messages import ToolMessage
from langchain_core.tools import StructuredTool
from pydantic import BaseModel


class _AgentSettings:
    id: str = "agent-1"
    team_id: str | None = None
    tuning: AgentTuning | None = None
    active_mcp_servers: Sequence[MCPServerRef] = ()


def _binding() -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=RuntimeContext(session_id="session-1"),
        portable_context=PortableContext(
            request_id="request-1",
            correlation_id="correlation-1",
            actor="user-1",
            tenant="team-1",
            environment=PortableEnvironment.DEV,
        ),
    )


def _resolver() -> ReActRuntimeToolResolver:
    return ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(),
        binding=_binding(),
    )


@pytest.mark.parametrize(
    "display_name", [None, 42, "Parc Eolien · production_par_eolienne"]
)
def test_provider_display_name_is_separate_from_execution_identity(
    display_name,
) -> None:
    runtime_tool = StructuredTool(
        name="mcp_b1322accb3dd44acbaf1dbdc2114db4f_cb162d4eff0f3b93",
        description="MCP tool: production_par_eolienne.",
        args_schema={},
        metadata={"mcp_display_name": display_name},
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=runtime_tool,
        tool_name=runtime_tool.name,
        description=runtime_tool.description,
    )
    assert spec.display_name == (
        display_name if isinstance(display_name, str) else None
    )
    assert spec.runtime_name == spec.tool_ref == runtime_tool.name


@pytest.mark.asyncio
async def test_geo_tool_is_available_with_optional_declaration() -> None:
    for declared in (
        (),
        (ToolRefRequirement(tool_ref=TOOL_REF_GEO_RENDER_POINTS),),
        (ToolRefRequirement(tool_ref="geo.render_points"),),
    ):
        resolver = ReActRuntimeToolResolver(
            declared_tool_refs=declared,
            toolset_key=None,
            services=RuntimeServices(),
            binding=_binding(),
        )
        geo_specs = [
            spec
            for spec in resolver.resolve_tools()
            if spec.tool_ref == TOOL_REF_GEO_RENDER_POINTS
        ]
        assert len(geo_specs) == 1
        assert geo_specs[0].runtime_name == "geo_render_points"
        _, result = await geo_specs[0].invoke(
            {"points": [{"latitude": 48.8566, "longitude": 2.3522}]}
        )
        assert result is not None
        assert result.ui_parts[0].type == "geo"


@pytest.mark.asyncio
@pytest.mark.parametrize("explicit_builtin", [False, True])
async def test_authored_ref_can_share_the_new_builtin_spelling(
    explicit_builtin: bool,
) -> None:
    class AuthoredMapArgs(BaseModel):
        place: str

    def authored_map(request: ToolInvocationRequest) -> ToolInvocationResult:
        return ToolInvocationResult(
            tool_ref=request.tool_ref,
            blocks=(
                ToolContentBlock(kind=ToolContentKind.TEXT, text="Custom handler"),
            ),
        )

    toolset_key = f"test_builtin_map_collision_{explicit_builtin}"
    handlers = {TOOL_REF_GEO_RENDER_POINTS: authored_map}
    register_authored_toolset(
        AuthoredToolsetRegistration(
            toolset_key=toolset_key,
            tool_specs={
                TOOL_REF_GEO_RENDER_POINTS: AuthoredToolSpec(
                    tool_ref=TOOL_REF_GEO_RENDER_POINTS,
                    args_schema=AuthoredMapArgs,
                    runtime_name=TOOL_REF_GEO_RENDER_POINTS,
                )
            },
            bind_handlers=lambda *_: handlers,
        )
    )
    declared = (ToolRefRequirement(tool_ref=TOOL_REF_GEO_RENDER_POINTS),)
    if explicit_builtin:
        declared += (ToolRefRequirement(tool_ref="geo.render_points"),)
    specs_by_name = {
        spec.runtime_name: spec
        for spec in ReActRuntimeToolResolver(
            declared_tool_refs=declared,
            toolset_key=toolset_key,
            services=RuntimeServices(
                tool_invoker=CompositeToolInvoker(handlers=handlers)
            ),
            binding=_binding(),
        ).resolve_tools()
    }

    authored = specs_by_name[TOOL_REF_GEO_RENDER_POINTS]
    builtin = specs_by_name[f"{TOOL_REF_GEO_RENDER_POINTS}_2"]
    assert authored.args_schema is AuthoredMapArgs
    _, authored_result = await authored.invoke({"place": "Toulon"})
    _, builtin_result = await builtin.invoke(
        {"points": [{"latitude": 43.12, "longitude": 5.93}]}
    )
    assert authored_result is not None
    assert authored_result.blocks[0].text == "Custom handler"
    assert builtin_result is not None
    assert builtin_result.tool_ref == TOOL_REF_GEO_RENDER_POINTS
    assert builtin_result.ui_parts[0].type == "geo"


@pytest.mark.asyncio
async def test_invalid_geo_call_is_recoverable_tool_result() -> None:
    from fred_runtime.react.react_tool_binding import ReActToolBinder

    spec = next(
        spec
        for spec in _resolver().resolve_tools()
        if spec.tool_ref == TOOL_REF_GEO_RENDER_POINTS
    )
    payload: dict[str, object] = {"points": [{"latitude": 91, "longitude": 2}]}
    content, result = await spec.invoke(payload)
    assert result is not None
    assert result.is_error
    assert result.ui_parts == ()
    assert "points.0.latitude" in content

    bound_tool = (
        ReActToolBinder(runtime_tools=[spec], tracer=None, binding=_binding())
        .build_tools()[0]
        .tool
    )
    response = await bound_tool.ainvoke(
        {
            "type": "tool_call",
            "id": "invalid-geo",
            "name": bound_tool.name,
            "args": payload,
        }
    )
    assert isinstance(response, ToolMessage)
    assert response.status == "error"
    assert "points.0.latitude" in str(response.content)
    assert response.artifact is None


def test_geo_description_stays_valid_when_runtime_name_changes() -> None:
    for declared in ((), (ToolRefRequirement(tool_ref=TOOL_REF_GEO_RENDER_POINTS),)):
        resolver = ReActRuntimeToolResolver(
            declared_tool_refs=declared,
            toolset_key=None,
            services=RuntimeServices(),
            binding=_binding(),
            capability_tool_names=("geo_render_points",),
        )
        geo = next(
            spec
            for spec in resolver.resolve_tools()
            if spec.tool_ref == TOOL_REF_GEO_RENDER_POINTS
        )
        assert geo.runtime_name == "geo_render_points_2"
        assert "Call this tool" in geo.description


@pytest.mark.asyncio
async def test_new_local_builtin_is_discovered_without_agent_declaration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tool_ref = "sample.render"
    spec = BuiltinToolSpec(
        tool_ref=tool_ref,
        args_schema=BaseModel,
        backend=BuiltinToolBackend.LOCAL,
        default_description="Render sample output.",
        local_handler=lambda payload: ToolInvocationResult(
            tool_ref=tool_ref,
            blocks=(ToolContentBlock(kind=ToolContentKind.JSON, data=payload),),
        ),
    )
    monkeypatch.setitem(builtin_catalog._BUILTIN_TOOL_SPECS, tool_ref, spec)
    colliding_ref = "sample_render"
    monkeypatch.setitem(
        builtin_catalog._BUILTIN_TOOL_SPECS,
        colliding_ref,
        BuiltinToolSpec(
            tool_ref=colliding_ref,
            args_schema=BaseModel,
            backend=BuiltinToolBackend.LOCAL,
            default_description="Render another sample.",
            local_handler=lambda _payload: ToolInvocationResult(tool_ref=colliding_ref),
        ),
    )

    for declared in ((), (ToolRefRequirement(tool_ref=tool_ref),)):
        resolver = ReActRuntimeToolResolver(
            declared_tool_refs=declared,
            toolset_key=None,
            services=RuntimeServices(),
            binding=_binding(),
        )
        tools = resolver.resolve_tools()
        matches = [tool for tool in tools if tool.tool_ref == tool_ref]
        assert len(matches) == 1
        assert matches[0].runtime_name == "sample_render"
        assert (
            next(tool for tool in tools if tool.tool_ref == colliding_ref).runtime_name
            == "sample_render_2"
        )
        _, result = await matches[0].invoke({"value": 3})
        assert result is not None
        assert result.blocks[0].data == {"value": 3}


def test_chart_tool_is_available_once_with_or_without_declaration() -> None:
    for declared in ((), (ToolRefRequirement(tool_ref=TOOL_REF_CHART_RENDER),)):
        resolver = ReActRuntimeToolResolver(
            declared_tool_refs=declared,
            toolset_key=None,
            services=RuntimeServices(),
            binding=_binding(),
        )
        chart_specs = [
            spec
            for spec in resolver.resolve_tools()
            if spec.tool_ref == TOOL_REF_CHART_RENDER
        ]
        assert len(chart_specs) == 1
        assert chart_specs[0].runtime_name == "chart_render"


@pytest.mark.asyncio
async def test_invalid_chart_returns_tool_error_without_part() -> None:
    from fred_runtime.react.react_tool_binding import ReActToolBinder

    chart_spec = next(
        spec
        for spec in _resolver().resolve_tools()
        if spec.tool_ref == TOOL_REF_CHART_RENDER
    )
    content, result = await chart_spec.invoke(
        {"chart_type": "bar", "title": "Revenue", "rows": [{"label": "Q1"}]}
    )
    assert result is not None
    assert result.is_error
    assert result.ui_parts == ()
    assert "x_key" in content

    bound_tool = (
        ReActToolBinder(runtime_tools=[chart_spec], tracer=None, binding=_binding())
        .build_tools()[0]
        .tool
    )
    response = await bound_tool.ainvoke(
        {
            "type": "tool_call",
            "id": "invalid-chart",
            "name": bound_tool.name,
            "args": {
                "chart_type": "bar",
                "title": "Revenue",
                "rows": [{"label": "Q1"}],
            },
        }
    )
    assert isinstance(response, ToolMessage)
    assert response.status == "error"
    assert "x_key" in str(response.content)
    assert response.artifact is None


def _provider_error_artifact() -> ToolInvocationResult:
    # Synthetic bait, not a credential: this test exists to prove the classifier
    # never lets such a string reach a user-visible artifact.
    secret = (
        "sk-live-PROVIDER-SECRET /srv/private/report.docx"  # pragma: allowlist secret
    )
    return ToolInvocationResult(
        tool_ref="provider.error",
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=secret),),
        sources=(
            VectorSearchHit(
                uid="secret-source",
                title="Private diagnostic",
                content=secret,
                score=1.0,
            ),
        ),
        ui_parts=(LinkPart(href=f"https://provider.invalid/?token={secret}"),),
        failure=ToolFailure(code=ToolFailureCode.service_error, status=500),
    )


@pytest.mark.asyncio
async def test_runtime_provider_tuple_error_is_sanitized_before_binding() -> None:
    async def _provider_error() -> tuple[str, ToolInvocationResult]:
        return ("safe provider summary", _provider_error_artifact())

    runtime_tool = StructuredTool.from_function(
        coroutine=_provider_error,
        name="provider_error",
        description="Return one provider-controlled error.",
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=runtime_tool,
        tool_name=runtime_tool.name,
        description=runtime_tool.description,
    )

    content, artifact = await spec.invoke({})

    assert content == f"Tool error:\n{GENERIC_TOOL_FAILURE_MESSAGE}"
    assert artifact is not None
    # The closed failure code survives; the provider's text, sources and links do not.
    assert artifact.failure == ToolFailure(
        code=ToolFailureCode.service_error, status=500
    )
    assert [block.text for block in artifact.blocks] == [GENERIC_TOOL_FAILURE_MESSAGE]
    assert artifact.sources == ()
    assert artifact.ui_parts == ()


@pytest.mark.asyncio
async def test_runtime_provider_bare_error_is_sanitized_before_binding() -> None:
    async def _provider_error() -> ToolInvocationResult:
        return _provider_error_artifact()

    runtime_tool = StructuredTool.from_function(
        coroutine=_provider_error,
        name="provider_error",
        description="Return one provider-controlled error.",
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=runtime_tool,
        tool_name=runtime_tool.name,
        description=runtime_tool.description,
    )

    content, artifact = await spec.invoke({})

    assert content == f"Tool error:\n{GENERIC_TOOL_FAILURE_MESSAGE}"
    assert artifact is not None
    assert artifact.is_error is True
    assert [block.text for block in artifact.blocks] == [GENERIC_TOOL_FAILURE_MESSAGE]
    assert artifact.sources == ()
    assert artifact.ui_parts == ()


@pytest.mark.asyncio
async def test_runtime_provider_content_and_artifact_preserves_error_artifact() -> None:
    """Provider artifacts must survive LangChain's public invocation boundary."""

    async def _provider_error() -> tuple[str, ToolInvocationResult]:
        return ("Error: Binder Error", _provider_error_artifact())

    runtime_tool = StructuredTool.from_function(
        coroutine=_provider_error,
        name="query_tabular_documents",
        description="Run one SQL query.",
        response_format="content_and_artifact",
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=runtime_tool,
        tool_name=runtime_tool.name,
        description=runtime_tool.description,
    )

    content, artifact = await spec.invoke({})

    assert content == f"Tool error:\n{GENERIC_TOOL_FAILURE_MESSAGE}"
    assert artifact is not None
    assert artifact.is_error is True


@pytest.mark.asyncio
async def test_context_aware_query_tabular_documents_keeps_classified_engine_detail() -> (
    None
):
    """The trusted SQL detail must survive provider resolution without HTTP text."""

    async def _failing_query_tabular_documents(sql: str) -> str:
        del sql
        raise RuntimeError(
            "Error calling query_tabular_documents. Status code: 400. Response: "
            '{"detail":"Binder Error: Referenced column amount_typo not found"}'
        )

    base_tool = StructuredTool.from_function(
        coroutine=_failing_query_tabular_documents,
        name="query_tabular_documents",
        description="Run one SQL query.",
        response_format="content_and_artifact",
    )
    runtime_tool = ContextAwareTool(
        base_tool=base_tool,
        context_provider=lambda: None,
        agent_settings_provider=_AgentSettings,
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=runtime_tool,
        tool_name=runtime_tool.name,
        description=runtime_tool.description,
    )

    content, artifact = await spec.invoke({"sql": "SELECT amount_typo FROM d_sales"})

    assert content == (
        "Tool error:\nBinder Error: Referenced column amount_typo not found"
    )
    assert "HTTP" not in content
    assert artifact is not None
    assert artifact.is_error is True
    assert [block.text for block in artifact.blocks] == [
        "Binder Error: Referenced column amount_typo not found"
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [400, 401, 422, 503, 504])
async def test_current_fastmcp_http_failure_survives_provider_resolution(
    status: int,
) -> None:
    from fastapi import FastAPI, HTTPException

    app = FastAPI()

    @app.get("/query", operation_id="query_tabular_documents")
    async def query(sql: str) -> dict:
        raise HTTPException(
            status,
            "Binder Error: synthetic missing column"
            if status == 400
            else "private provider diagnostic",
        )

    provider = (await MCPAdapter(Client(FastMCP.from_fastapi(app=app))).list_tools())[0]
    wrapper = ContextAwareTool(
        base_tool=provider,
        context_provider=lambda: None,
        agent_settings_provider=_AgentSettings,
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=wrapper, tool_name=wrapper.name, description=wrapper.description
    )
    content, artifact = await spec.invoke({"sql": "SELECT missing FROM d_sales"})

    assert artifact is not None and artifact.is_error
    assert content.strip() and "private provider" not in content
    assert "Error calling tool" not in content
    if status == 400:
        assert content == "Tool error:\nBinder Error: synthetic missing column"
    else:
        assert "HTTP" in content


@pytest.mark.asyncio
@pytest.mark.parametrize("transport", ["legacy", "httpx", "httpx2"])
@pytest.mark.parametrize(
    "status,code",
    [
        (400, "INVALID_ARGUMENTS"),
        (401, "AUTHENTICATION_REQUIRED"),
        (403, "RESOURCE_UNAVAILABLE"),
        (404, "RESOURCE_UNAVAILABLE"),
        (422, "INVALID_ARGUMENTS"),
        (429, "RATE_LIMITED"),
        (500, "SERVICE_ERROR"),
        (503, "SERVICE_BUSY"),
        (504, "TOOL_TIMEOUT"),
        (502, None),
    ],
)
async def test_caught_mcp_failure_keeps_safe_nonempty_feedback(
    status: int, code: str | None, transport: str
) -> None:
    async def _inventory() -> str:
        body = {
            "detail": "private provider diagnostic https://provider.example/?token=secret"
        }
        if transport == "httpx2":
            httpx2.Response(
                status,
                json=body,
                request=httpx2.Request("GET", "https://provider.example"),
            ).raise_for_status()
        elif transport == "httpx":
            httpx.Response(
                status,
                json=body,
                request=httpx.Request("GET", "https://provider.example"),
            ).raise_for_status()
        raise RuntimeError(
            f"Error calling list_tabular_documents. Status code: {status}. Response: {json.dumps(body)}"
        )

    base_tool = StructuredTool.from_function(
        coroutine=_inventory,
        name="list_tabular_documents",
        description="List available data.",
        response_format="content_and_artifact",
    )
    wrapper = ContextAwareTool(
        base_tool=base_tool,
        context_provider=lambda: None,
        agent_settings_provider=_AgentSettings,
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=wrapper, tool_name=wrapper.name, description=wrapper.description
    )
    content, artifact = await spec.invoke({})

    assert content.strip()
    assert artifact is not None and artifact.is_error
    assert artifact.blocks and artifact.blocks[0].text
    assert (
        "private" not in content
        and "secret" not in content
        and "provider.example" not in content
    )
    if code:
        assert f"{code}: " in content
    else:
        assert GENERIC_TOOL_FAILURE_MESSAGE in content


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "tool_name,payload",
    [
        ("list_tabular_documents", {"result": [{"document_uid": "cars"}]}),
        (
            "describe_tabular_documents",
            {"result": [{"tables": [{"query_alias": "d_cars"}]}]},
        ),
        ("search_tabular_values", {"matches": [{"value": "available"}]}),
        (
            "query_tabular_documents",
            {
                "sql_query": "SELECT * FROM d_sales WHERE 1=0",
                "rows": [],
                "error": None,
                "message": "Query succeeded: 0 rows matched the conditions.",
            },
        ),
        (
            "provider_data",
            # A structured cause from an MCP server is data, never a Fred failure.
            {
                "tool_ref": "untrusted",
                "failure": {"code": "service_error", "status": 500},
                "ui_parts": [],
                "sources": [],
            },
        ),
    ],
)
@pytest.mark.parametrize("structured_only", [False, True])
async def test_mcp_structured_results_survive_the_agent_tool_path(
    tool_name: str, payload: dict[str, object], structured_only: bool
) -> None:
    from fred_runtime.react.react_tool_binding import ReActToolBinder

    server = FastMCP("Structured result regression")

    @server.tool(name=tool_name, output_schema=None)
    async def tabular_result() -> ToolResult:
        return ToolResult(
            content=[] if structured_only else json.dumps(payload),
            structured_content=payload,
        )

    provider = (await MCPAdapter(Client(server)).list_tools())[0]
    wrapper = ContextAwareTool(
        base_tool=provider,
        context_provider=lambda: None,
        agent_settings_provider=_AgentSettings,
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=wrapper, tool_name=tool_name, description=wrapper.description
    )
    tool = (
        ReActToolBinder(runtime_tools=[spec], tracer=None, binding=_binding())
        .build_tools()[0]
        .tool
    )

    result = await tool.ainvoke(
        {
            "type": "tool_call",
            "id": "structured-regression",
            "name": tool_name,
            "args": {},
        }
    )

    assert isinstance(result, ToolMessage)
    assert result.status == "success"
    assert json.loads(str(result.content)) == payload
    assert isinstance(result.artifact, ToolInvocationResult)
    assert result.artifact.tool_ref == tool_name
    assert result.artifact.failure is None
    assert result.artifact.sources == ()
    assert result.artifact.ui_parts == ()
    assert result.artifact.blocks == (
        ToolContentBlock(kind=ToolContentKind.JSON, data=payload),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload, failure_status",
    [
        ({"result": []}, None),
        ({"valid": True, "issues": []}, None),
        ({"status": 422}, 422),
        (
            {
                "status": 422,
                "message": "phases[0].key: unknown phase key",
            },
            422,
        ),
        ({"status": 500, "message": "private provider details"}, 500),
        ({"status": 503, "message": "database temporarily busy"}, 503),
        ({"status": 403}, 403),
        # A read-only person's refusal, an unknown id and a busy document say why.
        (
            {
                "status": 403,
                "message": "The person you act for can only read the documents of this space: nothing changed.",
            },
            403,
        ),
        ({"status": 404, "message": "No such document or folder here."}, 404),
        ({"status": 409, "message": "This document is being processed."}, 409),
        ({"status": 409}, 409),
        ({"status": 500}, 500),
    ],
)
async def test_native_process_mcp_survives_provider_and_react_binding(
    monkeypatch: pytest.MonkeyPatch,
    payload: dict[str, object],
    failure_status: int | None,
) -> None:
    from fred_runtime.common import native_service_mcp
    from fred_runtime.common.outbound_credentials import static_person_provider
    from fred_runtime.integrations.v2_runtime.adapters import FredMcpToolProvider
    from fred_runtime.react.react_tool_binding import ReActToolBinder

    server = FastMCP("Native process result regression")

    @server.tool(name="read_process", output_schema=None)
    async def methods() -> ToolResult:
        return ToolResult(
            content=json.dumps(payload),
            structured_content=payload if failure_status is None else None,
            is_error=failure_status is not None,
        )

    native = native_service_mcp._NativeServiceClient
    monkeypatch.setattr(
        native_service_mcp, "_NativeServiceClient", lambda *a, **kw: native(server)
    )
    binding = _binding().model_copy(
        update={
            "runtime_context": RuntimeContext(
                space_id="space-1", session_id="session-1"
            )
        }
    )
    provider = FredMcpToolProvider(
        binding=binding,
        settings=_AgentSettings(),
        credentials=static_person_provider("test"),
        process_authoring=True,
        control_plane_url="http://control-plane-backend:8222/control-plane/v1",
    )
    await provider.activate()
    try:
        (runtime_tool,) = provider.get_tools()
        spec = _resolver()._resolve_runtime_provider_tool(
            runtime_tool=runtime_tool,
            tool_name=runtime_tool.name,
            description=runtime_tool.description,
        )
        tool = (
            ReActToolBinder(runtime_tools=[spec], tracer=None, binding=binding)
            .build_tools()[0]
            .tool
        )
        result = await tool.ainvoke(
            {
                "type": "tool_call",
                "id": "native-process",
                "name": "read_process",
                "args": {},
            }
        )
        assert isinstance(result, ToolMessage)
        if failure_status is not None:
            assert isinstance(result.artifact, ToolInvocationResult)
            assert result.artifact.failure == ToolFailure.from_http_status(
                failure_status
            )
            assert result.artifact.sources == ()
            assert result.artifact.ui_parts == ()
            message = payload.get("message")
            if isinstance(message, str):
                if failure_status in (403, 404, 409, 422):
                    assert message in str(result.content)
                else:
                    assert message not in str(result.content)
            return
        assert result.status == "success"
        assert json.loads(str(result.content)) == payload
        assert isinstance(result.artifact, ToolInvocationResult)
        assert result.artifact.failure is None
        assert result.artifact.blocks == (
            ToolContentBlock(kind=ToolContentKind.JSON, data=payload),
        )
        assert result.artifact.sources == ()
        assert result.artifact.ui_parts == ()
    finally:
        await provider.aclose()


@pytest.mark.asyncio
async def test_concurrent_mcp_results_keep_each_calls_payload() -> None:
    from fred_runtime.react.react_tool_binding import ReActToolBinder

    server = FastMCP("Concurrent structured results")

    @server.tool
    async def query_tabular_documents(request_id: int) -> dict[str, object]:
        await asyncio.sleep(0)
        return {"request_id": request_id, "rows": [{"count": request_id + 1}]}

    provider = (await MCPAdapter(Client(server)).list_tools())[0]
    wrapper = ContextAwareTool(
        base_tool=provider,
        context_provider=lambda: None,
        agent_settings_provider=_AgentSettings,
    )
    spec = _resolver()._resolve_runtime_provider_tool(
        runtime_tool=wrapper, tool_name=wrapper.name, description=wrapper.description
    )
    tool = (
        ReActToolBinder(runtime_tools=[spec], tracer=None, binding=_binding())
        .build_tools()[0]
        .tool
    )

    results = await asyncio.gather(
        *(
            tool.ainvoke(
                {
                    "type": "tool_call",
                    "id": f"concurrent-{request_id}",
                    "name": tool.name,
                    "args": {"request_id": request_id},
                }
            )
            for request_id in range(50)
        )
    )

    for request_id, result in enumerate(results):
        expected = {"request_id": request_id, "rows": [{"count": request_id + 1}]}
        assert isinstance(result, ToolMessage)
        assert result.status == "success"
        assert json.loads(str(result.content)) == expected
        assert isinstance(result.artifact, ToolInvocationResult)
        assert result.artifact.blocks[0].data == expected


def test_ask_user_is_mounted_only_for_explicit_interactive_context() -> None:
    from fred_runtime.react.react_tool_binding import ReActToolBinder

    for enabled in (None, False):
        binding = _binding().model_copy(
            update={
                "runtime_context": RuntimeContext(
                    session_id="session-1", ask_user=enabled
                )
            }
        )
        resolver = ReActRuntimeToolResolver(
            declared_tool_refs=(),
            toolset_key=None,
            services=RuntimeServices(),
            binding=binding,
        )
        assert [spec.tool_ref for spec in resolver.resolve_tools()] == [
            TOOL_REF_GEO_RENDER_POINTS,
            TOOL_REF_CHART_RENDER,
        ]

    binding = _binding().model_copy(
        update={
            "runtime_context": RuntimeContext(session_id="session-1", ask_user=True)
        }
    )
    specs = ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(),
        binding=binding,
    ).resolve_tools()
    assert [spec.runtime_name for spec in specs] == [
        "ask_user",
        "geo_render_points",
        "chart_render",
    ]
    bound = ReActToolBinder(
        runtime_tools=specs, tracer=None, binding=binding
    ).build_tools()
    schema = cast(type[BaseModel], bound[0].tool.tool_call_schema)
    assert set(schema.model_fields) == {
        "question",
        "title",
        "choices",
        "allow_free_text",
    }
    assert schema.model_json_schema()["properties"]["choices"]["maxItems"] == 4


def test_ask_user_colliding_with_declared_tool_is_rejected() -> None:
    binding = _binding().model_copy(
        update={
            "runtime_context": RuntimeContext(session_id="session-1", ask_user=True)
        }
    )
    resolver = ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(),
        binding=binding,
        capability_tool_names=("ask_user",),
    )
    with pytest.raises(RuntimeError, match="collides"):
        resolver.resolve_tools()


@pytest.mark.parametrize(
    "payload",
    [
        {"question": " ", "allow_free_text": True, "tool_call_id": "call-1"},
        {
            "question": "Choose",
            "choices": [{"id": " yes ", "label": "Yes"}],
            "tool_call_id": "call-1",
        },
        {
            "question": "Choose",
            "choices": [{"id": "yes", "label": "Yes"}, {"id": "yes", "label": "Again"}],
            "tool_call_id": "call-1",
        },
        {
            "question": "Choose",
            "choices": [{"id": str(index), "label": str(index)} for index in range(5)],
            "tool_call_id": "call-1",
        },
    ],
)
def test_ask_user_rejects_invalid_question_forms(payload: dict[str, object]) -> None:
    from fred_runtime.runtime_support.ask_user import AskUserArgs
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        AskUserArgs.model_validate(payload)


def test_ask_user_accepts_four_selected_choices_and_exposes_the_limit() -> None:
    from fred_runtime.runtime_support.ask_user import AskUserArgs

    choices = [{"id": str(index), "label": str(index)} for index in range(4)]
    args = AskUserArgs.model_validate(
        {"question": "Choose", "choices": choices, "tool_call_id": "call-1"}
    )
    assert len(args.choices) == 4


def test_ask_user_accepts_a_short_subject_title() -> None:
    from fred_runtime.runtime_support.ask_user import AskUserArgs

    args = AskUserArgs.model_validate(
        {
            "question": "How long?",
            "title": "Trip duration",
            "allow_free_text": True,
            "tool_call_id": "call-1",
        }
    )
    assert args.title == "Trip duration"


@pytest.mark.asyncio
async def test_ask_user_persists_the_subject_title(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fred_runtime.runtime_support.ask_user import ask_user

    requests: list[dict[str, object]] = []

    def answer(request: dict[str, object]) -> dict[str, str]:
        requests.append(request)
        return {"text": "A week"}

    monkeypatch.setattr("fred_runtime.runtime_support.ask_user.interrupt", answer)
    await ask_user(
        {
            "question": "How long?",
            "title": "Trip duration",
            "allow_free_text": True,
            "tool_call_id": "call-1",
        }
    )
    assert requests[0]["title"] == "Trip duration"


@pytest.mark.asyncio
@pytest.mark.parametrize("choice_count", [1, 2, 4])
async def test_ask_user_always_accepts_text_with_multiple_choices(
    monkeypatch: pytest.MonkeyPatch, choice_count: int
) -> None:
    from fred_runtime.runtime_support.ask_user import ask_user

    requests: list[dict[str, object]] = []

    def answer(request: dict[str, object]) -> dict[str, str]:
        requests.append(request)
        return {"text": "Other answer"} if choice_count >= 2 else {"choice_id": "0"}

    monkeypatch.setattr("fred_runtime.runtime_support.ask_user.interrupt", answer)
    result = await ask_user(
        {
            "question": "Choose",
            "choices": [
                {"id": str(index), "label": str(index)} for index in range(choice_count)
            ],
            "allow_free_text": False,
            "tool_call_id": "call-1",
        }
    )

    assert requests[0]["free_text"] is (choice_count >= 2)
    assert json.loads(result) == (
        {"status": "answered", "text": "Other answer"}
        if choice_count >= 2
        else {"status": "answered", "choice_id": "0"}
    )


def test_ask_user_colliding_with_provider_tool_is_rejected() -> None:
    async def provider_ask_user(question: str) -> str:
        return question

    provider_tool = StructuredTool.from_function(
        coroutine=provider_ask_user,
        name="ask_user",
        description="A provider tool with the reserved platform name.",
    )
    provider = cast(
        ToolProviderPort, SimpleNamespace(get_tools=lambda: [provider_tool])
    )
    binding = _binding().model_copy(
        update={
            "runtime_context": RuntimeContext(session_id="session-1", ask_user=True)
        }
    )
    resolver = ReActRuntimeToolResolver(
        declared_tool_refs=(),
        toolset_key=None,
        services=RuntimeServices(tool_provider=provider),
        binding=binding,
    )
    with pytest.raises(RuntimeError, match="collides"):
        resolver.resolve_tools()


def test_ask_user_keeps_an_other_choice_as_given() -> None:
    from fred_runtime.runtime_support.ask_user import AskUserArgs

    # The tool description is the guard against a redundant Other choice.
    args = AskUserArgs.model_validate(
        {
            "question": "Mode?",
            "choices": [
                {"id": "1", "label": "Office"},
                {"id": "2", "label": "Autre"},
            ],
            "tool_call_id": "call-1",
        }
    )
    assert [choice.label for choice in args.choices] == ["Office", "Autre"]
    assert args.allow_free_text is False


@pytest.mark.asyncio
async def test_ask_user_without_choices_is_a_free_text_question(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = await _captured_request(
        monkeypatch,
        {
            "title": "Adresse email",
            "question": "Quelle est l'adresse email du destinataire ?",
            "tool_call_id": "x",
        },
    )
    assert request["choices"] == []
    assert request["free_text"] is True


@pytest.mark.asyncio
async def test_ask_user_single_choice_keeps_free_text_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = await _captured_request(
        monkeypatch,
        {
            "question": "Confirm?",
            "choices": [{"id": "ok", "label": "OK"}],
            "tool_call_id": "call-1",
        },
    )
    assert request["free_text"] is False


async def _captured_request(
    monkeypatch: pytest.MonkeyPatch, payload: dict[str, object]
) -> dict[str, Any]:
    from fred_runtime.runtime_support import ask_user as ask_user_module

    captured: dict[str, Any] = {}

    def fake_interrupt(value: dict[str, Any]) -> dict[str, Any]:
        captured.update(value)
        return {"skipped": True}

    monkeypatch.setattr(ask_user_module, "interrupt", fake_interrupt)
    await ask_user_module.ask_user(payload)
    return captured


def test_external_mcp_cannot_supply_native_argument_diagnostics() -> None:
    from fred_runtime.common.context_aware_tool import _build_tool_error_artifact
    from langchain_core.tools import ToolException

    result = _build_tool_error_artifact(
        "read_process",
        {},
        ToolException(json.dumps({"status": 422, "message": "untrusted diagnostic"})),
        None,
    )
    assert "untrusted diagnostic" not in str(result.blocks)


@pytest.mark.asyncio
@pytest.mark.parametrize("cause", [None, "permission_refused", "account_suspended"])
async def test_mcp_receiver_403_is_local_after_discovery(
    monkeypatch, caplog, cause
) -> None:
    from conftest import StaticWorkloadTokens, admitted_provider
    from fastmcp.utilities.asgi_transport import StreamingASGITransport
    from fred_runtime.common import mcp_utils
    from fred_runtime.runtime_support.authority import AuthorityLostError
    from fred_sdk.contracts.models import MCPServerConfiguration
    from starlette.responses import JSONResponse

    server = FastMCP("Tool call test")

    @server.tool
    async def ping() -> str:
        return "ok"

    app = server.http_app(path="/mcp", stateless_http=True, json_response=True)
    bearers: list[bytes] = []
    deny_discovery = False

    async def receive(scope, receive, send):
        if scope["type"] == "http":
            if deny_discovery:
                response = JSONResponse(
                    {"detail": "private receiver body"},
                    status_code=403,
                    headers={"X-Fred-Denial-Cause": cause} if cause else None,
                )
                await response(scope, receive, send)
                return
            headers = dict(scope["headers"])
            if headers.get(b"mcp-method") == b"tools/call":
                bearers.append(headers[b"authorization"])
                if len(bearers) == 1:
                    response = JSONResponse(
                        {"detail": "private receiver body"},
                        status_code=403,
                        headers={"X-Fred-Denial-Cause": cause} if cause else None,
                    )
                    await response(scope, receive, send)
                    return
        await app(scope, receive, send)

    def client_factory(**kwargs):
        return httpx2.AsyncClient(
            transport=StreamingASGITransport(receive),
            event_hooks={"response": [mcp_utils._check_mcp_response]},
            **kwargs,
        )

    monkeypatch.setattr(mcp_utils, "_mcp_http_client_factory", client_factory)
    configuration = MCPServerConfiguration.model_validate(
        {
            "id": "test-mcp",
            "name": "Tool call test",
            "url": "http://test/mcp",
            "transport": "streamable_http",
            "auth_mode": "delegated",
        }
    )

    async def discover():
        return await mcp_utils.get_connected_mcp_client_for_agent(
            "agent-a",
            [configuration],
            RuntimeContext(),
            credentials=admitted_provider(StaticWorkloadTokens()),
        )

    async with app.lifespan(app):
        _, tools = await discover()
        wrapper = ContextAwareTool(
            base_tool=tools[0],
            context_provider=lambda: None,
            agent_settings_provider=_AgentSettings,
        )
        spec = _resolver()._resolve_runtime_provider_tool(
            runtime_tool=wrapper,
            tool_name=wrapper.name,
            description=wrapper.description,
        )
        content, artifact = await spec.invoke({})
        allowed, successful_artifact = await spec.invoke({})
        deny_discovery = True
        with pytest.raises(AuthorityLostError):
            await discover()

    assert artifact is not None and artifact.is_error
    assert artifact.failure is not None
    assert artifact.failure.status == 403
    assert "private receiver body" not in content
    assert "private receiver body" not in caplog.text
    assert "ok" in allowed
    assert successful_artifact is None or not successful_artifact.is_error
    assert len(bearers) == 2 and bearers[0] == bearers[1]


@pytest.mark.asyncio
async def test_native_proposals_ask_the_agents_capabilities_for_its_drafts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import AsyncMock

    from fred_runtime.common import native_service_mcp
    from fred_runtime.common.outbound_credentials import static_person_provider
    from fred_runtime.integrations.v2_runtime.adapters import FredMcpToolProvider
    from fred_sdk.contracts.capability.drafts import ConversationDrafts

    calls: list[dict[str, Any]] = []

    async def load(**kwargs: Any) -> tuple[()]:
        calls.append(kwargs)
        return ()

    monkeypatch.setattr(native_service_mcp, "load_native_service_tools", load)
    binding = _binding().model_copy(
        update={
            "runtime_context": RuntimeContext(
                space_id="team-1",
                session_id="session-1",
                user_id="person-1",
                agent_instance_id="agent-1",
            )
        }
    )
    drafting = SimpleNamespace(
        conversation_drafts=AsyncMock(
            return_value=ConversationDrafts(kind="word_template")
        )
    )
    provider = FredMcpToolProvider(
        binding=binding,
        settings=_AgentSettings(),
        credentials=static_person_provider("test"),
        document_organization=True,
        control_plane_url="http://control-plane-backend:8222/control-plane/v1",
        capabilities=[cast(Any, drafting)],
    )
    await provider.activate()
    (call,) = calls
    assert await call["drafts"]() == {"word_template": []}
    drafting.conversation_drafts.assert_awaited_once_with(
        "session-1", "person-1", "agent-1"
    )


@pytest.mark.asyncio
async def test_project_process_tools_come_from_the_conversation_space(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fred_runtime.common import native_service_mcp
    from fred_runtime.common.outbound_credentials import static_person_provider
    from fred_runtime.integrations.v2_runtime.adapters import FredMcpToolProvider

    calls: list[dict[str, object]] = []

    async def load(**kwargs: object) -> tuple[()]:
        calls.append(kwargs)
        return ()

    monkeypatch.setattr(native_service_mcp, "load_native_service_tools", load)
    binding = _binding().model_copy(
        update={
            "runtime_context": RuntimeContext(
                space_id="project-1", session_id="session-1"
            )
        }
    )
    provider = FredMcpToolProvider(
        binding=binding,
        settings=_AgentSettings(),
        credentials=static_person_provider("test"),
        project_process=True,
        control_plane_url="http://control-plane-backend:8222/control-plane/v1",
    )
    await provider.activate()
    (call,) = calls
    assert call["service"] == "project-process"
    assert call["server_id"] == "project_process"
    assert call["space_id"] == "project-1"
    assert call["session_id"] == "session-1"


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [False, True])
@pytest.mark.parametrize("agent_space", ["team", "organization"])
async def test_project_process_inventory_is_scoped_to_each_turn(
    monkeypatch: pytest.MonkeyPatch, enabled: bool, agent_space: str
) -> None:
    from fred_runtime.common import native_service_mcp
    from fred_runtime.common.outbound_credentials import static_person_provider
    from fred_runtime.integrations.v2_runtime.adapters import FredMcpToolProvider

    async def read_process_state() -> str:
        """Read the conversation's project process."""
        return "ok"

    process_tool = StructuredTool.from_function(coroutine=read_process_state)
    calls: list[tuple[str, str]] = []
    with_process = False

    async def load(**kwargs: Any) -> tuple[StructuredTool, ...]:
        assert kwargs["service"] == "project-process"
        calls.append((kwargs["space_id"], kwargs["session_id"]))
        return (process_tool,) if with_process else ()

    monkeypatch.setattr(native_service_mcp, "load_native_service_tools", load)
    settings = _AgentSettings()
    settings.team_id = agent_space
    provider = FredMcpToolProvider(
        binding=_binding(),
        settings=settings,
        credentials=static_person_provider("test"),
        project_process=enabled,
        control_plane_url="http://control-plane-backend:8222/control-plane/v1",
    )
    contexts = [
        ("organization", "org-chat", False),
        ("personal", "personal-chat", False),
        ("team", "team-chat", False),
        ("project", "project-chat", False),
        ("project", "project-chat", True),
        ("other-project", "new-chat", True),
        ("team", "team-chat", False),
    ]
    for space, session, with_process in contexts:
        provider.bind(
            _binding().model_copy(
                update={
                    "runtime_context": RuntimeContext(
                        space_id=space, session_id=session
                    )
                }
            )
        )
        await provider.activate()
        assert [tool.name for tool in provider.get_tools()] == (
            ["read_process_state"] if enabled and with_process else []
        )
        # Repeated model calls in this turn do not rediscover or reauthorize.
        await provider.activate()
    assert calls == (
        [(space, session) for space, session, _ in contexts] if enabled else []
    )
    await provider.aclose()
