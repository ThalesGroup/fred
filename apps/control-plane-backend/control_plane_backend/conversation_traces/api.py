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

from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import datetime, timezone
from re import sub
from typing import Annotated, TypeVar
from urllib.parse import quote
from uuid import UUID

import anyio
import httpx
from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
)
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.conversation_trace import (
    TRACE_ADMISSION_STATUS_HEADER,
    TRACE_CONTENT_POLICY_HEADER,
    TRACE_RESUME_HEADER,
    TRACE_SEGMENT_HEADER,
    TRACE_SSE_PAGE_FRAMES,
    OtlpTraceSpan,
    TraceAdmission,
    TraceAdmissionReconciliation,
    TraceAdmissionRequest,
    TraceFinalization,
    TraceHistoryAccess,
    TraceHistoryBoundary,
    TraceHistoryIncident,
    TraceHistoryTranscript,
    TraceHttpArtifactAccess,
    TraceHttpAttempt,
    TraceHttpCompleteness,
    TraceHttpEvidence,
    TraceMaskedAccess,
    TraceMaskedEvidence,
    TraceMaskedKind,
    TraceModelArtifactAccess,
    TraceModelCall,
    TraceModelEvidence,
    TraceModelIndex,
    TraceOwnerVisibilityRequest,
    TraceSseArtifactAccess,
    TraceSseFrame,
    TraceSseFrameIndexPage,
    TraceSseFramePage,
    TraceSseHeaderAccess,
    TraceSseHeaders,
    TraceSseLane,
    TraceSseSegment,
    TraceStorageCleanup,
    TraceStorageCleanupResult,
    TraceStoragePublication,
    TraceStorageReservation,
    TraceStorageReservationState,
    TraceToolArtifactAccess,
    TraceToolCall,
    TraceToolEvidence,
    is_local_trace_request,
)
from fred_core.logs.audit_log import emit_audit_log
from fred_core.security.delegation import AssertedUser
from fred_core.security.oidc import (
    get_current_user_or_service,
    get_current_user_without_gcu,
    require_own_credential,
)
from fred_core.security.rebac.rebac_engine import (
    ORGANIZATION_ID,
    OrganizationPermission,
)
from fred_core.security.structure import (
    LOCAL_DEV_CLIENT_ID,
    is_service_agent,
)
from pydantic import TypeAdapter
from starlette.responses import StreamingResponse
from starlette.types import Send

from control_plane_backend.app.container import ControlPlaneContainer
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.common.avatar_image import is_uploaded_team_avatar_key
from control_plane_backend.conversation_traces.capacity import TraceFlushInProgress
from control_plane_backend.conversation_traces.catalog import (
    StaleTraceCursor,
    TraceCatalogSelectionTooLarge,
)
from control_plane_backend.conversation_traces.exports import (
    build_trace_archive,
    trace_export_state,
)
from control_plane_backend.conversation_traces.schemas import (
    ConversationTraceCatalog,
    ConversationTraceDetail,
    ConversationTraceSettings,
    ConversationTraceSettingsUpdate,
    DeleteConversationTracesRequest,
    DeleteConversationTracesResult,
    ExportConversationTracesRequest,
    ManualTraceConsentRequest,
    TraceCatalogFilters,
    TraceCatalogSort,
    TraceCatalogTurnFailure,
    TraceConsentGrant,
    TraceConsentRequest,
    TraceConsentState,
    TraceIncidentOffer,
    TraceTeamOption,
)
from control_plane_backend.conversation_traces.store import (
    ConversationTraceStore,
    TraceConsentChanged,
    TraceConsentDoesNotExtend,
    TraceConversationReference,
    TraceSessionNotFound,
    TraceWriteUnavailable,
)
from control_plane_backend.teams.system import resolve_system_team_id
from control_plane_backend.users.service import presign_avatar_urls

router = APIRouter(tags=["ConversationTraces"])
Container = Annotated[ControlPlaneContainer, Depends(get_application_container)]
Owner = Annotated[KeycloakUser, Depends(require_own_credential)]
SessionId = Annotated[str, Path(min_length=1, max_length=255)]
RouteTeamId = Annotated[TeamId, Path(min_length=1, max_length=255)]
ExchangeId = Annotated[str, Path(min_length=1, max_length=255)]
ArtifactRef = Annotated[str, Path(pattern=r"^[0-9a-f]{32}$")]
MaskedRef = Annotated[str | None, Query(pattern=r"^[0-9a-f]{32}$")]
FrameIndex = Annotated[int, Path(ge=0, lt=2**31)]

_TraceResponse = TypeVar("_TraceResponse")
_BOUNDARY = TypeAdapter(TraceHistoryBoundary | None)
_INCIDENT = TypeAdapter(TraceHistoryIncident | None)
_HISTORY_TURNS = TypeAdapter(list[TraceHistoryBoundary])
_TRANSCRIPT = TypeAdapter(TraceHistoryTranscript)
_HTTP_EXCHANGE = TypeAdapter(TraceHttpEvidence)
_SSE_FRAME = TypeAdapter(TraceSseFrame)
_SSE_PAGE = TypeAdapter(TraceSseFramePage)
_SSE_INDEX_PAGE = TypeAdapter(TraceSseFrameIndexPage)
_SSE_HEADERS = TypeAdapter(TraceSseHeaders)
_MODEL_EVIDENCE = TypeAdapter(TraceModelEvidence)
_TOOL_EVIDENCE = TypeAdapter(TraceToolEvidence)
_MASKED_EVIDENCE = TypeAdapter(TraceMaskedEvidence)
_EXPORTS = anyio.CapacityLimiter(2)
_EXPORT_RUNTIME_RESPONSE_BYTES = 5 * 1024 * 1024
_EXPORT_RUNTIME_READS = 4
_EXPORT_DELIVERY_TIMEOUT = 60
_EXPORT_CHUNK_BYTES = 64 * 1024


class _TraceArchiveResponse(StreamingResponse):
    def __init__(self, data: bytes, filename: str) -> None:
        async def chunks() -> AsyncIterator[bytes]:
            for offset in range(0, len(data), _EXPORT_CHUNK_BYTES):
                yield data[offset : offset + _EXPORT_CHUNK_BYTES]

        super().__init__(
            chunks(),
            media_type="application/zip",
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Content-Length": str(len(data)),
            },
        )

    async def stream_response(self, send: Send) -> None:
        # Await bounded writes so the slot follows ASGI transport backpressure.
        with anyio.fail_after(_EXPORT_DELIVERY_TIMEOUT):
            await super().stream_response(send)


async def _while_export_connected(
    request: Request, assemble: Callable[[], Awaitable[_TraceResponse]]
) -> _TraceResponse:
    async def watch_disconnect() -> None:
        while (await request.receive())["type"] != "http.disconnect":
            pass
        tasks.cancel_scope.cancel()

    result = None
    error = None
    async with anyio.create_task_group() as tasks:
        tasks.start_soon(watch_disconnect)
        try:
            result = await assemble()
        except Exception as exc:
            error = exc
        finally:
            tasks.cancel_scope.cancel()
    if error is not None:
        raise error
    if result is None:
        raise HTTPException(499, "trace_export_disconnected")
    return result


async def _runtime_history(
    container: ControlPlaneContainer,
    reference: TraceConversationReference,
    authorization: str,
    path: str,
    decoder: TypeAdapter[_TraceResponse],
    *,
    params: dict[str, str | int] | None = None,
    max_bytes: int | None = None,
) -> _TraceResponse:
    source = next(
        (
            item
            for item in container.configuration.platform.runtime_catalog_sources
            if item.enabled
            and item.runtime_id == reference.runtime_id
            and getattr(item, "base_url", None)
        ),
        None,
    )
    if source is None or reference.session_id in {".", ".."}:
        raise HTTPException(503, "trace_history_unavailable")
    session_path = quote(reference.session_id, safe="")
    url = f"{source.base_url.rstrip('/')}/agents/sessions/{session_path}/{path}"
    try:
        client = container.get_runtime_http_client()
        headers = {"Authorization": authorization}
        if max_bytes is not None:
            async with client.stream(
                "GET", url, params=params, headers=headers
            ) as result:
                if result.status_code in {401, 403}:
                    raise HTTPException(403, "trace_history_access_denied")
                result.raise_for_status()
                bounded = bytearray()
                async for chunk in result.aiter_bytes(chunk_size=64 * 1024):
                    if len(bounded) + len(chunk) > max_bytes:
                        raise HTTPException(413, "trace_export_too_large")
                    bounded.extend(chunk)
                return decoder.validate_json(bounded)
        result = await client.get(url, params=params, headers=headers)
        if result.status_code in {401, 403}:
            raise HTTPException(403, "trace_history_access_denied")
        result.raise_for_status()
        return decoder.validate_json(result.content)
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(503, "trace_history_unavailable") from exc


def _local_request(container: ControlPlaneContainer, request: Request) -> bool:
    return (
        container.get_conversation_trace_store().local_development
        and is_local_trace_request(
            request.client.host if request.client is not None else None,
            request.url.hostname,
        )
    )


def _local_content_access(
    container: ControlPlaneContainer,
    request: Request,
    reference: TraceConversationReference,
) -> bool:
    return not reference.retained_after_delete and _local_request(container, request)


async def _owned_conversation(
    container: ControlPlaneContainer,
    session_id: str,
    team_id: TeamId,
    user: KeycloakUser,
) -> TraceConversationReference:
    team_id = resolve_system_team_id(user, team_id) or team_id
    reference = await container.get_conversation_trace_store().reference(session_id)
    if (
        reference is None
        or reference.retained_after_delete
        or reference.owner_id != user.uid
        or reference.team_id != team_id
    ):
        raise HTTPException(404, "conversation_trace_not_found")
    return reference


async def require_trace_operator(
    container: Container,
    user: Annotated[KeycloakUser, Depends(require_own_credential)],
) -> KeycloakUser:
    await container.get_rebac_engine().check_user_permission_or_raise(
        user, OrganizationPermission.CAN_MANAGE_CONVERSATION_TRACES, ORGANIZATION_ID
    )
    return user


Operator = Annotated[KeycloakUser, Depends(require_trace_operator)]


async def _reserve_trace_export(_user: Operator) -> AsyncIterator[None]:
    try:
        _EXPORTS.acquire_nowait()
    except anyio.WouldBlock as exc:
        raise HTTPException(429, "trace_export_busy") from exc
    try:
        yield
    finally:
        _EXPORTS.release()


async def require_trace_runtime(
    runtime_id: Annotated[str, Path(min_length=1, max_length=255)],
    container: Container,
    request: Request,
    user: Annotated[KeycloakUser | AssertedUser, Depends(get_current_user_or_service)],
) -> str:
    settings = container.configuration
    if not isinstance(user, KeycloakUser):
        raise HTTPException(403, "workload_caller_not_allowed")
    trusted = (
        is_service_agent(user)
        if settings.security.m2m.enabled
        else (
            not settings.security.user.enabled
            and user.client_id == LOCAL_DEV_CLIENT_ID
            and is_local_trace_request(
                request.client.host if request.client is not None else None,
                request.url.hostname,
            )
        )
    )
    if not trusted:
        raise HTTPException(403, "workload_caller_not_allowed")
    if not any(
        source.enabled
        and source.runtime_id == runtime_id
        and source.preparation_client_id is not None
        and source.preparation_client_id == user.client_id
        for source in settings.platform.runtime_catalog_sources
    ):
        raise HTTPException(403, "workload_caller_not_allowed")
    return runtime_id


Runtime = Annotated[str, Depends(require_trace_runtime)]


@router.get(
    "/admin/conversation-traces/settings",
    operation_id="get_conversation_trace_settings",
)
async def get_conversation_trace_settings(
    container: Container, _user: Operator
) -> ConversationTraceSettings:
    return await container.get_conversation_trace_store().settings()


@router.put(
    "/admin/conversation-traces/settings",
    operation_id="set_conversation_trace_settings",
)
async def set_conversation_trace_settings(
    body: ConversationTraceSettingsUpdate, container: Container, user: Operator
) -> ConversationTraceSettings:
    settings = await container.get_conversation_trace_store().set_settings(body)
    emit_audit_log(
        "conversation_trace.settings.updated",
        user_id=user.uid,
        enabled=settings.enabled,
        sampling_percent=settings.sampling_percent,
        retention_days=settings.retention_days,
        storage_cap_bytes=settings.storage_cap_bytes,
    )
    return settings


@router.post(
    "/admin/conversation-traces/delete",
    operation_id="delete_conversation_traces",
)
async def delete_conversation_traces(
    body: DeleteConversationTracesRequest, container: Container, user: Operator
) -> DeleteConversationTracesResult:
    removed = await container.get_conversation_trace_store().delete_conversations(
        body.session_ids
    )
    emit_audit_log("conversation_trace.deleted", user_id=user.uid, removed=removed)
    return DeleteConversationTracesResult(removed=removed)


@router.delete(
    "/admin/conversation-traces/captures",
    operation_id="flush_conversation_trace_captures",
)
async def flush_conversation_trace_captures(
    container: Container, user: Operator
) -> DeleteConversationTracesResult:
    removed = await container.get_conversation_trace_store().flush_captures()
    emit_audit_log("conversation_trace.flushed", user_id=user.uid, removed=removed)
    return DeleteConversationTracesResult(removed=removed)


@router.post(
    "/admin/conversation-traces/export",
    operation_id="export_conversation_traces",
    response_class=Response,
    dependencies=[Depends(_reserve_trace_export, scope="request")],
    responses={
        200: {
            "content": {
                "application/zip": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
async def export_conversation_traces(
    body: ExportConversationTracesRequest,
    container: Container,
    user: Operator,
    request: Request,
) -> Response:
    """Download an ephemeral ZIP using the selected conversations' current scope."""
    authorization = request.headers.get("Authorization", "")
    store = container.get_conversation_trace_store()
    reads = anyio.CapacityLimiter(_EXPORT_RUNTIME_READS)

    async def read(
        reference: TraceConversationReference,
        path: str,
        decoder: TypeAdapter[_TraceResponse],
        *,
        params: dict[str, str | int] | None = None,
    ) -> _TraceResponse:
        async with reads:
            return await _runtime_history(
                container,
                reference,
                authorization,
                path,
                decoder,
                params=params,
                max_bytes=_EXPORT_RUNTIME_RESPONSE_BYTES,
            )

    try:
        with anyio.fail_after(90):
            data, state = await _while_export_connected(
                request,
                lambda: build_trace_archive(
                    store, body, read, local_request=_local_request(container, request)
                ),
            )
            if authorization:
                token = authorization.split(maxsplit=1)[-1]
                current_user = await require_own_credential(
                    await get_current_user_without_gcu(request, token)
                )
                if current_user.uid != user.uid:
                    raise HTTPException(403, "trace_export_access_denied")
            await require_trace_operator(container, user)
            if state != await trace_export_state(store, body.session_ids):
                raise HTTPException(409, "trace_export_changed")
        emit_audit_log(
            "conversation_trace.exported",
            user_id=user.uid,
            mode=body.mode.value,
            conversations=len({item.session_id for item in state}),
        )
        session_ids = {item.session_id for item in state}
        timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        if len(session_ids) == 1:
            identifier = sub(r"[^A-Za-z0-9_-]", "_", next(iter(session_ids)))[:180]
            filename = f"conversation-trace-{identifier}-{timestamp}.zip"
        else:
            filename = f"conversation-traces-{timestamp}.zip"
        return _TraceArchiveResponse(data, filename)
    except TimeoutError as exc:
        raise HTTPException(503, "trace_export_timeout") from exc


@router.get(
    "/admin/conversation-traces/teams", operation_id="list_conversation_trace_teams"
)
async def list_conversation_trace_teams(
    container: Container, _user: Operator, response: Response
) -> list[TraceTeamOption]:
    response.headers["Cache-Control"] = "no-store"
    return await container.get_conversation_trace_store().list_teams()


@router.get("/admin/conversation-traces", operation_id="list_conversation_traces")
async def list_conversation_traces(
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
    filters: Annotated[TraceCatalogFilters, Query()],
) -> ConversationTraceCatalog:
    response.headers["Cache-Control"] = "no-store"
    before = None
    anchor = None
    expected_revision = None
    for name in ("since", "until"):
        bound = getattr(filters, name)
        if bound is not None and bound.tzinfo is None:
            setattr(filters, name, bound.replace(tzinfo=timezone.utc))
    if (
        filters.since is not None
        and filters.until is not None
        and filters.since > filters.until
    ):
        raise HTTPException(422, "invalid_trace_time_range")
    if filters.cursor is not None:
        if filters.selection_only:
            raise HTTPException(422, "invalid_trace_cursor")
        try:
            prefix, value = filters.cursor.split("|", 1)
            if prefix == "v2":
                expected_revision, anchor = value.split("|", 1)
                if (
                    len(expected_revision) != 32
                    or any(char not in "0123456789abcdef" for char in expected_revision)
                    or not 0 < len(anchor) <= 255
                ):
                    raise ValueError("invalid cursor")
            elif prefix == "session" and 0 < len(value) <= 255:
                anchor = value
            elif (
                filters.sort == TraceCatalogSort.LATEST and filters.direction == "desc"
            ):
                parsed = datetime.fromisoformat(prefix)
                before = (
                    parsed
                    if parsed.tzinfo is not None
                    else parsed.replace(tzinfo=timezone.utc),
                    str(UUID(value)),
                )
            else:
                raise ValueError("invalid cursor")
        except ValueError as exc:
            raise HTTPException(422, "invalid_trace_cursor") from exc
    try:
        return await container.get_conversation_trace_store().list_conversations(
            filters,
            cursor=anchor,
            expected_revision=expected_revision,
            before=before,
            local_content_access=_local_request(container, request),
        )
    except StaleTraceCursor as exc:
        raise HTTPException(409, "stale_trace_cursor") from exc
    except TraceCatalogSelectionTooLarge as exc:
        raise HTTPException(413, "trace_selection_too_large") from exc


@router.get(
    "/admin/conversation-traces/{session_id}/failures",
    operation_id="list_conversation_trace_failures",
)
async def list_conversation_trace_failures(
    session_id: Annotated[str, Path(min_length=1, max_length=255)],
    container: Container,
    _user: Operator,
    response: Response,
) -> list[TraceCatalogTurnFailure]:
    response.headers["Cache-Control"] = "no-store"
    return await container.get_conversation_trace_store().catalog_turn_failures(
        session_id
    )


@router.put(
    "/teams/{team_id}/sessions/{session_id}/trace-stop/{segment_id}",
    status_code=204,
    response_class=Response,
    operation_id="record_chat_stream_stop",
)
async def record_chat_stream_stop(
    team_id: RouteTeamId,
    session_id: SessionId,
    segment_id: UUID,
    user: Owner,
    container: Container,
) -> Response:
    stopped = await _runtime_trace_write(
        container,
        lambda store: store.record_chat_stream_stop(
            team_id=resolve_system_team_id(user, team_id) or team_id,
            user_id=user.uid,
            session_id=session_id,
            segment_id=segment_id,
        ),
    )
    if not stopped:
        raise HTTPException(404, "conversation_trace_not_found")
    return Response(status_code=204)


@router.get(
    "/teams/{team_id}/sessions/{session_id}/trace-consent",
    operation_id="get_trace_consent",
)
async def get_trace_consent(
    team_id: RouteTeamId,
    session_id: SessionId,
    user: Owner,
    container: Container,
    request: Request,
    response: Response,
) -> TraceConsentState:
    response.headers["Cache-Control"] = "no-store"
    reference = await _owned_conversation(container, session_id, team_id, user)
    try:
        cutoff = await _runtime_history(
            container,
            reference,
            request.headers.get("Authorization", ""),
            "trace-history-boundary",
            _BOUNDARY,
        )
    except HTTPException:
        return TraceConsentState(
            consent=reference.consent,
            consent_version=reference.consent_version,
            history_unavailable=True,
        )
    return TraceConsentState(
        consent=reference.consent,
        consent_version=reference.consent_version,
        available_cutoff=cutoff,
    )


@router.put(
    "/teams/{team_id}/sessions/{session_id}/trace-consent",
    operation_id="set_trace_consent",
)
async def set_trace_consent(
    team_id: RouteTeamId,
    session_id: SessionId,
    body: TraceConsentRequest,
    user: Owner,
    container: Container,
    request: Request,
    response: Response,
) -> TraceConsentState:
    response.headers["Cache-Control"] = "no-store"
    reference = await _owned_conversation(container, session_id, team_id, user)
    cutoff = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        "trace-history-boundary",
        _BOUNDARY,
        params={"exchange_id": body.exchange_id},
    )
    return await _save_consent(container, reference, cutoff, body, user.uid, request)


async def _title_cutoff_covers_current_revision(
    container: ControlPlaneContainer,
    request: Request,
    reference: TraceConversationReference,
    cutoff: TraceHistoryBoundary,
    *,
    manual: bool,
) -> bool:
    # The reference precedes the independent history read. The store compares
    # that revision under the session lock before recording authorization.
    if reference.title_revision is None or reference.title_authorized:
        return False
    authorization = request.headers.get("Authorization", "")
    try:
        if manual:
            turns = await _runtime_history(
                container,
                reference,
                authorization,
                "trace-history-turns",
                _HISTORY_TURNS,
                params={"latest_only": "true"},
            )
            return len(turns) == 1 and turns[0] == cutoff
        latest = await _runtime_history(
            container,
            reference,
            authorization,
            "trace-history-boundary",
            _BOUNDARY,
        )
        return latest == cutoff
    except HTTPException:
        return False


async def _save_consent(
    container: ControlPlaneContainer,
    reference: TraceConversationReference,
    cutoff: TraceHistoryBoundary | None,
    body: TraceConsentRequest,
    actor_id: str,
    request: Request,
    *,
    incident: TraceHistoryIncident | None = None,
    source_note: str | None = None,
) -> TraceConsentState:
    if (
        cutoff is None
        or cutoff.exchange_id != body.exchange_id
        or cutoff.last_rank != body.last_rank
    ):
        raise HTTPException(409, "trace_consent_turn_changed")
    title_covered = await _title_cutoff_covers_current_revision(
        container, request, reference, cutoff, manual=source_note is not None
    )
    try:
        grant, action = await container.get_conversation_trace_store().set_consent(
            reference,
            cutoff,
            expected_version=body.expected_version,
            incident=incident,
            actor_id=actor_id,
            source_note=source_note,
            title_covered=title_covered,
        )
    except TraceSessionNotFound as exc:
        raise HTTPException(404, "conversation_trace_not_found") from exc
    except TraceConsentChanged as exc:
        raise HTTPException(409, "trace_consent_changed") from exc
    except TraceConsentDoesNotExtend as exc:
        raise HTTPException(409, "trace_consent_does_not_extend") from exc
    if action is not None and grant is not None:
        _audit_consent(
            action,
            actor_id,
            reference.session_id,
            grant.grant_id,
            grant.cutoff,
            source="manual" if source_note is not None else "owner",
        )
    return TraceConsentState(
        consent=grant,
        consent_version=grant.grant_id if grant is not None else None,
        available_cutoff=cutoff,
    )


def _audit_consent(
    action: str,
    actor_id: str,
    session_id: str,
    grant_id: str,
    cutoff: TraceHistoryBoundary,
    *,
    source: str = "owner",
) -> None:
    emit_audit_log(
        f"conversation_trace.consent.{action}",
        user_id=actor_id,
        session_id=session_id,
        grant_id=grant_id,
        cutoff_exchange_id=cutoff.exchange_id,
        cutoff_turn=cutoff.turn_number,
        source=source,
    )


async def _owner_incident(
    container: ControlPlaneContainer,
    session_id: str,
    team_id: TeamId,
    user: KeycloakUser,
    request: Request,
    error_ref: str,
) -> tuple[TraceConversationReference, TraceHistoryIncident]:
    reference = await _owned_conversation(container, session_id, team_id, user)
    incident = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-history-incident/{error_ref}",
        _INCIDENT,
    )
    if incident is None or incident.support_error_ref != error_ref:
        raise HTTPException(404, "trace_incident_not_found")
    return reference, incident


@router.get(
    "/teams/{team_id}/sessions/{session_id}/trace-incident/{error_ref}",
    operation_id="get_trace_incident_offer",
)
async def get_trace_incident_offer(
    team_id: RouteTeamId,
    session_id: SessionId,
    error_ref: ArtifactRef,
    user: Owner,
    container: Container,
    request: Request,
    response: Response,
) -> TraceIncidentOffer:
    response.headers["Cache-Control"] = "no-store"
    reference, incident = await _owner_incident(
        container, session_id, team_id, user, request, error_ref
    )
    return TraceIncidentOffer(
        cutoff=incident.cutoff,
        consent_version=reference.consent_version,
        consent_cutoff=reference.consent.cutoff
        if reference.consent is not None
        else None,
        capture_available=await container.get_conversation_trace_store().has_capture_through(
            session_id, incident.cutoff
        ),
        reported=await container.get_conversation_trace_store().incident_reported(
            session_id, reference.consent_version, incident.support_error_ref
        ),
    )


@router.put(
    "/teams/{team_id}/sessions/{session_id}/trace-incident/{error_ref}",
    operation_id="share_trace_incident",
)
async def share_trace_incident(
    team_id: RouteTeamId,
    session_id: SessionId,
    error_ref: ArtifactRef,
    body: TraceConsentRequest,
    user: Owner,
    container: Container,
    request: Request,
    response: Response,
) -> TraceConsentState:
    response.headers["Cache-Control"] = "no-store"
    reference, incident = await _owner_incident(
        container, session_id, team_id, user, request, error_ref
    )
    return await _save_consent(
        container,
        reference,
        incident.cutoff,
        body,
        user.uid,
        request,
        incident=incident,
    )


@router.put(
    "/admin/conversation-traces/{session_id}/consent",
    operation_id="record_trace_consent",
)
async def record_trace_consent(
    session_id: SessionId,
    body: ManualTraceConsentRequest,
    container: Container,
    user: Operator,
    request: Request,
    response: Response,
) -> TraceConsentState:
    response.headers["Cache-Control"] = "no-store"
    reference = await container.get_conversation_trace_store().reference(session_id)
    if reference is None or not reference.visible:
        raise HTTPException(404, "conversation_trace_not_found")
    if reference.retained_after_delete:
        raise HTTPException(409, "trace_consent_frozen")
    turns = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        "trace-history-turns",
        _HISTORY_TURNS,
        params={"exchange_id": body.exchange_id},
    )
    cutoff = next(
        (turn for turn in turns if turn.exchange_id == body.exchange_id), None
    )
    return await _save_consent(
        container,
        reference,
        cutoff,
        body,
        user.uid,
        request,
        source_note=body.source_note,
    )


@router.delete(
    "/teams/{team_id}/sessions/{session_id}/trace-consent",
    status_code=204,
    operation_id="revoke_trace_consent",
)
async def revoke_trace_consent(
    team_id: RouteTeamId, session_id: SessionId, user: Owner, container: Container
) -> Response:
    reference = await _owned_conversation(container, session_id, team_id, user)
    try:
        grant, action = await container.get_conversation_trace_store().set_consent(
            reference, None
        )
    except TraceSessionNotFound as exc:
        raise HTTPException(404, "conversation_trace_not_found") from exc
    if action is not None and grant is not None:
        _audit_consent(action, user.uid, session_id, grant.grant_id, grant.cutoff)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get(
    "/admin/conversation-traces/{session_id}", operation_id="get_conversation_trace"
)
async def get_conversation_trace(
    session_id: SessionId,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    cursor: Annotated[str | None, Query(max_length=266)] = None,
) -> ConversationTraceDetail:
    response.headers["Cache-Control"] = "no-store"
    after = None
    if cursor is not None:
        try:
            rank, exchange_id = cursor.split("|", 1)
            if (
                not rank.isascii()
                or not rank.isdecimal()
                or len(rank) > 10
                or int(rank) >= 2**31
                or not 1 <= len(exchange_id) <= 255
            ):
                raise ValueError("invalid history rank or exchange")
            after = (int(rank), exchange_id)
        except ValueError as exc:
            raise HTTPException(422, "invalid_trace_cursor") from exc
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or not reference.visible:
        raise HTTPException(404, "conversation_trace_not_found")
    params: dict[str, int | str] = {"limit": limit + 1}
    if after is not None:
        params.update(after_rank=after[0], after_exchange=after[1])
    try:
        retained_turns = await _runtime_history(
            container,
            reference,
            request.headers.get("Authorization", ""),
            "trace-history-turns",
            _HISTORY_TURNS,
            params=params,
        )
    except HTTPException:
        retained_turns = []
    profile = await store.conversation_profile(reference)
    keys: dict[str, str] = {}
    if profile.user_avatar_key:
        keys["owner"] = profile.user_avatar_key
    if profile.team_avatar_key and is_uploaded_team_avatar_key(
        reference.team_id, profile.team_avatar_key
    ):
        keys["team"] = profile.team_avatar_key
    urls = await presign_avatar_urls(container.get_content_store, keys) if keys else {}

    # Re-read consent after runtime and storage I/O before rendering the page.
    current = await store.reference(session_id)
    if (
        current is None
        or not current.visible
        or current.owner_id != reference.owner_id
        or current.team_id != reference.team_id
        or current.runtime_id != reference.runtime_id
        or current.agent_instance_id != reference.agent_instance_id
    ):
        raise HTTPException(404, "conversation_trace_not_found")
    page = await store.conversation_page(
        current,
        limit=limit,
        after=after,
        retained_turns=retained_turns,
        local_content_access=_local_content_access(container, request, current),
    )
    page.team_name = profile.team_name
    page.user_display_name = profile.user_display_name
    page.user_first_name = profile.user_first_name
    page.user_email = profile.user_email
    page.has_failed_turn = profile.has_failed_turn
    page.agent_role = profile.agent_role
    page.agent_description = profile.agent_description
    page.user_avatar_image_url = urls.get("owner")
    page.team_avatar_image_url = urls.get("team")
    return page


@router.get(
    "/admin/conversation-traces/{session_id}/history-access",
    operation_id="get_conversation_trace_history_access",
)
async def get_conversation_trace_history_access(
    session_id: SessionId,
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
    exchange_id: Annotated[str | None, Query(min_length=1, max_length=255)] = None,
) -> TraceHistoryAccess:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or not reference.visible or reference.runtime_id != runtime_id:
        raise HTTPException(403, "trace_history_access_denied")
    grant = reference.consent
    return TraceHistoryAccess(
        owner_id=reference.owner_id,
        cutoff=grant.cutoff if grant is not None else None,
        grant_id=grant.grant_id if grant is not None else None,
        local_content_access=_local_content_access(container, request, reference),
        captured_rank=(
            await store.capture_start_rank(session_id, exchange_id)
            if exchange_id is not None
            else None
        ),
    )


@router.get(
    "/admin/conversation-traces/{session_id}/history/{exchange_id}",
    operation_id="get_conversation_trace_history",
)
async def get_conversation_trace_history(
    session_id: SessionId,
    exchange_id: ExchangeId,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
    after_rank: Annotated[int, Query(ge=-1, lt=2**31)] = -1,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> TraceHistoryTranscript:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if (
        reference is None
        or not reference.visible
        or exchange_id in {".", ".."}
        or (
            reference.consent is None
            and not _local_content_access(container, request, reference)
        )
    ):
        raise HTTPException(403, "trace_history_access_denied")
    result = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-history-turns/{quote(exchange_id, safe='')}",
        _TRANSCRIPT,
        params={"after_rank": after_rank, "limit": limit},
    )
    current = await store.reference(session_id)
    if current is None or not current.visible or current.consent != reference.consent:
        raise HTTPException(403, "trace_history_access_denied")
    return result


@router.get(
    "/admin/conversation-traces/{session_id}/spans/{exchange_id}",
    operation_id="list_conversation_trace_spans",
)
async def list_conversation_trace_spans(
    session_id: SessionId,
    exchange_id: ExchangeId,
    container: Container,
    _user: Operator,
    response: Response,
) -> list[OtlpTraceSpan]:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or not reference.visible:
        raise HTTPException(404, "trace_conversation_not_found")
    return await store.otel_spans(session_id, exchange_id)


@router.get(
    "/admin/conversation-traces/{session_id}/http/{exchange_id}",
    operation_id="list_conversation_trace_http_attempts",
)
async def list_conversation_trace_http_attempts(
    session_id: SessionId,
    exchange_id: ExchangeId,
    container: Container,
    _user: Operator,
    response: Response,
) -> list[TraceHttpAttempt]:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or not reference.visible:
        raise HTTPException(404, "conversation_trace_not_found")
    return [
        attempt
        for attempt in await store.http_attempts(session_id, exchange_id)
        if attempt.tool_ref is None
    ]


async def _artifact_permission(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    request: Request,
    exchange_id: str,
    *,
    kind: str,
) -> tuple[TraceConversationReference, bool, TraceConsentGrant | None]:
    if reference is None or not reference.visible or exchange_id in {".", ".."}:
        raise HTTPException(403, f"trace_{kind}_access_denied")
    store = container.get_conversation_trace_store()
    local = _local_content_access(container, request, reference)
    grant = reference.consent
    rank = await store.capture_start_rank(reference.session_id, exchange_id)
    if rank is None or (
        not local
        and (grant is None or not grant.cutoff.covers_exchange(rank, exchange_id))
    ):
        raise HTTPException(403, f"trace_{kind}_access_denied")
    return reference, local, grant


async def _masked_access(
    store: ConversationTraceStore,
    reference: TraceConversationReference | None,
    exchange_id: str,
    kind: TraceMaskedKind,
    ref: str | None,
) -> TraceMaskedAccess:
    """Authorize diagnostic metadata without granting access to original bytes."""
    if reference is None or not reference.visible or exchange_id in {".", ".."}:
        raise HTTPException(403, "trace_masked_access_denied")
    session_id = reference.session_id
    access = TraceMaskedAccess(owner_id=reference.owner_id)
    if kind == TraceMaskedKind.HISTORY and ref is None:
        if await store.capture_start_rank(session_id, exchange_id) is not None:
            return access
        if reference.consent is not None:
            return access.model_copy(
                update={"highest_rank": reference.consent.cutoff.last_rank}
            )
    elif ref is not None:
        if kind == TraceMaskedKind.HTTP:
            for attempt in await store.http_attempts(session_id, exchange_id):
                if (
                    attempt.ref == ref
                    and attempt.completeness != TraceHttpCompleteness.UNAVAILABLE
                ):
                    return access.model_copy(
                        update={"remote_tool": attempt.tool_ref is not None}
                    )
        elif kind in (TraceMaskedKind.MODEL, TraceMaskedKind.TOOL):
            calls = (
                await store.model_calls(session_id, exchange_id)
                if kind == TraceMaskedKind.MODEL
                else await store.tool_calls(session_id, exchange_id)
            )
            if any(
                call.ref == ref
                and call.completeness != TraceHttpCompleteness.UNAVAILABLE
                for call in calls
            ):
                return access
        elif kind in (TraceMaskedKind.SSE, TraceMaskedKind.SSE_HEADERS):
            for segment in await store.sse_segments(session_id, exchange_id):
                for lane in segment.lanes:
                    if lane.ref != ref:
                        continue
                    if kind == TraceMaskedKind.SSE and not lane.page_starts_ms:
                        break
                    if (
                        kind == TraceMaskedKind.SSE_HEADERS
                        and not lane.headers_available
                    ):
                        break
                    return access.model_copy(
                        update={"outgoing": lane is segment.outgoing}
                    )
    raise HTTPException(404, "trace_masked_unavailable")


@router.get(
    "/admin/conversation-traces/{session_id}/masked-access",
    operation_id="get_conversation_trace_masked_access",
)
async def get_conversation_trace_masked_access(
    session_id: SessionId,
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    exchange_id: Annotated[str, Query(min_length=1, max_length=255)],
    kind: TraceMaskedKind,
    container: Container,
    _user: Operator,
    response: Response,
    ref: MaskedRef = None,
) -> TraceMaskedAccess:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or reference.runtime_id != runtime_id:
        raise HTTPException(403, "trace_masked_access_denied")
    return await _masked_access(store, reference, exchange_id, kind, ref)


@router.get(
    "/admin/conversation-traces/{session_id}/masked/{exchange_id}/{kind}",
    operation_id="get_conversation_trace_masked_evidence",
)
async def get_conversation_trace_masked_evidence(
    session_id: SessionId,
    exchange_id: ExchangeId,
    kind: TraceMaskedKind,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
    ref: MaskedRef = None,
    index: Annotated[int, Query(ge=0, lt=2**31)] = 0,
    after_rank: Annotated[int, Query(ge=-1, lt=2**31)] = -1,
) -> TraceMaskedEvidence:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    access = await _masked_access(store, reference, exchange_id, kind, ref)
    assert reference is not None
    params: dict[str, str | int] = {"index": index, "after_rank": after_rank}
    if ref is not None:
        params["ref"] = ref
    result = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-masked/{quote(exchange_id, safe='')}/{kind}",
        _MASKED_EVIDENCE,
        params=params,
        max_bytes=_EXPORT_RUNTIME_RESPONSE_BYTES,
    )
    current = await store.reference(session_id)
    if (
        current is None
        or current.runtime_id != reference.runtime_id
        or access != await _masked_access(store, current, exchange_id, kind, ref)
    ):
        raise HTTPException(403, "trace_masked_access_denied")
    return result


async def _http_artifact_access(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    request: Request,
    exchange_id: str,
    ref: str,
) -> TraceHttpArtifactAccess:
    reference, local, grant = await _artifact_permission(
        container, reference, request, exchange_id, kind="http"
    )
    store = container.get_conversation_trace_store()
    attempts = await store.http_attempts(reference.session_id, exchange_id)
    attempt = next((item for item in attempts if item.ref == ref), None)
    if attempt is None or attempt.completeness == TraceHttpCompleteness.UNAVAILABLE:
        raise HTTPException(404, "trace_http_unavailable")
    if not local and (
        grant is None
        or attempt.observed_through_rank is None
        or attempt.observed_through_rank > grant.cutoff.last_rank
    ):
        raise HTTPException(403, "trace_http_access_denied")
    return TraceHttpArtifactAccess(
        grant_id=grant.grant_id if grant is not None else None,
        local_content_access=local,
        attempt=attempt,
    )


@router.get(
    "/admin/conversation-traces/{session_id}/http-access",
    operation_id="get_conversation_trace_http_access",
)
async def get_conversation_trace_http_access(
    session_id: SessionId,
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    exchange_id: Annotated[str, Query(min_length=1, max_length=255)],
    ref: Annotated[str, Query(pattern=r"^[0-9a-f]{32}$")],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceHttpArtifactAccess:
    response.headers["Cache-Control"] = "no-store"
    reference = await container.get_conversation_trace_store().reference(session_id)
    if reference is None or reference.runtime_id != runtime_id:
        raise HTTPException(403, "trace_http_access_denied")
    return await _http_artifact_access(container, reference, request, exchange_id, ref)


@router.get(
    "/admin/conversation-traces/{session_id}/http/{exchange_id}/{ref}",
    operation_id="get_conversation_trace_http_evidence",
)
async def get_conversation_trace_http_evidence(
    session_id: SessionId,
    exchange_id: ExchangeId,
    ref: ArtifactRef,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
    request_offset: Annotated[int, Query(ge=0, lt=2**31)] = 0,
    response_offset: Annotated[int, Query(ge=0, lt=2**31)] = 0,
) -> TraceHttpEvidence:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    access = await _http_artifact_access(
        container, reference, request, exchange_id, ref
    )
    assert reference is not None
    result = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-http/{quote(exchange_id, safe='')}/{ref}",
        _HTTP_EXCHANGE,
        params={"request_offset": request_offset, "response_offset": response_offset},
    )
    if access != await _http_artifact_access(
        container, await store.reference(session_id), request, exchange_id, ref
    ):
        raise HTTPException(403, "trace_http_access_denied")
    return result


@router.get(
    "/admin/conversation-traces/{session_id}/sse/{exchange_id}",
    operation_id="list_conversation_trace_sse_segments",
)
async def list_conversation_trace_sse_segments(
    session_id: SessionId,
    exchange_id: ExchangeId,
    container: Container,
    _user: Operator,
    response: Response,
) -> list[TraceSseSegment]:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or not reference.visible:
        raise HTTPException(404, "conversation_trace_not_found")
    return await store.sse_segments(session_id, exchange_id)


async def _sse_lane_access(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    request: Request,
    exchange_id: str,
    ref: str,
) -> tuple[TraceSseHeaderAccess, TraceSseLane]:
    reference, local, grant = await _artifact_permission(
        container, reference, request, exchange_id, kind="sse"
    )
    segment, lane = await _find_sse_lane(
        container, reference.session_id, exchange_id, ref
    )
    if not local and (
        grant is None
        or segment.observed_through_rank is None
        or segment.observed_through_rank > grant.cutoff.last_rank
    ):
        raise HTTPException(403, "trace_sse_access_denied")
    return (
        TraceSseHeaderAccess(
            grant_id=grant.grant_id if grant is not None else None,
            local_content_access=local,
        ),
        lane,
    )


async def _find_sse_lane(
    container: ControlPlaneContainer, session_id: str, exchange_id: str, ref: str
) -> tuple[TraceSseSegment, TraceSseLane]:
    segments = await container.get_conversation_trace_store().sse_segments(
        session_id, exchange_id
    )
    for segment in segments:
        lane = next((lane for lane in segment.lanes if lane.ref == ref), None)
        if lane is not None:
            return segment, lane
    raise HTTPException(404, "trace_sse_unavailable")


async def _sse_index_access(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    exchange_id: str,
    ref: str,
    index: int,
) -> TraceConversationReference:
    if reference is None or not reference.visible or exchange_id in {".", ".."}:
        raise HTTPException(403, "trace_sse_access_denied")
    _, lane = await _find_sse_lane(container, reference.session_id, exchange_id, ref)
    if not lane.page_starts_ms or not 0 <= index < lane.frame_count:
        raise HTTPException(404, "trace_sse_unavailable")
    return reference


async def _sse_artifact_access(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    request: Request,
    exchange_id: str,
    ref: str,
    index: int,
) -> TraceSseArtifactAccess:
    access, lane = await _sse_lane_access(
        container, reference, request, exchange_id, ref
    )
    if not lane.page_starts_ms or not 0 <= index < lane.frame_count:
        raise HTTPException(404, "trace_sse_unavailable")
    return TraceSseArtifactAccess(
        grant_id=access.grant_id,
        local_content_access=access.local_content_access,
        index=index,
    )


async def _sse_header_access(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    request: Request,
    exchange_id: str,
    ref: str,
) -> TraceSseHeaderAccess:
    access, lane = await _sse_lane_access(
        container, reference, request, exchange_id, ref
    )
    if not lane.headers_available:
        raise HTTPException(404, "trace_sse_unavailable")
    return access


@router.get(
    "/admin/conversation-traces/{session_id}/sse-access",
    operation_id="get_conversation_trace_sse_access",
)
async def get_conversation_trace_sse_access(
    session_id: SessionId,
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    exchange_id: Annotated[str, Query(min_length=1, max_length=255)],
    ref: Annotated[str, Query(pattern=r"^[0-9a-f]{32}$")],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
    index: Annotated[int, Query(ge=0, lt=2**31)],
    metadata_only: bool = False,
) -> TraceSseArtifactAccess:
    response.headers["Cache-Control"] = "no-store"
    reference = await container.get_conversation_trace_store().reference(session_id)
    if reference is None or reference.runtime_id != runtime_id:
        raise HTTPException(403, "trace_sse_access_denied")
    if metadata_only:
        await _sse_index_access(container, reference, exchange_id, ref, index)
        return TraceSseArtifactAccess(index=index)
    return await _sse_artifact_access(
        container, reference, request, exchange_id, ref, index
    )


@router.get(
    "/admin/conversation-traces/{session_id}/sse/{exchange_id}/{ref}/{index}",
    operation_id="get_conversation_trace_sse_frame",
)
async def get_conversation_trace_sse_frame(
    session_id: SessionId,
    exchange_id: ExchangeId,
    ref: ArtifactRef,
    index: FrameIndex,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceSseFrame:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    access = await _sse_artifact_access(
        container, reference, request, exchange_id, ref, index
    )
    assert reference is not None
    result = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-sse/{quote(exchange_id, safe='')}/{ref}/{index}",
        _SSE_FRAME,
    )
    if access != await _sse_artifact_access(
        container, await store.reference(session_id), request, exchange_id, ref, index
    ):
        raise HTTPException(403, "trace_sse_access_denied")
    return result


@router.get(
    "/admin/conversation-traces/{session_id}/sse-frames/{exchange_id}/{ref}/{page}",
    operation_id="get_conversation_trace_sse_frame_page",
)
async def get_conversation_trace_sse_frame_page(
    session_id: SessionId,
    exchange_id: ExchangeId,
    ref: ArtifactRef,
    page: Annotated[int, Path(ge=0, lt=2**31 // TRACE_SSE_PAGE_FRAMES)],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceSseFramePage:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    index = page * TRACE_SSE_PAGE_FRAMES
    access = await _sse_artifact_access(
        container, reference, request, exchange_id, ref, index
    )
    assert reference is not None
    result = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-sse-frames/{quote(exchange_id, safe='')}/{ref}/{page}",
        _SSE_PAGE,
    )
    if access != await _sse_artifact_access(
        container, await store.reference(session_id), request, exchange_id, ref, index
    ):
        raise HTTPException(403, "trace_sse_access_denied")
    return result


@router.get(
    "/admin/conversation-traces/{session_id}/sse-index/{exchange_id}/{ref}/{page}",
    operation_id="get_conversation_trace_sse_index_page",
)
async def get_conversation_trace_sse_index_page(
    session_id: SessionId,
    exchange_id: ExchangeId,
    ref: ArtifactRef,
    page: Annotated[int, Path(ge=0, lt=2**31 // TRACE_SSE_PAGE_FRAMES)],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceSseFrameIndexPage:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    index = page * TRACE_SSE_PAGE_FRAMES
    reference = await _sse_index_access(
        container, await store.reference(session_id), exchange_id, ref, index
    )
    result = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-sse-index/{quote(exchange_id, safe='')}/{ref}/{page}",
        _SSE_INDEX_PAGE,
    )
    current = await _sse_index_access(
        container, await store.reference(session_id), exchange_id, ref, index
    )
    if (current.runtime_id, current.team_id, current.owner_id) != (
        reference.runtime_id,
        reference.team_id,
        reference.owner_id,
    ):
        raise HTTPException(403, "trace_sse_access_denied")
    return result


@router.get(
    "/admin/conversation-traces/{session_id}/sse-header-access",
    operation_id="get_conversation_trace_sse_header_access",
)
async def get_conversation_trace_sse_header_access(
    session_id: SessionId,
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    exchange_id: Annotated[str, Query(min_length=1, max_length=255)],
    ref: Annotated[str, Query(pattern=r"^[0-9a-f]{32}$")],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceSseHeaderAccess:
    response.headers["Cache-Control"] = "no-store"
    reference = await container.get_conversation_trace_store().reference(session_id)
    if reference is None or reference.runtime_id != runtime_id:
        raise HTTPException(403, "trace_sse_access_denied")
    return await _sse_header_access(container, reference, request, exchange_id, ref)


@router.get(
    "/admin/conversation-traces/{session_id}/sse-headers/{exchange_id}/{ref}",
    operation_id="get_conversation_trace_sse_headers",
)
async def get_conversation_trace_sse_headers(
    session_id: SessionId,
    exchange_id: ExchangeId,
    ref: ArtifactRef,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceSseHeaders:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    access = await _sse_header_access(container, reference, request, exchange_id, ref)
    assert reference is not None
    result = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-sse-headers/{quote(exchange_id, safe='')}/{ref}",
        _SSE_HEADERS,
    )
    if access != await _sse_header_access(
        container, await store.reference(session_id), request, exchange_id, ref
    ):
        raise HTTPException(403, "trace_sse_access_denied")
    return result


@router.get(
    "/admin/conversation-traces/{session_id}/model/{exchange_id}",
    operation_id="list_conversation_trace_model_calls",
)
async def list_conversation_trace_model_calls(
    session_id: SessionId,
    exchange_id: ExchangeId,
    container: Container,
    _user: Operator,
    response: Response,
) -> list[TraceModelCall]:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or not reference.visible:
        raise HTTPException(404, "conversation_trace_not_found")
    return list(await store.model_calls(session_id, exchange_id))


async def _model_artifact_access(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    request: Request,
    exchange_id: str,
    ref: str,
) -> tuple[TraceModelArtifactAccess, TraceModelIndex]:
    reference, local, grant = await _artifact_permission(
        container, reference, request, exchange_id, kind="model"
    )
    calls = await container.get_conversation_trace_store().model_calls(
        reference.session_id, exchange_id
    )
    call = next((item for item in calls if item.ref == ref), None)
    if call is None or call.completeness == TraceHttpCompleteness.UNAVAILABLE:
        raise HTTPException(404, "trace_model_unavailable")
    if not local and (
        grant is None
        or call.observed_through_rank is None
        or call.observed_through_rank > grant.cutoff.last_rank
    ):
        raise HTTPException(403, "trace_model_access_denied")
    return TraceModelArtifactAccess(
        grant_id=grant.grant_id if grant is not None else None,
        local_content_access=local,
        owner_id=reference.owner_id,
        observed_through_rank=call.observed_through_rank,
    ), call


@router.get(
    "/admin/conversation-traces/{session_id}/model-access",
    operation_id="get_conversation_trace_model_access",
)
async def get_conversation_trace_model_access(
    session_id: SessionId,
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    exchange_id: Annotated[str, Query(min_length=1, max_length=255)],
    ref: Annotated[str, Query(pattern=r"^[0-9a-f]{32}$")],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceModelArtifactAccess:
    response.headers["Cache-Control"] = "no-store"
    reference = await container.get_conversation_trace_store().reference(session_id)
    if reference is None or reference.runtime_id != runtime_id:
        raise HTTPException(403, "trace_model_access_denied")
    access, _ = await _model_artifact_access(
        container, reference, request, exchange_id, ref
    )
    return access


@router.get(
    "/admin/conversation-traces/{session_id}/model/{exchange_id}/{ref}",
    operation_id="get_conversation_trace_model_evidence",
)
async def get_conversation_trace_model_evidence(
    session_id: SessionId,
    exchange_id: ExchangeId,
    ref: ArtifactRef,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceModelEvidence:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    access, call = await _model_artifact_access(
        container, reference, request, exchange_id, ref
    )
    assert reference is not None
    evidence = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-model/{quote(exchange_id, safe='')}/{ref}",
        _MODEL_EVIDENCE,
    )
    origins = await store.model_origins(
        session_id,
        exchange_id,
        call,
        cutoff_rank=reference.consent.cutoff.last_rank
        if reference.consent is not None and not access.local_content_access
        else None,
    )
    current, _ = await _model_artifact_access(
        container, await store.reference(session_id), request, exchange_id, ref
    )
    if access != current:
        raise HTTPException(403, "trace_model_access_denied")
    return evidence.model_copy(update={"origins": origins})


@router.get(
    "/admin/conversation-traces/{session_id}/tool/{exchange_id}",
    operation_id="list_conversation_trace_tool_calls",
)
async def list_conversation_trace_tool_calls(
    session_id: SessionId,
    exchange_id: ExchangeId,
    container: Container,
    _user: Operator,
    response: Response,
) -> list[TraceToolCall]:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    if reference is None or not reference.visible:
        raise HTTPException(404, "conversation_trace_not_found")
    return await store.tool_calls(session_id, exchange_id)


async def _tool_artifact_access(
    container: ControlPlaneContainer,
    reference: TraceConversationReference | None,
    request: Request,
    exchange_id: str,
    ref: str,
) -> TraceToolArtifactAccess:
    reference, local, grant = await _artifact_permission(
        container, reference, request, exchange_id, kind="tool"
    )
    calls = await container.get_conversation_trace_store().tool_calls(
        reference.session_id, exchange_id
    )
    call = next((call for call in calls if call.ref == ref), None)
    if call is None or call.completeness == TraceHttpCompleteness.UNAVAILABLE:
        raise HTTPException(404, "trace_tool_unavailable")
    if not local and (
        grant is None
        or call.observed_through_rank is None
        or call.observed_through_rank > grant.cutoff.last_rank
    ):
        raise HTTPException(403, "trace_tool_access_denied")
    return TraceToolArtifactAccess(
        grant_id=grant.grant_id if grant is not None else None,
        local_content_access=local,
        observed_through_rank=call.observed_through_rank,
    )


@router.get(
    "/admin/conversation-traces/{session_id}/tool-access",
    operation_id="get_conversation_trace_tool_access",
)
async def get_conversation_trace_tool_access(
    session_id: SessionId,
    runtime_id: Annotated[str, Query(min_length=1, max_length=255)],
    exchange_id: Annotated[str, Query(min_length=1, max_length=255)],
    ref: Annotated[str, Query(pattern=r"^[0-9a-f]{32}$")],
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceToolArtifactAccess:
    response.headers["Cache-Control"] = "no-store"
    reference = await container.get_conversation_trace_store().reference(session_id)
    if reference is None or reference.runtime_id != runtime_id:
        raise HTTPException(403, "trace_tool_access_denied")
    return await _tool_artifact_access(container, reference, request, exchange_id, ref)


@router.get(
    "/admin/conversation-traces/{session_id}/tool/{exchange_id}/{ref}",
    operation_id="get_conversation_trace_tool_evidence",
)
async def get_conversation_trace_tool_evidence(
    session_id: SessionId,
    exchange_id: ExchangeId,
    ref: ArtifactRef,
    container: Container,
    _user: Operator,
    request: Request,
    response: Response,
) -> TraceToolEvidence:
    response.headers["Cache-Control"] = "no-store"
    store = container.get_conversation_trace_store()
    reference = await store.reference(session_id)
    access = await _tool_artifact_access(
        container, reference, request, exchange_id, ref
    )
    assert reference is not None
    evidence = await _runtime_history(
        container,
        reference,
        request.headers.get("Authorization", ""),
        f"trace-tool/{quote(exchange_id, safe='')}/{ref}",
        _TOOL_EVIDENCE,
    )
    if access != await _tool_artifact_access(
        container, await store.reference(session_id), request, exchange_id, ref
    ):
        raise HTTPException(403, "trace_tool_access_denied")
    return evidence


async def _runtime_trace_write(
    container: ControlPlaneContainer,
    operation: Callable[[ConversationTraceStore], Awaitable[_TraceResponse]],
    *,
    unavailable: str = "trace_write_unavailable",
) -> _TraceResponse:
    store = container.get_conversation_trace_store()
    try:
        return await store.run_runtime_write(lambda: operation(store))
    except TraceWriteUnavailable as exc:
        raise HTTPException(503, unavailable) from exc


@router.post(
    "/internal/runtimes/{runtime_id}/conversation-traces/admit",
    response_model=TraceAdmission | None,
)
async def admit_trace_turn(
    body: TraceAdmissionRequest,
    container: Container,
    runtime_id: Runtime,
    request: Request,
    response: Response,
) -> TraceAdmission | None:
    raw_segment = request.headers.get(TRACE_SEGMENT_HEADER)
    try:
        segment_id = UUID(raw_segment) if raw_segment is not None else None
    except ValueError as exc:
        raise HTTPException(400, "invalid_trace_segment") from exc
    try:
        return await _runtime_trace_write(
            container,
            lambda store: store.admit(
                runtime_id,
                body,
                segment_id=segment_id,
                resuming=request.headers.get(TRACE_RESUME_HEADER) == "true",
            ),
            unavailable="trace_admission_unavailable",
        )
    except TraceFlushInProgress:
        response.headers[TRACE_ADMISSION_STATUS_HEADER] = "flush_in_progress"
        return None


@router.put(
    "/internal/runtimes/{runtime_id}/conversation-traces/reconcile/{segment_id}",
    status_code=204,
)
async def reconcile_trace_admission(
    segment_id: UUID,
    body: TraceAdmissionReconciliation,
    container: Container,
    runtime_id: Runtime,
    content_policy_blocked: Annotated[
        str, Header(alias=TRACE_CONTENT_POLICY_HEADER)
    ] = "",
) -> Response:
    body.facts.content_policy_blocked = content_policy_blocked == "true"
    accepted = await _runtime_trace_write(
        container,
        lambda store: store.reconcile_admission(runtime_id, segment_id, body),
        unavailable="trace_admission_unavailable",
    )
    if not accepted:
        raise HTTPException(409, "trace_capture_no_longer_writable")
    return Response(status_code=204)


@router.post("/internal/runtimes/{runtime_id}/conversation-traces/owner-hidden")
async def get_trace_owner_hidden_sessions(
    body: TraceOwnerVisibilityRequest, container: Container, runtime_id: Runtime
) -> list[str]:
    return await container.get_session_metadata_store().owner_hidden_sessions(
        runtime_id, body.user_id, body.session_ids
    )


@router.post("/internal/runtimes/{runtime_id}/conversation-traces/{capture_id}/reserve")
async def reserve_trace_storage(
    capture_id: UUID,
    body: TraceStorageReservation,
    container: Container,
    runtime_id: Runtime,
) -> TraceStorageReservationState:
    return await _runtime_trace_write(
        container,
        lambda store: store.reserve_storage(runtime_id, str(capture_id), body),
    )


@router.put(
    "/internal/runtimes/{runtime_id}/conversation-traces/{capture_id}/publications/{publication_id}",
    status_code=204,
)
async def settle_incremental_trace_storage(
    capture_id: UUID,
    publication_id: UUID,
    body: TraceStoragePublication,
    container: Container,
    runtime_id: Runtime,
) -> Response:
    """Settle one authorized block upload without finalizing its execution segment."""
    if body.publication_id != publication_id:
        raise HTTPException(409, "trace_capture_no_longer_writable")
    accepted = await _runtime_trace_write(
        container,
        lambda store: store.settle_incremental_storage(
            runtime_id, str(capture_id), body
        ),
    )
    if not accepted:
        raise HTTPException(409, "trace_capture_no_longer_writable")
    return Response(status_code=204)


@router.post("/internal/runtimes/{runtime_id}/conversation-traces/cleanup")
async def claim_trace_storage_cleanup(
    container: Container, runtime_id: Runtime
) -> TraceStorageCleanup | None:
    (
        work,
        (expired, history_only, evicted),
    ) = await _runtime_trace_write(
        container, lambda store: store.next_storage_cleanup(runtime_id)
    )
    if expired or history_only or evicted:
        emit_audit_log(
            "conversation_trace.lifecycle.retired",
            runtime_id=runtime_id,
            expired_captures=expired,
            expired_history_reports=history_only,
            evicted_captures=evicted,
        )
    return work


@router.put(
    "/internal/runtimes/{runtime_id}/conversation-traces/cleanup/{work_id}",
    status_code=204,
)
async def acknowledge_trace_storage_cleanup(
    work_id: UUID,
    body: TraceStorageCleanupResult,
    container: Container,
    runtime_id: Runtime,
) -> Response:
    await _runtime_trace_write(
        container,
        lambda store: store.finish_storage_cleanup(runtime_id, str(work_id), body),
    )
    return Response(status_code=204)


@router.put(
    "/internal/runtimes/{runtime_id}/conversation-traces/{capture_id}", status_code=204
)
async def finalize_trace_turn(
    capture_id: UUID,
    body: TraceFinalization,
    container: Container,
    runtime_id: Runtime,
    content_policy_blocked: Annotated[
        str, Header(alias=TRACE_CONTENT_POLICY_HEADER)
    ] = "",
) -> Response:
    body.content_policy_blocked = content_policy_blocked == "true"
    accepted = await _runtime_trace_write(
        container, lambda store: store.finalize(runtime_id, str(capture_id), body)
    )
    if not accepted:
        raise HTTPException(409, "trace_capture_no_longer_writable")
    return Response(status_code=204)
