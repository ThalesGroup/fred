# Copyright Thales 2025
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


import ast
import asyncio
import json
import logging
from itertools import islice
from typing import Any, Callable, Optional

import httpx  # ← we log/inspect HTTP errors coming from MCP adapters
import httpx2
from fred_core.common import OwnerFilter
from fred_core.security.delegation import scrub_grant_text
from fred_sdk.contracts.context import (
    ToolContentBlock,
    ToolContentKind,
    ToolFailure,
    ToolInvocationResult,
)
from fred_sdk.contracts.runtime import unwrap_run_stop_error
from fred_sdk.contracts.services import FredService
from fred_sdk.support.mcp_utils import normalize_mcp_content
from langchain_core.tools import BaseTool, ToolException
from langgraph.errors import GraphBubbleUp
from pydantic import Field

from fred_runtime.common.kf_base_client import reported_failure
from fred_runtime.common.managed_mcp import ManagedMcpError
from fred_runtime.common.mcp_utils import (
    MCP_DELEGATED_METADATA_KEY,
    MCP_SERVER_ID_METADATA_KEY,
    MCP_SERVICE_METADATA_KEY,
)
from fred_runtime.common.structures import AgentSettingsLike
from fred_runtime.common.token_expiry import (
    is_expired_httpx_status_error,
    unwrap_httpx_status_error,
)
from fred_runtime.runtime_support import (
    RuntimeContextProvider,
    get_document_library_tags_ids,
    get_document_uids,
    get_vector_search_scopes,
)
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.tool_capture import capture_mcp_tool

AgentSettingsProvider = Callable[[], AgentSettingsLike]

logger = logging.getLogger(__name__)

_QUERY_TABULAR_DOCUMENTS_TOOL_NAME = "query_tabular_documents"
_READ_QUERY_TOOL_NAME = "read_query"
_SEARCH_TABULAR_VALUES_TOOL_NAME = "search_tabular_values"
# Knowledge Flow curates the HTTP 400 detail of these tools (a SQL diagnostic,
# or the uids that name no readable dataset): the model reads it to correct
# its arguments.
_CURATED_400_TOOL_NAMES = frozenset(
    {
        _QUERY_TABULAR_DOCUMENTS_TOOL_NAME,
        "describe_tabular_documents",
        _SEARCH_TABULAR_VALUES_TOOL_NAME,
    }
)


def _tabular_document_uids(tool_name: str, payload: dict[str, object]) -> list[str]:
    if tool_name in (_READ_QUERY_TOOL_NAME, _QUERY_TABULAR_DOCUMENTS_TOOL_NAME):
        rows = payload.get("rows")
        dataset_uids = payload.get("dataset_uids")
        if (
            payload.get("error") is not None
            or not isinstance(rows, list)
            or not rows
            or not isinstance(dataset_uids, list)
        ):
            return []
        # Knowledge Flow returns the authorized datasets referenced by the SQL.
        return [uid for uid in islice(dataset_uids, 128) if isinstance(uid, str)]

    matches = payload.get("matches")
    if tool_name != _SEARCH_TABULAR_VALUES_TOOL_NAME or not isinstance(matches, list):
        return []
    document_uids: list[str] = []
    for match in islice(matches, 128):
        if not isinstance(match, dict):
            continue
        document_uid = match.get("document_uid")
        rows = match.get("rows")
        if isinstance(document_uid, str) and isinstance(rows, list) and rows:
            document_uids.append(document_uid)
    return document_uids


def _build_tool_error_message(
    exc: BaseException,
    inner: Optional[httpx.HTTPStatusError | httpx2.HTTPStatusError],
    *,
    tool_name: str | None = None,
) -> str:
    """Return a user-facing error string that surfaces upstream HTTP detail when available.

    FastAPI services return ``{"detail": "..."}`` on errors; we extract that field so
    the agent (and ultimately the user) sees the root cause rather than the HTTP status
    line.  Falls back to ``str(exc)`` when no HTTP response is present.
    """
    if isinstance(exc, ManagedMcpError) and exc.failure is not None:
        return exc.user_message("en")
    if inner is None:
        parsed = _parse_fastapi_mcp_http_error(exc, tool_name=tool_name)
        if parsed is not None and tool_name in _CURATED_400_TOOL_NAMES:
            status_code, body = parsed
            detail = _envelope_detail(body)
            if status_code == 400 and detail:
                return scrub_grant_text(f"Error: {detail}")
        return scrub_grant_text(f"Error: {exc}")
    code = inner.response.status_code if inner.response is not None else "?"
    if code == 403:
        return "Error: HTTP 403: Access to the requested resource was refused."
    detail = _http_error_detail(inner)
    if tool_name in _CURATED_400_TOOL_NAMES and code == 400:
        return scrub_grant_text(f"Error: {detail}")
    return scrub_grant_text(f"Error: HTTP {code}: {detail}")


def _http_error_detail(inner: httpx.HTTPStatusError | httpx2.HTTPStatusError) -> str:
    """Extract the upstream service detail without its HTTP transport wrapper."""
    detail: str = str(inner)
    try:
        if inner.response is not None:
            raw = inner.response.text
            try:
                body = inner.response.json()
                if isinstance(body, dict) and "detail" in body:
                    detail = str(body["detail"])
                else:
                    detail = raw[:300] if raw else str(inner)
            except Exception:
                detail = raw[:300] if raw else str(inner)
    except (httpx.ResponseNotRead, httpx2.ResponseNotRead):
        logger.debug(
            "HTTP response body not read (streamed response); using default error message"
        )
    except Exception:
        logger.warning(
            "Failed to extract HTTP response body for error message", exc_info=True
        )
    return detail


def _parse_fastapi_mcp_http_error(
    exc: BaseException, *, tool_name: str | None
) -> tuple[int, dict[str, Any]] | None:
    """Read the known tool-specific FastApiMCP and FastMCP HTTP envelopes.

    Only the status, and Knowledge Flow's classified failure, are used for
    generic failures. Dynamic detail remains restricted to Knowledge Flow's
    already redacted SQL 400 contract.
    """
    if not tool_name:
        return None
    message = str(exc)
    if len(message) > 65536:
        return None
    legacy_prefix = f"Error calling {tool_name}. Status code: "
    current_prefix = f"Error calling tool '{tool_name}': HTTP error "
    try:
        if message.startswith(legacy_prefix):
            status_text, separator, response_text = message[
                len(legacy_prefix) :
            ].partition(". Response: ")
            if not separator:
                return None
            body = json.loads(response_text)
        elif message.startswith(current_prefix):
            status_text, separator, remainder = message[
                len(current_prefix) :
            ].partition(": ")
            if not separator:
                return None
            _, _, response_text = remainder.partition(" - ")
            # FastMCP formats response.json() as a Python dict, not JSON.
            body = ast.literal_eval(response_text) if response_text else {}
        else:
            return None
        status_code = int(status_text)
    except (TypeError, ValueError, SyntaxError, RecursionError):
        return None
    if not isinstance(body, dict):
        return None
    return status_code, body


def _envelope_detail(body: dict[str, Any]) -> str | None:
    detail = body.get("detail")
    return detail if isinstance(detail, str) and detail else None


# Native Control Plane statuses whose message says why a call was refused.
_NATIVE_REFUSAL_STATUSES = frozenset({403, 404, 409, 422})


def _native_cp_error(exc: BaseException, service: object) -> dict[str, Any] | None:
    """Only the configured native CP transport owns this bounded error envelope."""
    if service is not FredService.CONTROL_PLANE or not isinstance(exc, ToolException):
        return None
    message = str(exc)
    if len(message) > 65536:
        return None
    try:
        report = json.loads(message)
    except (ValueError, TypeError):
        return None
    if not isinstance(report, dict) or set(report) not in (
        {"status"},
        {"status", "message"},
    ):
        return None
    code = report["status"]
    return report if type(code) is int and 400 <= code <= 599 else None


def _tool_failure(
    exc: BaseException,
    inner: Optional[httpx.HTTPStatusError | httpx2.HTTPStatusError],
    *,
    tool_name: str,
    service: object,
) -> ToolFailure:
    """The failure of one MCP call, from its HTTP answer or its error envelope."""
    status: int | None = None
    body: object = None
    if inner is not None and inner.response is not None:
        status = inner.response.status_code
        try:
            body = inner.response.json()
        except (ValueError, httpx.ResponseNotRead, httpx2.ResponseNotRead):
            body = None
    else:
        parsed = _parse_fastapi_mcp_http_error(exc, tool_name=tool_name)
        if parsed is not None:
            status, body = parsed
        else:
            report = _native_cp_error(exc, service)
            if report is not None:
                status = report["status"]
    return reported_failure(
        service if isinstance(service, FredService) else None, status, body
    )


def _build_tool_error_artifact(
    tool_name: str,
    kwargs: dict[str, Any],
    exc: BaseException,
    inner: Optional[httpx.HTTPStatusError | httpx2.HTTPStatusError],
    *,
    service: object = None,
) -> ToolInvocationResult:
    """Return Fred's trusted failure signal for one caught MCP exception.

    Raw provider text stays out of generic user-facing errors. Curated diagnostics
    are Knowledge Flow's tabular 400 detail (a SQL diagnostic, or the uids naming
    no readable dataset) and native Control Plane's refusal message for 403, 404,
    409 and 422: why the call was refused (read-only access, an unknown id, a busy
    document, invalid input). Both are client-facing contracts owned by the
    configured service; Control Plane never puts an internal error there. For a query, the SQL
    remains in the paired tool-call arguments; the frontend joins those two trusted
    fields only for its dedicated ``query_tabular_documents`` failure view.
    """
    if isinstance(exc, ManagedMcpError) and exc.failure is not None:
        return ToolInvocationResult(
            tool_ref=tool_name,
            failure=exc.failure,
            blocks=(
                ToolContentBlock(
                    kind=ToolContentKind.TEXT, text=exc.user_message("en")
                ),
            ),
        )
    is_query_tabular_documents = tool_name in _CURATED_400_TOOL_NAMES and (
        tool_name != _QUERY_TABULAR_DOCUMENTS_TOOL_NAME
        or (isinstance(kwargs.get("sql"), str) and bool(str(kwargs["sql"]).strip()))
    )
    detail: str | None = None
    if is_query_tabular_documents and inner is not None and inner.response is not None:
        if inner.response.status_code == 400:
            try:
                body = inner.response.json()
            except (ValueError, httpx.ResponseNotRead, httpx2.ResponseNotRead):
                body = None
            if isinstance(body, dict) and isinstance(body.get("detail"), str):
                detail = body["detail"]
    elif is_query_tabular_documents:
        parsed = _parse_fastapi_mcp_http_error(exc, tool_name=tool_name)
        if parsed is not None and parsed[0] == 400:
            detail = _envelope_detail(parsed[1])

    failure = _tool_failure(exc, inner, tool_name=tool_name, service=service)
    native = _native_cp_error(exc, service)
    if native is not None and native["status"] in _NATIVE_REFUSAL_STATUSES:
        message = native.get("message")
        if isinstance(message, str) and message.strip():
            detail = message[:4096]

    if detail:
        return ToolInvocationResult(
            tool_ref=tool_name,
            failure=failure,
            blocks=(
                ToolContentBlock(
                    kind=ToolContentKind.TEXT,
                    text=scrub_grant_text(detail),
                ),
            ),
        )

    explanations = {
        400: "INVALID_ARGUMENTS: The tool rejected its arguments. Check the tool schema before correcting the request.",
        401: "AUTHENTICATION_REQUIRED: Authentication was refused (HTTP 401). Authentication must be restored before retrying.",
        403: "RESOURCE_UNAVAILABLE: The requested resource is unavailable in this access scope (HTTP 403). Use only authorized discovered references.",
        404: "RESOURCE_UNAVAILABLE: The requested resource could not be resolved (HTTP 404). Check the discovered references and resource readiness.",
        422: "INVALID_ARGUMENTS: The tool rejected the argument format (HTTP 422). Check the tool schema before correcting the request.",
        429: "RATE_LIMITED: The service is rate limited (HTTP 429). Avoid repeating requests while the limit applies.",
        503: "SERVICE_BUSY: The service is temporarily unavailable or at capacity (HTTP 503). A later attempt may succeed.",
        504: "TOOL_TIMEOUT: The operation exceeded its time budget (HTTP 504). Narrow the request before retrying.",
        500: "SERVICE_ERROR: The service could not complete this operation (HTTP 500). No further safe diagnostic is available.",
    }
    # Only Fred-owned text crosses this boundary outside the curated SQL case.
    explanation = failure.platform_explanation() or (
        explanations.get(failure.status) if failure.status is not None else None
    )
    return ToolInvocationResult(
        tool_ref=tool_name,
        failure=failure,
        blocks=(
            ToolContentBlock(
                kind=ToolContentKind.TEXT,
                text=explanation
                or "This step failed unexpectedly and could not be completed.",
            ),
        ),
    )


def _log_http_error(
    tool_name: str, err: httpx.HTTPStatusError | httpx2.HTTPStatusError
) -> None:
    """
    Fred rationale:
    Give ops-grade traces that directly point to auth/token problems: the method
    and URL locate the failure; the response body stays out of logs.
    """
    req = getattr(err, "request", None)
    resp = getattr(err, "response", None)

    method = getattr(req, "method", "?")
    raw_url = str(getattr(req, "url", "?"))
    url = scrub_grant_text(raw_url)
    # The failure's own text repeats the endpoint, so the traceback is kept
    # exactly when that endpoint had no grant on it to repeat.
    with_traceback = url == raw_url
    code = getattr(resp, "status_code", None)

    if code == 401:
        expired_flag = " (expired token)" if is_expired_httpx_status_error(err) else ""
        logger.error(
            "[%s] 401 Unauthorized%s (likely expired/invalid token) on %s %s",
            tool_name,
            expired_flag,
            method,
            url,
            exc_info=with_traceback,
        )
    else:
        logger.error(
            "[%s] HTTP %s on %s %s",
            tool_name,
            code,
            method,
            url,
            exc_info=with_traceback,
        )


class ContextAwareTool(BaseTool):
    """
    Developer intent (Fred):
    - This wrapper injects **runtime context** (e.g., doc library tags) into MCP tools.
    - It also **traces auth failures** cleanly: if the MCP call returns 401, we log
      an explicit message so ops/devs see token expiry immediately.

    Why here?
    - Tool execution happens inside LangGraph's ToolNode; catching here guarantees we
      see the *real* tool failure (including wrapped httpx errors) without changing
      your graph or agent code.
    """

    base_tool: BaseTool = Field(..., description="The underlying tool to wrap")
    context_provider: RuntimeContextProvider = Field(
        ..., description="Function that provides runtime context"
    )
    agent_settings_provider: AgentSettingsProvider = Field(
        ..., description="Function that provides agent settings"
    )

    def __init__(
        self,
        base_tool: BaseTool,
        context_provider: RuntimeContextProvider,
        agent_settings_provider: AgentSettingsProvider,
    ) -> None:
        # Preserve tool identity (name/description) so LLM can pick it properly.
        super().__init__(
            **base_tool.__dict__,
            base_tool=base_tool,
            context_provider=context_provider,
            agent_settings_provider=agent_settings_provider,
        )

    def _inject_context_if_needed(self, kwargs: dict[str, Any]) -> dict[str, Any]:
        """
        Fred rationale:
        Keep injection conservative + schema-aware. For now we only add "tags" if the
        tool supports it and caller didn't pass it.
        """
        # Managed service authority travels exclusively through the trusted transport.
        # External managed tools receive no inferred Fred context.
        origin = (self.base_tool.metadata or {}).get(MCP_SERVER_ID_METADATA_KEY)
        if (
            (self.base_tool.metadata or {}).get("mcp_trusted_service")
            in (
                "knowledge_flow_tabular",
                "business_process",
                "process_authoring",
                "project_process",
                "document_organization",
            )
            or (self.base_tool.metadata or {}).get("mcp_connection_id")
            or (isinstance(origin, str) and origin.startswith("managed-mcp:"))
        ):
            return kwargs
        context = self.context_provider()
        if not context:
            return kwargs

        tool_properties = self._get_tool_properties()

        # Snapshot what the agent (or LLM) explicitly requested, so every decision
        # below can be logged as "requested -> applied" with no ambiguity. The
        # picker selection (RuntimeContext) is a default scope an agent may NARROW;
        # an explicit per-call scope is respected, never silently overwritten.
        caller_document_uids = kwargs.get("document_uids")
        caller_library_ids = kwargs.get("document_library_tags_ids")
        picker_document_uids = get_document_uids(context)
        picker_library_ids = get_document_library_tags_ids(context)

        # Document scope is the most specific selector. If the agent passed it,
        # keep it verbatim; otherwise fill from the picker selection.
        if "document_uids" in tool_properties:
            if caller_document_uids:
                logger.info(
                    "ContextAwareTool(%s) document_uids: agent-scoped=%s (picker=%s NOT applied)",
                    self.name,
                    caller_document_uids,
                    picker_document_uids,
                )
            elif picker_document_uids:
                kwargs["document_uids"] = picker_document_uids
                logger.info(
                    "ContextAwareTool(%s) document_uids: applied picker selection=%s",
                    self.name,
                    picker_document_uids,
                )

        # Library scope is broader than document scope. Inject the picker libraries
        # only when the agent did not scope by library AND did not scope by document
        # (a per-call document scope must not be widened back to whole libraries).
        if "document_library_tags_ids" in tool_properties:
            if caller_library_ids:
                logger.info(
                    "ContextAwareTool(%s) library: agent-scoped=%s (picker=%s NOT applied)",
                    self.name,
                    caller_library_ids,
                    picker_library_ids,
                )
            elif caller_document_uids:
                logger.info(
                    "ContextAwareTool(%s) library: NOT injected — agent scoped by document_uids=%s",
                    self.name,
                    caller_document_uids,
                )
            elif picker_library_ids:
                kwargs["document_library_tags_ids"] = picker_library_ids
                logger.info(
                    "ContextAwareTool(%s) library: applied picker selection=%s",
                    self.name,
                    picker_library_ids,
                )

        session_id = context.session_id
        if (
            session_id
            and "session_id" in tool_properties
            and not kwargs.get("session_id")
        ):
            kwargs["session_id"] = session_id
            logger.info(
                "ContextAwareTool(%s) injecting session_id: %s",
                self.name,
                session_id,
            )

        # Scope comes from the bound context, never a tool argument or ancestry.
        if "space_id" in tool_properties:
            if not context.space_id:
                raise AuthorityLostError()
            kwargs["space_id"] = context.space_id
        effective_team_id = context.team_id
        if not context.space_id:
            effective_team_id = self.agent_settings_provider().team_id
        if "team_id" in tool_properties:
            kwargs["team_id"] = effective_team_id

        # Force owner_filter depending on agent settings
        if "owner_filter" in tool_properties:
            owner_filter = (
                OwnerFilter.TEAM if effective_team_id else OwnerFilter.PERSONAL
            )
            kwargs["owner_filter"] = owner_filter.value
            logger.info(
                "ContextAwareTool(%s) injecting owner_filter: %s",
                self.name,
                owner_filter.value,
            )

        include_session_scope, include_corpus_scope = get_vector_search_scopes(context)
        if (
            "include_session_scope" in tool_properties
            and "include_session_scope" not in kwargs
        ):
            kwargs["include_session_scope"] = include_session_scope
            logger.info(
                "ContextAwareTool(%s) injecting include_session_scope=%s",
                self.name,
                include_session_scope,
            )
        if (
            "include_corpus_scope" in tool_properties
            and "include_corpus_scope" not in kwargs
        ):
            kwargs["include_corpus_scope"] = include_corpus_scope
            logger.info(
                "ContextAwareTool(%s) injecting include_corpus_scope=%s",
                self.name,
                include_corpus_scope,
            )

        return kwargs

    def _get_tool_properties(self) -> dict[str, Any]:
        """
        Best-effort extraction of tool input schema properties.
        """
        tool_properties: dict[str, Any] = {}
        if not self.base_tool.args_schema:
            return tool_properties

        try:
            # Pydantic v2 first, v1 fallback, else assume dict-like
            schema_method = getattr(
                self.base_tool.args_schema, "model_json_schema", None
            )
            if schema_method:
                tool_schema = schema_method()
            else:
                schema_method = getattr(self.base_tool.args_schema, "schema", None)
                tool_schema = (
                    schema_method() if schema_method else self.base_tool.args_schema
                )

            if isinstance(tool_schema, dict):
                props = tool_schema.get("properties", {})
                if isinstance(props, dict):
                    tool_properties = props
        except Exception as e:
            logger.warning(
                "ContextAwareTool(%s): could not extract tool schema: %s",
                self.name,
                e,
            )

        return tool_properties

    def _sanitize_tool_kwargs(self, kwargs: Optional[dict[str, Any]]) -> dict[str, Any]:
        """Ensure mapping input and drop explicit null values."""
        return {k: v for k, v in (kwargs or {}).items() if v is not None}

    def _normalize_result(self, result: Any) -> Any:
        result = normalize_mcp_content(result)
        if (
            isinstance(result, tuple)
            and len(result) == 2
            and isinstance(result[1], dict)
            and set(result[1]) == {"structured_content"}
            and isinstance(result[1]["structured_content"], dict)
        ):
            # MCP structured content is data, never trusted Fred status or UI
            # metadata. A failure never arrives here with its structured content:
            # the adapter raises on `isError` and drops it, so a failure's status
            # comes only from the error envelope read by `_build_tool_error_artifact`.
            # Only the configured Knowledge Flow tabular endpoint can add provenance.
            structured = result[1]["structured_content"]
            blocks = (ToolContentBlock(kind=ToolContentKind.JSON, data=structured),)
            if (self.base_tool.metadata or {}).get(
                "mcp_trusted_service"
            ) == "knowledge_flow_tabular":
                document_uids = _tabular_document_uids(
                    (self.base_tool.metadata or {}).get(
                        "mcp_tool_name", self.base_tool.name
                    ),
                    structured,
                )
                if document_uids:
                    blocks += (ToolContentBlock.document_context(document_uids),)
            return result[0], ToolInvocationResult(
                tool_ref=self.name,
                blocks=blocks,
            )
        return result

    def _tool_error(
        self,
        exc: BaseException,
        inner: Optional[httpx.HTTPStatusError | httpx2.HTTPStatusError],
        kwargs: dict[str, Any],
    ) -> Any:
        """The tool result of one caught failure, in this tool's response format."""
        remote_name = (self.base_tool.metadata or {}).get("mcp_tool_name", self.name)
        artifact = _build_tool_error_artifact(
            remote_name,
            kwargs,
            exc,
            inner,
            service=(self.base_tool.metadata or {}).get(MCP_SERVICE_METADATA_KEY),
        )
        explanation = (
            artifact.failure.platform_explanation() if artifact.failure else None
        )
        msg = (
            f"Error: {explanation}"
            if explanation
            else _build_tool_error_message(exc, inner, tool_name=remote_name)
        )
        if getattr(self, "response_format", None) == "content_and_artifact":
            return msg, artifact
        return msg

    def _run(self, **kwargs: Any) -> Any:
        """Sync execution with context injection + robust HTTP(401) tracing.

        KPI timing (`agent.tool_latency_ms`) and the
        `agent.tool.invocation.{started,completed}` audit events used to be
        emitted from here directly; they now come from the platform-wide
        `ToolObservabilityMiddleware` (`react/middleware/tool_observability.py`,
        #2011), which wraps every tool call — MCP-catalog tools AND
        capability-native tools alike — through `awrap_tool_call`. Emitting
        them here too would double-count every MCP tool call.
        """
        kwargs = self._inject_context_if_needed(kwargs)
        kwargs = self._sanitize_tool_kwargs(kwargs)
        try:
            result = self.base_tool._run(**kwargs)
        except Exception as e:
            run_stop = unwrap_run_stop_error(e)
            if run_stop is not None:
                # Raised before any logging: a refused call's body is not ours
                # to preview, and the run ends rather than answering the model.
                raise run_stop
            if (self.base_tool.metadata or {}).get(MCP_DELEGATED_METADATA_KEY) and str(
                e
            ) == "Tool access was refused.":
                raise AuthorityLostError() from None
            # Check for HTTP status in the exception chain for better logs
            inner = unwrap_httpx_status_error(e)

            # Managed diagnostics are logged once by ToolExecution with their
            # filtered fields; never log the original exception here.
            if not (isinstance(e, ManagedMcpError) and e.failure is not None):
                if inner:
                    _log_http_error(self.name, inner)
                else:
                    logger.exception("[%s] Tool execution failed (captured)", self.name)

            # CRITICAL: Return error as text to preserve chat history integrity.
            # This ensures every ToolCall gets a ToolResult, preventing "orphan" calls.
            return self._tool_error(e, inner, kwargs)
        else:
            return self._normalize_result(result)

    async def _arun(self, config=None, **kwargs: Any) -> Any:
        """Async execution with context injection + robust HTTP(401) tracing.

        See `_run`'s docstring: KPI/audit emission moved to
        `ToolObservabilityMiddleware` (#2011).
        """
        tool_capture = capture_mcp_tool()
        kwargs = self._inject_context_if_needed(kwargs)
        kwargs = self._sanitize_tool_kwargs(kwargs)
        try:
            result = await self.base_tool._arun(config=config, **kwargs)
            if tool_capture is not None:
                await tool_capture.retain_mcp_result(result)
        except asyncio.CancelledError:
            # Never swallow cancellation — re-raise so asyncio's cancellation
            # semantics stay intact. `ToolObservabilityMiddleware` records the
            # "cancelled" outcome around the whole call, including this one.
            raise
        except GraphBubbleUp:
            # A pause for the person (a tool asking them to decide) is graph
            # control flow, never a tool failure.
            raise
        except Exception as e:
            run_stop = unwrap_run_stop_error(e)
            if run_stop is not None:
                # Same rule as `_run`: a run-stopping error is not a tool result.
                raise run_stop
            if (self.base_tool.metadata or {}).get(MCP_DELEGATED_METADATA_KEY) and str(
                e
            ) == "Tool access was refused.":
                raise AuthorityLostError() from None
            # Check for HTTP status in the exception chain for better logs
            inner = unwrap_httpx_status_error(e)

            # Managed diagnostics are logged once by ToolExecution with their
            # filtered fields; never log the original exception here.
            if not (isinstance(e, ManagedMcpError) and e.failure is not None):
                if inner:
                    _log_http_error(self.name, inner)
                else:
                    logger.exception("[%s] Tool execution failed (captured)", self.name)

            # CRITICAL: Return error as text to preserve chat history integrity.
            return self._tool_error(e, inner, kwargs)
        else:
            return self._normalize_result(result)
