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

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, TypeVar
from uuid import UUID, uuid4

from fred_core.conversation_trace import (
    MAX_TRACE_SPANS,
    TRACE_MAX_HTTP_ATTEMPTS,
    TRACE_MAX_MODEL_CALLS,
    TRACE_MAX_SSE_SEGMENTS,
    TRACE_MAX_TOOL_CALLS,
    OtlpTraceSpan,
    TraceAdmission,
    TraceAdmissionReconciliation,
    TraceAdmissionRequest,
    TraceAvailability,
    TraceCheckpointStatus,
    TraceDegradation,
    TraceFinalization,
    TraceFinalizationFacts,
    TraceHistoryBoundary,
    TraceHistoryIncident,
    TraceHttpAttempt,
    TraceHttpCompleteness,
    TraceModelIndex,
    TraceModelOrigin,
    TraceOutcome,
    TraceSseAvailability,
    TraceSseSegment,
    TraceStorageCleanup,
    TraceStorageCleanupResult,
    TraceStoragePublication,
    TraceStorageReservation,
    TraceStorageReservationState,
    TraceToolCall,
)
from fred_core.history.history_schema import TraceFailureCategory
from fred_core.sql import make_session_factory, use_session
from fred_core.sql.bounded_work import BoundedSqlWork
from fred_core.teams.team_metatada_models import TeamMetadataRow
from fred_core.users.user_models import UserRow
from sqlalchemy import (
    Row,
    Select,
    String,
    and_,
    case,
    cast,
    column,
    func,
    literal,
    or_,
    select,
    text,
    true,
    tuple_,
    update,
    values,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.orm import aliased, defer, load_only, undefer

from control_plane_backend.agent_instances.store import read_agent_tuning
from control_plane_backend.conversation_traces import capacity
from control_plane_backend.conversation_traces.catalog import (
    catalog_failure_rows,
    catalog_rows,
    catalog_selection,
    content_policy_http_status,
    cursor_revision,
    list_catalog_teams,
    trace_user_display_name,
    trace_user_match,
)
from control_plane_backend.conversation_traces.schemas import (
    ConversationTraceCatalog,
    ConversationTraceDetail,
    ConversationTraceSettings,
    ConversationTraceSettingsUpdate,
    ConversationTraceSummary,
    ConversationTraceTurn,
    TraceCaptureStatus,
    TraceCatalogFilters,
    TraceCatalogSelectionEntry,
    TraceCatalogTurnFailure,
    TraceChatStreamEnd,
    TraceConsentGrant,
    TraceContentAccess,
    TraceOutcomeFilter,
    TraceReportedFailure,
    TraceTeamOption,
)
from control_plane_backend.models.agent_instance_models import AgentInstanceRow
from control_plane_backend.models.base import utcnow
from control_plane_backend.models.conversation_trace_models import (
    ConversationTraceConsentRow,
    ConversationTraceIncidentRow,
    ConversationTraceInvalidToolRow,
    ConversationTraceSettingsRow,
    ConversationTraceTurnRow,
    TraceSegmentReceipt,
)
from control_plane_backend.models.session_metadata_models import SessionMetadataRow

_TERMINAL_OUTCOMES = (TraceOutcome.COMPLETED, TraceOutcome.FAILED)
_RUNTIME_WRITE_SECONDS = 0.65
_TraceWriteResult = TypeVar("_TraceWriteResult")


def _catalog_outcomes(row: Row[Any]) -> list[TraceOutcomeFilter]:
    outcomes: list[TraceOutcomeFilter] = []
    if row.chat_stream_end == TraceChatStreamEnd.STOP_REQUESTED:
        outcomes.append(TraceChatStreamEnd.STOP_REQUESTED)
    if row.failure_outcomes:
        primary = (
            TraceFailureCategory.STREAM_INTERRUPTED.value
            if row.chat_stream_end == TraceChatStreamEnd.DISCONNECTED
            else row.failure_category or row.outcome
        )
        for failure in sorted(
            row.failure_outcomes.split(","), key=lambda value: (value != primary, value)
        ):
            outcomes.append(
                TraceOutcome.FAILED
                if failure == TraceOutcome.FAILED.value
                else TraceFailureCategory(failure)
            )
    return outcomes or [
        "in_progress"
        if row.catalog_outcome == "in_progress"
        else TraceOutcome(row.outcome)
    ]


def _admission_owner(runtime_id: str, request: TraceAdmissionRequest) -> Select[str]:
    owner = SessionMetadataRow
    agent = AgentInstanceRow
    return (
        select(agent.display_name)
        .select_from(owner)
        .join(
            agent,
            and_(
                agent.agent_instance_id == owner.agent_instance_id,
                agent.team_id == owner.team_id,
            ),
        )
        .where(
            owner.session_id == request.session_id,
            owner.user_id == request.user_id,
            owner.agent_instance_id == request.agent_instance_id,
            owner.deleted_at.is_(None),
            owner.trace_erasing.is_(False),
            agent.source_runtime_id == runtime_id,
        )
        .with_for_update(of=owner)
    )


async def _lock_writable_owner(
    session: AsyncSession, runtime_id: str, capture_id: str
) -> str | None:
    owner = SessionMetadataRow
    turn = ConversationTraceTurnRow
    return await session.scalar(
        select(owner.session_id)
        .join(turn, turn.session_id == owner.session_id)
        .where(
            turn.capture_id == capture_id,
            turn.runtime_id == runtime_id,
            owner.deleted_at.is_(None),
            owner.trace_erasing.is_(False),
        )
        .with_for_update(of=owner)
    )


def _segment_receipt(
    row: ConversationTraceTurnRow, segment_id: str | UUID | None
) -> TraceSegmentReceipt | None:
    if segment_id is None:
        return None
    return next(
        (
            receipt
            for receipt in row.segment_receipts or []
            if receipt["id"] == str(segment_id)
        ),
        None,
    )


def _has_pending_segment(turn, segment_id: str, *, postgres: bool):
    if postgres:
        return cast(turn.segment_receipts, JSONB).contains(
            [{"id": segment_id, "facts": False, "discarded": False}]
        )
    entries = func.json_each(turn.segment_receipts).table_valued("value")
    return (
        select(literal(1))
        .select_from(entries)
        .where(
            func.json_extract(entries.c.value, "$.id") == segment_id,
            func.json_extract(entries.c.value, "$.facts") == 0,
            func.json_extract(entries.c.value, "$.discarded") == 0,
        )
        .correlate(turn)
        .exists()
    )


async def _writable_storage_turn(
    session: AsyncSession, runtime_id: str, capture_id: str
) -> ConversationTraceTurnRow | None:
    """Fence session deletion and load the small per-turn storage write context."""
    if await _lock_writable_owner(session, runtime_id, capture_id) is None:
        return None
    turn = ConversationTraceTurnRow
    return await session.get(
        turn,
        capture_id,
        options=(
            load_only(
                turn.capture_id, turn.session_id, turn.outcome, turn.segment_receipts
            ),
        ),
    )


def _replace_receipt(
    row: ConversationTraceTurnRow,
    receipt: TraceSegmentReceipt,
    *,
    facts: bool = True,
    published: bool,
    discarded: bool = False,
    recording_complete: bool | None = None,
) -> None:
    updated = TraceSegmentReceipt(
        id=receipt["id"],
        offset_ms=receipt["offset_ms"],
        facts=facts,
        published=published,
        discarded=discarded,
    )
    if recording_complete is not None:
        updated["recording_complete"] = recording_complete
    if receipt.get("stop_requested"):
        updated["stop_requested"] = True
    receipts = [
        updated if entry is receipt else entry for entry in row.segment_receipts or []
    ]
    row.segment_receipts = receipts
    if all(entry["published"] for entry in receipts):
        row.capture_activity_at = None


def _record_content_policy(
    row: ConversationTraceTurnRow, result: TraceFinalizationFacts
) -> None:
    if (
        result.content_policy_blocked
        and result.outcome == row.outcome == TraceOutcome.FAILED
        and result.support_error_ref is not None
        and row.support_error_ref == result.support_error_ref
    ):
        row.content_policy_blocked = True


def _record_segment_facts(
    row: ConversationTraceTurnRow,
    result: TraceFinalizationFacts,
    receipt: TraceSegmentReceipt | None,
) -> None:
    receipts = row.segment_receipts or []
    newer_facts = receipt is not None and any(
        entry["facts"] and not entry["discarded"]
        for entry in receipts[receipts.index(receipt) + 1 :]
    )
    if row.outcome not in _TERMINAL_OUTCOMES and (
        not newer_facts or result.outcome in _TERMINAL_OUTCOMES
    ):
        row.completed_at = utcnow()
        row.outcome = result.outcome.value
        if (
            result.outcome == TraceOutcome.UNKNOWN
            and result.failure_category == TraceFailureCategory.STREAM_INTERRUPTED
        ):
            row.chat_stream_end = (
                TraceChatStreamEnd.STOP_REQUESTED
                if receipt is not None and receipt.get("stop_requested")
                else TraceChatStreamEnd.DISCONNECTED
            )
            row.chat_stream_result_segment_id = (
                receipt["id"] if receipt is not None else None
            )
        else:
            row.chat_stream_end = None
            row.chat_stream_result_segment_id = None
        if result.outcome == TraceOutcome.FAILED:
            row.failure_category = result.failure_category
            row.support_error_ref = result.support_error_ref
        start = receipt["offset_ms"] if receipt is not None else (row.duration_ms or 0)
        row.duration_ms = min(start + result.duration_ms, 2**31 - 1)
    if (
        result.checkpoint_status != TraceCheckpointStatus.UNKNOWN
        and row.checkpoint_status != TraceCheckpointStatus.PERSISTED
    ):
        row.checkpoint_status = result.checkpoint_status.value
    row.turn_number = row.turn_number or result.turn_number
    row.trace_id = row.trace_id or result.trace_id
    row.span_id = row.span_id or result.span_id
    row.call_ids = list(dict.fromkeys([*row.call_ids, *result.call_ids]))


async def _discard_segment(
    session: AsyncSession,
    row: ConversationTraceTurnRow,
    receipt: TraceSegmentReceipt | None,
) -> bool:
    if receipt is not None:
        if receipt["discarded"]:
            return True
        if receipt["facts"] or receipt["published"]:
            return False
        _replace_receipt(row, receipt, discarded=True, published=True)
        await capacity.discard_incremental_storage(
            session, row.capture_id, receipt["id"]
        )
    if row.completed_at is not None or not all(
        entry["discarded"] for entry in row.segment_receipts or []
    ):
        return True
    owner = SessionMetadataRow
    turn = ConversationTraceTurnRow
    session_id = row.session_id
    await session.delete(row)
    await session.flush()
    latest = select(func.max(turn.started_at)).where(turn.session_id == session_id)
    await session.execute(
        update(owner)
        .where(owner.session_id == session_id)
        .values(
            trace_last_captured_at=latest.scalar_subquery(),
            updated_at=owner.updated_at,
        )
    )
    return True


def _by_observed_rank(items: list[dict[str, object]]) -> list[dict[str, object]]:
    def rank(item: dict[str, object]) -> int:
        value = item.get("observed_through_rank")
        return value if isinstance(value, int) else 2**31

    return sorted(items, key=rank)


def _sse_start(segment: dict[str, object]) -> int:
    lane = segment.get("outgoing")
    provider = segment.get("provider")
    if lane is None and isinstance(provider, list) and provider:
        lane = provider[0]
    if isinstance(lane, dict) and isinstance(start := lane.get("started_ms"), int):
        return start
    return 2**31


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _availability(
    completed_at: datetime | None, outcome: str, http: str | None = None
) -> TraceAvailability:
    if http is not None:
        return TraceAvailability(http)
    return (
        TraceAvailability.PARTIAL
        if completed_at is None or outcome == TraceOutcome.UNKNOWN
        else TraceAvailability.METADATA_ONLY
    )


def _capture_status(
    row: ConversationTraceTurnRow, now: datetime
) -> TraceCaptureStatus | None:
    """Distinguish active receipt publication from complete or abandoned capture."""
    receipts = [entry for entry in row.segment_receipts or () if not entry["discarded"]]
    if any(not entry["published"] for entry in receipts):
        last_activity = max(
            _utc(time)
            for time in (row.capture_activity_at, row.completed_at, row.started_at)
            if time is not None
        )
        return (
            "saving"
            if last_activity > now - capacity.ACTIVE_CAPTURE_GRACE
            else "partial"
        )
    if any(entry.get("recording_complete") is False for entry in receipts):
        return "partial"
    if receipts and all(entry.get("recording_complete") is True for entry in receipts):
        return "complete"
    if row.http_availability == TraceAvailability.CAPTURED:
        return "complete"
    if row.http_availability == TraceAvailability.PARTIAL:
        return "partial"
    return None


def _consent(row: ConversationTraceConsentRow) -> TraceConsentGrant:
    return TraceConsentGrant(
        grant_id=row.grant_id,
        cutoff=TraceHistoryBoundary(
            exchange_id=row.exchange_id,
            first_rank=row.first_rank,
            last_rank=row.last_rank,
            turn_number=row.turn_number,
            started_at=_utc(row.started_at),
        ),
    )


def _consent_version(row: ConversationTraceConsentRow | None) -> str | None:
    if row is None:
        return None
    return f"{row.grant_id}:revoked" if row.revoked_at is not None else row.grant_id


def _sse_refs(segments: list[dict[str, object]]) -> set[str]:
    refs = set()
    for item in segments:
        lane = item.get("outgoing")
        provider = item.get("provider")
        if lane is None and isinstance(provider, list) and provider:
            lane = provider[0]
        if isinstance(lane, dict) and isinstance(ref := lane.get("ref"), str):
            refs.add(ref)
    return refs


def _stored_refs(result: TraceFinalization) -> set[str]:
    """Find every reference that finalization presents as physically readable."""
    refs = {
        item.ref
        for item in [*result.http_attempts, *result.model_calls, *result.tool_calls]
        if item.completeness != TraceHttpCompleteness.UNAVAILABLE
    }
    if result.sse is not None:
        refs.update(
            lane.ref
            for lane in result.sse.lanes
            if lane.page_starts_ms or lane.headers_available
        )
    return refs


@dataclass(frozen=True)
class TraceConversationReference:
    session_id: str
    team_id: str
    owner_id: str
    runtime_id: str | None
    agent_display_name: str
    has_capture: bool
    consent: TraceConsentGrant | None
    consent_version: str | None
    retained_after_delete: bool = False
    title: str | None = None
    title_revision: str | None = None
    title_authorized: bool = False
    agent_instance_id: str | None = None
    agent_kind: str | None = None

    @property
    def visible(self) -> bool:
        return self.has_capture or self.consent is not None


@dataclass(frozen=True)
class TraceConversationProfile:
    team_name: str | None = None
    team_avatar_key: str | None = None
    user_display_name: str | None = None
    user_first_name: str | None = None
    user_email: str | None = None
    user_avatar_key: str | None = None
    agent_role: str | None = None
    agent_description: str | None = None
    has_failed_turn: bool = False


@dataclass(frozen=True)
class TraceExportState:
    session_id: str
    grant_id: str | None
    title_revision: str | None
    retained_after_delete: bool
    capture_id: str | None


@dataclass(frozen=True)
class TraceEvidenceIndex:
    http: list[TraceHttpAttempt]
    sse: list[TraceSseSegment]
    model: list[TraceModelIndex]
    tool: list[TraceToolCall]


class TraceSessionNotFound(Exception):
    pass


class TraceWriteUnavailable(Exception):
    """The bounded diagnostic transaction could not complete."""


class TraceConsentDoesNotExtend(Exception):
    pass


class TraceConsentChanged(Exception):
    pass


class ConversationTraceStore:
    def __init__(
        self,
        engine: AsyncEngine,
        *,
        local_development: bool = False,
        runtime_write_slots: int = 7,
    ) -> None:
        self._sessions = make_session_factory(engine)
        self._runtime_writes = BoundedSqlWork(
            runtime_write_slots, queued=runtime_write_slots
        )
        self.local_development = local_development

    async def run_runtime_write(
        self, operation: Callable[[], Awaitable[_TraceWriteResult]]
    ) -> _TraceWriteResult:
        try:
            return await self._runtime_writes.run(
                operation, timeout=_RUNTIME_WRITE_SECONDS
            )
        except TimeoutError as exc:
            raise TraceWriteUnavailable from exc
        except DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) in ("55P03", "57014", "25P03"):
                raise TraceWriteUnavailable from exc
            raise

    @asynccontextmanager
    async def _runtime_write_session(self) -> AsyncIterator[AsyncSession]:
        async with use_session(self._sessions) as session:
            if session.get_bind().dialect.name == "postgresql":
                await session.execute(
                    text(
                        "SELECT set_config('lock_timeout', '120ms', true), "
                        "set_config('statement_timeout', '500ms', true), "
                        "set_config('idle_in_transaction_session_timeout', '700ms', true)"
                    )
                )
            yield session

    async def settings(self) -> ConversationTraceSettings:
        """Read live settings and byte usage without a write lock."""
        async with use_session(self._sessions) as session:
            return await capacity.settings_view(
                session,
                await session.get(ConversationTraceSettingsRow, capacity.SETTINGS_ID),
                self.local_development,
            )

    async def set_settings(
        self, update: ConversationTraceSettingsUpdate
    ) -> ConversationTraceSettings:
        """Apply the operator's changed admission and retention settings."""
        async with use_session(self._sessions) as session:
            row = await capacity.lock_settings(session, self.local_development)
            if update.enabled is not None:
                row.enabled = update.enabled
            if update.sampling_percent is not None:
                row.sampling_percent = update.sampling_percent
            if update.retention_days is not None:
                row.retention_days = update.retention_days
            if update.storage_cap_bytes is not None:
                row.storage_cap_bytes = update.storage_cap_bytes
                if row.reclaim_target > update.storage_cap_bytes:
                    row.reclaim_target = 0
            return await capacity.settings_view(session, row, self.local_development)

    async def admit(
        self,
        runtime_id: str,
        request: TraceAdmissionRequest,
        *,
        segment_id: UUID | None = None,
        resuming: bool = False,
    ) -> TraceAdmission | None:
        owner = SessionMetadataRow
        turn = ConversationTraceTurnRow
        async with self._runtime_write_session() as session:
            settings = await capacity.lock_admission(
                session, request.session_id, self.local_development, resuming=resuming
            )
            if settings is None:
                return None
            eligible = settings.enabled and capacity.sampled(
                request.session_id, settings.sampling_percent
            )
            if not eligible and not resuming:
                return None
            agent_name = await session.scalar(_admission_owner(runtime_id, request))
            if agent_name is None:
                return None
            existing = await session.scalar(
                select(turn)
                .options(
                    load_only(
                        turn.capture_id,
                        turn.started_at,
                        turn.outcome,
                        turn.history_rank,
                        turn.segment_receipts,
                    )
                )
                .where(
                    turn.session_id == request.session_id,
                    turn.exchange_id == request.exchange_id,
                    turn.runtime_id == runtime_id,
                )
            )
            if existing is not None:
                if resuming and request.history_rank < existing.history_rank:
                    existing.history_rank = request.history_rank
                return self._admit_segment(existing, segment_id)
            if not eligible:
                return None
            capture_id = str(uuid4())
            started_at = utcnow()
            await session.execute(
                update(owner)
                .where(owner.session_id == request.session_id)
                .values(
                    trace_last_captured_at=started_at,
                    updated_at=owner.updated_at,
                )
            )
            row = ConversationTraceTurnRow(
                capture_id=capture_id,
                session_id=request.session_id,
                exchange_id=request.exchange_id,
                runtime_id=runtime_id,
                agent_display_name=agent_name,
                history_rank=request.history_rank,
                started_at=started_at,
                outcome=TraceOutcome.UNKNOWN,
            )
            session.add(row)
            return self._admit_segment(row, segment_id, offset_ms=0)

    async def reconcile_admission(
        self, runtime_id: str, segment_id: UUID, report: TraceAdmissionReconciliation
    ) -> bool:
        """Finish an existing receipt after a lost admission acknowledgement."""
        admission = report.admission
        owner = SessionMetadataRow
        turn = ConversationTraceTurnRow
        async with self._runtime_write_session() as session:
            if report.facts.discarded:
                await capacity.lock_settings(session, self.local_development)
            capture_id = await session.scalar(
                _admission_owner(runtime_id, admission)
                .join(turn, turn.session_id == owner.session_id)
                .with_only_columns(turn.capture_id)
                .where(
                    turn.exchange_id == admission.exchange_id,
                    turn.runtime_id == runtime_id,
                )
            )
            if capture_id is None:
                return False
            row = await session.get(turn, capture_id, with_for_update=True)
            if row is None:
                return False
            receipt = _segment_receipt(row, segment_id)
            if receipt is None:
                return False
            if report.facts.discarded:
                return await _discard_segment(session, row, receipt)
            if receipt["discarded"]:
                return False
            if receipt["facts"] or receipt["published"]:
                _record_content_policy(row, report.facts)
                return receipt["facts"]
            _record_segment_facts(row, report.facts, receipt)
            _record_content_policy(row, report.facts)
            _replace_receipt(row, receipt, published=True)
            row.http_availability = TraceAvailability.PARTIAL
            return True

    @staticmethod
    def _admit_segment(
        row: ConversationTraceTurnRow,
        segment_id: UUID | None,
        *,
        offset_ms: int | None = None,
    ) -> TraceAdmission | None:
        if receipt := _segment_receipt(row, segment_id):
            if receipt["discarded"]:
                return None
            return TraceAdmission(
                capture_id=row.capture_id,
                segment_id=segment_id,
                stream_offset_ms=receipt["offset_ms"],
                streaming_blocks=True,
            )
        if row.outcome in _TERMINAL_OUTCOMES:
            return None
        if offset_ms is None:
            offset = int((utcnow() - _utc(row.started_at)).total_seconds() * 1000)
            offset_ms = max(0, min(offset, 2**31 - 1))
        if segment_id is not None:
            receipts = row.segment_receipts or []
            row.capture_activity_at = utcnow()
            row.chat_stream_segment_id = str(segment_id)
            row.segment_receipts = [
                *receipts,
                TraceSegmentReceipt(
                    id=str(segment_id),
                    offset_ms=offset_ms,
                    facts=False,
                    published=False,
                    discarded=False,
                ),
            ]
        return TraceAdmission(
            capture_id=row.capture_id,
            segment_id=segment_id,
            stream_offset_ms=offset_ms,
            streaming_blocks=segment_id is not None,
        )

    async def record_chat_stream_stop(
        self,
        *,
        team_id: str,
        user_id: str,
        session_id: str,
        segment_id: UUID,
    ) -> bool:
        owner = SessionMetadataRow
        turn = ConversationTraceTurnRow
        async with self._runtime_write_session() as session:
            # Match the lock order used when a runtime writes the segment facts.
            writable_session = await session.scalar(
                select(owner.session_id)
                .where(
                    owner.session_id == session_id,
                    owner.team_id == team_id,
                    owner.user_id == user_id,
                    owner.deleted_at.is_(None),
                    owner.trace_erasing.is_(False),
                )
                .with_for_update()
            )
            if writable_session is None:
                return False
            segment = str(segment_id)
            candidates = (
                select(turn)
                .options(
                    load_only(
                        turn.segment_receipts,
                        turn.outcome,
                        turn.chat_stream_end,
                        turn.chat_stream_result_segment_id,
                    )
                )
                .where(turn.session_id == session_id)
                .limit(2)
                .with_for_update()
            )
            indexed = or_(
                turn.chat_stream_segment_id == segment,
                turn.chat_stream_result_segment_id == segment,
            )
            rows = (await session.scalars(candidates.where(indexed))).all()
            if not rows:
                # A newer attempt can open before the older one's facts arrive.
                # Only pending captures in this session need receipt inspection.
                rows = (
                    await session.scalars(
                        candidates.where(
                            turn.capture_activity_at.is_not(None),
                            _has_pending_segment(
                                turn,
                                segment,
                                postgres=session.get_bind().dialect.name
                                == "postgresql",
                            ),
                        )
                    )
                ).all()
            if len(rows) != 1:
                return False
            row = rows[0]
            receipt = _segment_receipt(row, segment_id)
            if receipt is None or receipt["discarded"]:
                return False
            if receipt.get("stop_requested") or row.outcome in _TERMINAL_OUTCOMES:
                return True
            receipts = row.segment_receipts or []
            if (
                row.chat_stream_end == TraceChatStreamEnd.DISCONNECTED
                and row.chat_stream_result_segment_id == segment
            ):
                row.chat_stream_end = TraceChatStreamEnd.STOP_REQUESTED
            row.segment_receipts = [
                {**entry, "stop_requested": True} if entry is receipt else entry
                for entry in receipts
            ]
            return True

    async def delete_conversations(self, session_ids: list[str]) -> int:
        """Remove only the requested diagnostic records."""
        owner = SessionMetadataRow
        turn = ConversationTraceTurnRow
        grant = ConversationTraceConsentRow
        async with use_session(self._sessions) as session:
            await capacity.lock_settings(session, self.local_development)
            targets = tuple(
                await session.scalars(
                    select(owner.session_id)
                    .where(
                        owner.session_id.in_(session_ids),
                        ~owner.trace_erasing,
                        or_(
                            select(turn.capture_id)
                            .where(turn.session_id == owner.session_id)
                            .exists(),
                            select(grant.grant_id)
                            .where(
                                grant.session_id == owner.session_id,
                                grant.revoked_at.is_(None),
                            )
                            .exists(),
                        ),
                    )
                    .order_by(owner.session_id)
                    .with_for_update()
                )
            )
            if not targets:
                return 0
            return await capacity.retire_conversations(session, targets, utcnow())

    async def flush_captures(self) -> int:
        """Remove the current capture set atomically with respect to admission."""
        async with use_session(self._sessions) as session:
            await capacity.prepare_flush_fence(session, self.local_development)
        async with use_session(self._sessions) as session:
            settings = await capacity.lock_settings(
                session, self.local_development, flush=True
            )
            removed = await capacity.retire_conversations(
                session, select(ConversationTraceTurnRow.session_id), utcnow()
            )
            settings.reclaim_target = 0
            return removed

    async def reserve_storage(
        self,
        runtime_id: str,
        capture_id: str,
        request: TraceStorageReservation,
    ) -> TraceStorageReservationState:
        """Reserve bytes for one publication only while its admitted turn is writable."""
        if request.incremental and request.objects.keys() != {
            request.publication_id.hex
        }:
            return TraceStorageReservationState.FENCED
        async with self._runtime_write_session() as session:
            settings = await capacity.lock_settings(session, self.local_development)
            row = await _writable_storage_turn(session, runtime_id, capture_id)
            if row is None:
                return TraceStorageReservationState.FENCED
            if request.segment_id is None:
                if request.incremental or row.outcome in _TERMINAL_OUTCOMES:
                    return TraceStorageReservationState.FENCED
            else:
                receipt = _segment_receipt(row, request.segment_id)
                expected_incremental = request.publication_id != request.segment_id
                if (
                    request.incremental != expected_incremental
                    or receipt is None
                    or receipt["published"]
                    or receipt["discarded"]
                ):
                    return TraceStorageReservationState.FENCED
            return await capacity.reserve(session, settings, runtime_id, row, request)

    async def settle_incremental_storage(
        self, runtime_id: str, capture_id: str, publication: TraceStoragePublication
    ) -> bool:
        """Commit an admitted block under its original segment and erase fence."""
        async with self._runtime_write_session() as session:
            settings = await capacity.lock_settings(session, self.local_development)
            storage = await capacity.publication_row(
                session, runtime_id, capture_id, publication, incremental=True
            )
            if storage is None:
                return False
            row = await _writable_storage_turn(session, runtime_id, capture_id)
            receipt = (
                _segment_receipt(row, storage.incremental_segment_id) if row else None
            )
            if (
                receipt is None
                or receipt["discarded"]
                or (receipt["published"] and storage.due_at is not None)
            ):
                capacity.abandon(storage)
                return False
            capacity.settle(session, settings, storage, publication)
            return True

    async def next_storage_cleanup(
        self, runtime_id: str
    ) -> tuple[TraceStorageCleanup | None, tuple[int, int, int]]:
        """Run a bounded lifecycle tick and hand off work to the bucket owner."""
        async with self._runtime_write_session() as session:
            settings = await capacity.lock_settings(session, self.local_development)
            expired = await capacity.maintain(session, settings)
            return await capacity.claim_cleanup(session, runtime_id), expired

    async def finish_storage_cleanup(
        self,
        runtime_id: str,
        work_id: str,
        result: TraceStorageCleanupResult,
    ) -> None:
        """Acknowledge cleanup only through the runtime's current SQL lease."""
        async with self._runtime_write_session() as session:
            settings = await capacity.lock_settings(session, self.local_development)
            await capacity.complete_cleanup(
                session, settings, runtime_id, work_id, result
            )

    async def finalize(
        self, runtime_id: str, capture_id: str, result: TraceFinalization
    ) -> bool:
        """Publish evidence and settle its global byte reservation in one transaction."""
        async with self._runtime_write_session() as session:
            settings = None
            storage = None
            publication = result.storage
            refs = _stored_refs(result)
            if result.recording_complete is not None and (
                result.segment_id is None or result.evidence_pending or result.discarded
            ):
                return False
            if result.segment_id is not None and (
                (
                    publication is not None
                    and publication.publication_id != result.segment_id
                )
                or (result.evidence_pending and (publication is not None or refs))
            ):
                return False
            if publication is None and refs:
                return False
            unindexed_blocks = result.recording_complete is False and not refs
            if publication is not None or unindexed_blocks or result.discarded:
                settings = await capacity.lock_settings(session, self.local_development)
            if publication is not None:
                storage = await capacity.publication_row(
                    session, runtime_id, capture_id, publication
                )
                if storage is None:
                    return False
                if refs != publication.stored.keys():
                    capacity.abandon(storage)
                    return False
            permitted = await _lock_writable_owner(session, runtime_id, capture_id)
            if permitted is None:
                if storage is not None:
                    capacity.abandon(storage)
                return False
            turn_query = (
                select(ConversationTraceTurnRow)
                .where(
                    ConversationTraceTurnRow.capture_id == capture_id,
                    ConversationTraceTurnRow.runtime_id == runtime_id,
                )
                .with_for_update()
            )
            if result.otel_spans:
                turn_query = turn_query.options(
                    undefer(ConversationTraceTurnRow.otel_spans)
                )
            row = await session.scalar(turn_query)
            if row is None:
                if storage is not None:
                    capacity.abandon(storage)
                return False
            receipt = _segment_receipt(row, result.segment_id)
            if result.segment_id is not None and receipt is None:
                if storage is not None:
                    capacity.abandon(storage)
                return False
            if storage is not None and storage.due_at is None:
                # A paused segment can also be retried after its result committed.
                if not result.discarded and (
                    receipt is None or not receipt["discarded"]
                ):
                    _record_content_policy(row, result)
                return True
            if receipt is None and row.outcome in _TERMINAL_OUTCOMES:
                # A network retry for the same accepted refs must stay idempotent.
                accepted = {a["ref"] for a in (row.http_attempts or [])}
                accepted_sse = _sse_refs(row.sse_segments or [])
                accepted_models = {item["ref"] for item in row.model_calls or []}
                accepted_tools = {item["ref"] for item in row.tool_calls or []}
                already_published = (
                    all(item.ref in accepted for item in result.http_attempts)
                    and (result.sse is None or result.sse.ref in accepted_sse)
                    and all(item.ref in accepted_models for item in result.model_calls)
                    and all(item.ref in accepted_tools for item in result.tool_calls)
                )
                if storage is not None:
                    capacity.abandon(storage)
                    return False
                if already_published and not result.discarded:
                    _record_content_policy(row, result)
                return already_published
            if result.discarded:
                if storage is not None:
                    capacity.abandon(storage)
                return await _discard_segment(session, row, receipt)
            if receipt is not None and receipt["discarded"]:
                if storage is not None:
                    capacity.abandon(storage)
                return False
            if receipt is None or not receipt["facts"]:
                _record_segment_facts(row, result, receipt)
            _record_content_policy(row, result)
            row.turn_number = row.turn_number or result.turn_number
            if receipt is not None:
                if receipt["published"] or (
                    result.evidence_pending and receipt["facts"]
                ):
                    if storage is not None:
                        capacity.abandon(storage)
                    return storage is None
                _replace_receipt(
                    row,
                    receipt,
                    facts=True,
                    published=not result.evidence_pending,
                    recording_complete=result.recording_complete,
                )
            if result.evidence_pending:
                return True
            if receipt is not None and unindexed_blocks:
                await capacity.discard_incremental_storage(
                    session, row.capture_id, receipt["id"]
                )

            previous = row.http_attempts or []
            already = {item["ref"] for item in previous}
            incoming = [
                item for item in result.http_attempts if item.ref not in already
            ]
            combined = [*previous, *(item.model_dump(mode="json") for item in incoming)]
            sse_segments = row.sse_segments or []
            if result.sse is not None and result.sse.ref not in _sse_refs(sse_segments):
                sse_segments = [*sse_segments, result.sse.model_dump(mode="json")]
            model_calls = row.model_calls or []
            model_refs = {item["ref"] for item in model_calls}
            new_models = [
                item for item in result.model_calls if item.ref not in model_refs
            ]
            model_calls = [
                *model_calls,
                *(item.model_dump(mode="json") for item in new_models),
            ]
            tool_calls = row.tool_calls or []
            tool_refs = {item["ref"] for item in tool_calls}
            new_tools = [
                item for item in result.tool_calls if item.ref not in tool_refs
            ]
            tool_calls = [
                *tool_calls,
                *(item.model_dump(mode="json") for item in new_tools),
            ]
            incremental = receipt is not None and result.recording_complete is not None
            if not incremental and (
                len(combined) > TRACE_MAX_HTTP_ATTEMPTS
                or len(sse_segments) > TRACE_MAX_SSE_SEGMENTS
                or len(model_calls) > TRACE_MAX_MODEL_CALLS
                or len(tool_calls) > TRACE_MAX_TOOL_CALLS
            ):
                row.http_availability = TraceAvailability.PARTIAL
                if storage is not None:
                    capacity.abandon(storage)
                return False
            row.http_attempts = _by_observed_rank(combined) or None
            row.sse_segments = (
                sorted(_by_observed_rank(sse_segments), key=_sse_start) or None
            )
            row.model_calls = _by_observed_rank(model_calls) or None
            row.tool_calls = _by_observed_rank(tool_calls) or None
            if result.otel_spans:
                spans = {
                    (item["traceId"], item["spanId"]): item
                    for item in row.otel_spans or []
                }
                for span in result.otel_spans:
                    key = (span.trace_id, span.span_id)
                    if key in spans:
                        continue
                    if not incremental and len(spans) >= MAX_TRACE_SPANS:
                        row.http_availability = TraceAvailability.PARTIAL
                        break
                    spans[key] = span.model_dump(mode="json")
                row.otel_spans = list(spans.values())
            if (
                result.http_incomplete
                or row.http_availability == TraceAvailability.PARTIAL
                or any(
                    item.completeness != TraceHttpCompleteness.COMPLETE
                    for item in [*incoming, *new_models, *new_tools]
                )
                or (
                    result.sse is not None
                    and any(
                        lane.availability == TraceSseAvailability.PARTIAL
                        for lane in result.sse.lanes
                    )
                )
            ):
                row.http_availability = TraceAvailability.PARTIAL
            elif combined or sse_segments or model_calls or tool_calls:
                row.http_availability = TraceAvailability.CAPTURED
            elif row.http_availability is None:
                row.http_availability = TraceAvailability.METADATA_ONLY
            if storage is not None and settings is not None and publication is not None:
                capacity.settle(session, settings, storage, publication)
            if result.degradation is not None:
                capacity.degrade(row, result.degradation)
            return True

    async def http_attempts(
        self, session_id: str, exchange_id: str
    ) -> list[TraceHttpAttempt]:
        turn = ConversationTraceTurnRow
        async with use_session(self._sessions) as session:
            attempts = await session.scalar(
                select(turn.http_attempts).where(
                    turn.session_id == session_id, turn.exchange_id == exchange_id
                )
            )
        return [TraceHttpAttempt.model_validate(item) for item in attempts or []]

    async def otel_spans(
        self, session_id: str, exchange_id: str
    ) -> list[OtlpTraceSpan]:
        turn = ConversationTraceTurnRow
        async with use_session(self._sessions) as session:
            spans = await session.scalar(
                select(turn.otel_spans).where(
                    turn.session_id == session_id, turn.exchange_id == exchange_id
                )
            )
        return [OtlpTraceSpan.model_validate(item) for item in spans or []]

    async def sse_segments(
        self, session_id: str, exchange_id: str
    ) -> list[TraceSseSegment]:
        turn = ConversationTraceTurnRow
        async with use_session(self._sessions) as session:
            segments = await session.scalar(
                select(turn.sse_segments).where(
                    turn.session_id == session_id, turn.exchange_id == exchange_id
                )
            )
        return [TraceSseSegment.model_validate(item) for item in segments or []]

    async def model_calls(
        self, session_id: str, exchange_id: str
    ) -> list[TraceModelIndex]:
        turn = ConversationTraceTurnRow
        async with use_session(self._sessions) as session:
            items = await session.scalar(
                select(turn.model_calls).where(
                    turn.session_id == session_id,
                    turn.exchange_id == exchange_id,
                )
            )
        return [TraceModelIndex.model_validate(item) for item in items or []]

    async def tool_calls(
        self, session_id: str, exchange_id: str
    ) -> list[TraceToolCall]:
        turn = ConversationTraceTurnRow
        async with use_session(self._sessions) as session:
            items = await session.scalar(
                select(turn.tool_calls).where(
                    turn.session_id == session_id, turn.exchange_id == exchange_id
                )
            )
        return [TraceToolCall.model_validate(item) for item in items or []]

    async def export_state(
        self, session_ids: list[str], *, limit: int
    ) -> list[TraceExportState]:
        """Read visibility, grant and capture identities together for download fencing."""
        owner, grant, turn = (
            SessionMetadataRow,
            ConversationTraceConsentRow,
            ConversationTraceTurnRow,
        )
        query = (
            select(
                owner.session_id,
                grant.grant_id,
                owner.title_revision,
                owner.trace_retained_after_delete,
                turn.capture_id,
            )
            .select_from(owner)
            .outerjoin(
                grant,
                and_(grant.session_id == owner.session_id, grant.revoked_at.is_(None)),
            )
            .outerjoin(turn, turn.session_id == owner.session_id)
            .where(
                owner.session_id.in_(session_ids),
                owner.user_id.is_not(None),
                owner.trace_erasing.is_(False),
                or_(owner.deleted_at.is_(None), owner.trace_retained_after_delete),
                or_(turn.capture_id.is_not(None), grant.grant_id.is_not(None)),
            )
            .order_by(owner.session_id, turn.capture_id)
            .limit(limit)
        )
        async with use_session(self._sessions) as session:
            rows = (await session.execute(query)).all()
            return [TraceExportState(*row) for row in rows]

    async def export_evidence_indexes(
        self, session_id: str, exchange_ids: list[str]
    ) -> dict[str, TraceEvidenceIndex]:
        """Read the safe evidence indexes for a bounded export batch."""
        turn = ConversationTraceTurnRow
        query = select(
            turn.exchange_id,
            turn.http_attempts,
            turn.sse_segments,
            turn.model_calls,
            turn.tool_calls,
        ).where(turn.session_id == session_id, turn.exchange_id.in_(exchange_ids))
        async with use_session(self._sessions) as session:
            rows = (await session.execute(query)).all()
        return {
            exchange_id: TraceEvidenceIndex(
                [TraceHttpAttempt.model_validate(item) for item in http or []],
                [TraceSseSegment.model_validate(item) for item in sse or []],
                [TraceModelIndex.model_validate(item) for item in model or []],
                [TraceToolCall.model_validate(item) for item in tool or []],
            )
            for exchange_id, http, sse, model, tool in rows
        }

    async def model_origins(
        self,
        session_id: str,
        exchange_id: str,
        call: TraceModelIndex,
        *,
        cutoff_rank: int | None,
    ) -> list[TraceModelOrigin]:
        keys = dict.fromkeys(call.related_tools)
        if not keys:
            return []
        turn = ConversationTraceTurnRow
        invalid = ConversationTraceInvalidToolRow
        rank_limit = min(
            (
                rank
                for rank in (cutoff_rank, call.observed_through_rank)
                if rank is not None
            ),
            default=None,
        )
        async with use_session(self._sessions) as session:
            if session.get_bind().dialect.name == "postgresql":
                entries = (
                    func.json_array_elements(
                        case(
                            (
                                func.json_typeof(turn.model_calls) == "array",
                                turn.model_calls,
                            )
                        )
                    )
                    .table_valued("value", with_ordinality="ordinal")
                    .render_derived()
                )
                position = entries.c.ordinal - 1
                ref = entries.c.value.op("->>")("ref")
            else:
                entries = func.json_each(turn.model_calls).table_valued("key", "value")
                position = entries.c.key
                ref = func.json_extract(entries.c.value, "$.ref")
            # Read only the current turn's bounded model array to locate the call.
            call_order = (
                select(position)
                .where(ref == call.ref)
                .order_by(position)
                .limit(1)
                .correlate(turn)
                .scalar_subquery()
            )
            anchor = (
                select(turn.history_rank, call_order.label("call_order"))
                .where(turn.session_id == session_id, turn.exchange_id == exchange_id)
                .cte("trace_anchor")
                .prefix_with("MATERIALIZED")
            )
            fingerprints = (
                values(column("fingerprint", String(64)))
                .data([(key,) for key in keys])
                .cte("trace_fingerprints")
            )
            order = (invalid.history_rank, invalid.exchange_id, invalid.call_order)
            first = (
                select(invalid.id)
                .where(
                    invalid.session_id == session_id,
                    invalid.fingerprint == fingerprints.c.fingerprint,
                    tuple_(*order)
                    <= tuple_(anchor.c.history_rank, exchange_id, anchor.c.call_order),
                )
                .order_by(*order)
                .limit(1)
                .correlate(anchor, fingerprints)
            )
            if rank_limit is not None:
                rank_allowed = invalid.observed_through_rank <= rank_limit
                if cutoff_rank is None:
                    rank_allowed = or_(
                        rank_allowed, invalid.observed_through_rank.is_(None)
                    )
                first = first.where(
                    invalid.history_rank <= rank_limit,
                    rank_allowed,
                )
            winners = (
                select(first.scalar_subquery())
                .select_from(fingerprints.join(anchor, true()))
                .where(anchor.c.call_order.is_not(None))
            )
            query = (
                select(*order, turn.turn_number, invalid.call_id)
                .join(turn, turn.capture_id == invalid.capture_id)
                .where(invalid.id.in_(winners))
                .distinct()
                .order_by(*order)
            )
            rows = (await session.execute(query)).all()
        return [
            TraceModelOrigin(
                exchange_id=exchange,
                history_rank=rank,
                turn_number=number,
                call_id=call_id,
            )
            for rank, exchange, _, number, call_id in rows
        ]

    async def reference(self, session_id: str) -> TraceConversationReference | None:
        active = ConversationTraceConsentRow
        captured = ConversationTraceTurnRow
        metadata = SessionMetadataRow
        instance = AgentInstanceRow
        latest = (
            select(captured.runtime_id, captured.agent_display_name)
            .where(captured.session_id == session_id)
            .order_by(captured.history_rank.desc(), captured.capture_id.desc())
            .limit(1)
            .subquery()
        )
        last_grant = aliased(active)
        latest_grant_id = (
            select(last_grant.grant_id)
            .where(last_grant.session_id == session_id)
            .order_by(last_grant.granted_at.desc(), last_grant.grant_id.desc())
            .limit(1)
            .scalar_subquery()
        )
        query = (
            select(
                metadata,
                active,
                func.coalesce(
                    metadata.source_runtime_id,
                    instance.source_runtime_id,
                    latest.c.runtime_id,
                ),
                func.coalesce(
                    instance.display_name,
                    metadata.agent_display_name,
                    latest.c.agent_display_name,
                ),
                latest.c.runtime_id.is_not(None),
                instance.source_agent_id,
            )
            .select_from(metadata)
            .outerjoin(
                instance,
                and_(
                    instance.agent_instance_id == metadata.agent_instance_id,
                    instance.team_id == metadata.team_id,
                ),
            )
            .outerjoin(active, active.grant_id == latest_grant_id)
            .outerjoin(latest, literal(True))
            .where(
                metadata.session_id == session_id,
                or_(
                    metadata.deleted_at.is_(None),
                    metadata.trace_retained_after_delete.is_(True),
                ),
                metadata.trace_erasing.is_(False),
            )
        )
        async with use_session(self._sessions) as session:
            row = (await session.execute(query)).one_or_none()
        if row is None:
            return None
        owner, grant, runtime_id, display_name, has_capture, agent_kind = row
        if owner.user_id is None:
            return None
        return TraceConversationReference(
            session_id=session_id,
            team_id=owner.team_id,
            owner_id=owner.user_id,
            runtime_id=runtime_id,
            agent_display_name=display_name or "",
            agent_instance_id=owner.agent_instance_id,
            agent_kind=agent_kind,
            has_capture=bool(has_capture),
            consent=_consent(grant)
            if grant is not None and grant.revoked_at is None
            else None,
            consent_version=_consent_version(grant),
            retained_after_delete=owner.trace_retained_after_delete,
            title=owner.title,
            title_revision=owner.title_revision,
            title_authorized=bool(
                grant is not None
                and grant.revoked_at is None
                and owner.title_revision is not None
                and grant.title_revision == owner.title_revision
            ),
        )

    async def conversation_profile(
        self, reference: TraceConversationReference
    ) -> TraceConversationProfile:
        owner = SessionMetadataRow
        instance = AgentInstanceRow
        turn = ConversationTraceTurnRow
        has_failed_turn = (
            select(turn.capture_id)
            .where(
                turn.session_id == reference.session_id,
                turn.outcome == TraceOutcome.FAILED.value,
            )
            .exists()
        )
        async with use_session(self._sessions) as session:
            query = (
                select(
                    TeamMetadataRow.name,
                    TeamMetadataRow.banner_object_storage_key,
                    trace_user_display_name(),
                    UserRow.first_name,
                    UserRow.email,
                    UserRow.avatar_object_storage_key,
                    instance.agent_instance_id,
                    instance.display_name,
                    instance.description,
                    instance.tuning_json,
                    has_failed_turn,
                )
                .select_from(owner)
                .outerjoin(TeamMetadataRow, TeamMetadataRow.id == owner.team_id)
                .outerjoin(
                    instance,
                    and_(
                        instance.agent_instance_id == owner.agent_instance_id,
                        instance.team_id == owner.team_id,
                    ),
                )
                .outerjoin(
                    UserRow,
                    trace_user_match(session.get_bind().dialect.name == "postgresql"),
                )
                .where(
                    owner.session_id == reference.session_id,
                    owner.user_id == reference.owner_id,
                    owner.team_id == reference.team_id,
                )
            )
            row = (await session.execute(query)).one_or_none()
        if row is None:
            return TraceConversationProfile()
        (
            team_name,
            team_image,
            user_name,
            user_first_name,
            user_email,
            user_image,
            agent_id,
            name,
            description,
            tuning,
            failed,
        ) = row
        return TraceConversationProfile(
            team_name=team_name,
            team_avatar_key=team_image,
            user_display_name=user_name,
            user_first_name=user_first_name,
            user_email=user_email,
            user_avatar_key=user_image,
            agent_role=read_agent_tuning(agent_id, name, description, tuning).role
            if agent_id is not None
            else None,
            agent_description=description,
            has_failed_turn=failed,
        )

    async def capture_start_rank(self, session_id: str, exchange_id: str) -> int | None:
        turn = ConversationTraceTurnRow
        async with use_session(self._sessions) as session:
            return await session.scalar(
                select(turn.history_rank).where(
                    turn.session_id == session_id, turn.exchange_id == exchange_id
                )
            )

    async def has_capture_through(
        self, session_id: str, cutoff: TraceHistoryBoundary
    ) -> bool:
        """Warn about retained raw evidence and any capture still being published."""
        turn = ConversationTraceTurnRow
        async with use_session(self._sessions) as session:
            return bool(
                await session.scalar(
                    select(turn.capture_id)
                    .where(
                        turn.session_id == session_id,
                        or_(
                            turn.completed_at.is_(None),
                            and_(
                                turn.segment_receipts.is_not(None),
                                turn.http_availability.is_(None),
                            ),
                            capacity.has_readable_artifacts(),
                        ),
                        or_(
                            turn.exchange_id == cutoff.exchange_id,
                            turn.history_rank < cutoff.first_rank,
                            and_(
                                turn.history_rank == cutoff.first_rank,
                                turn.exchange_id < cutoff.exchange_id,
                            ),
                        ),
                    )
                    .limit(1)
                )
            )

    async def set_consent(
        self,
        reference: TraceConversationReference,
        cutoff: TraceHistoryBoundary | None,
        *,
        expected_version: str | None = None,
        incident: TraceHistoryIncident | None = None,
        actor_id: str | None = None,
        source_note: str | None = None,
        title_covered: bool = False,
    ) -> tuple[TraceConsentGrant | None, str | None]:
        reporting = incident is not None
        metadata = SessionMetadataRow
        active = ConversationTraceConsentRow
        report = ConversationTraceIncidentRow
        async with use_session(self._sessions) as session:
            owner = await session.scalar(
                select(metadata)
                .where(
                    metadata.session_id == reference.session_id,
                    metadata.user_id == reference.owner_id,
                    metadata.team_id == reference.team_id,
                    metadata.deleted_at.is_(None),
                    metadata.trace_erasing.is_(False),
                )
                .with_for_update()
            )
            if owner is None:
                raise TraceSessionNotFound()
            session_id = owner.session_id
            latest = await session.scalar(
                select(active)
                .where(active.session_id == session_id)
                .order_by(active.granted_at.desc(), active.grant_id.desc())
                .limit(1)
            )
            previous = (
                latest if latest is not None and latest.revoked_at is None else None
            )
            if cutoff is None:
                if previous is None:
                    return None, None
                await capacity.revoke_conversation_grants(
                    session, (session_id,), utcnow()
                )
                return _consent(previous), "revoked"
            current = _consent(previous) if previous is not None else None
            already_reported = (
                incident is not None
                and previous is not None
                and await session.get(report, (session_id, incident.support_error_ref))
                is not None
            )
            if (
                current is not None
                and current.cutoff == cutoff
                and source_note is None
                and (incident is None or already_reported)
            ):
                return current, None
            if expected_version != _consent_version(latest):
                raise TraceConsentChanged()
            if already_reported and current is not None:
                return current, None
            if source_note is not None and previous is None:
                captured = ConversationTraceTurnRow
                if not await session.scalar(
                    select(captured.capture_id)
                    .where(captured.session_id == session_id)
                    .limit(1)
                ):
                    raise TraceSessionNotFound()
            if previous is not None and current is not None:
                at_same_exchange = cutoff.exchange_id == previous.exchange_id
                advancing = cutoff.first_rank > previous.first_rank or (
                    at_same_exchange
                    and cutoff.first_rank == previous.first_rank
                    and cutoff.last_rank > previous.last_rank
                )
                if cutoff != current.cutoff and not advancing:
                    if not reporting:
                        raise TraceConsentDoesNotExtend()
                    # Reporting an earlier failure does not narrow an active grant.
                    cutoff = current.cutoff
                previous.revoked_at = utcnow()
                await session.flush()
            if incident is not None:
                session.add(
                    report(
                        session_id=session_id,
                        support_error_ref=incident.support_error_ref,
                        failure_category=incident.failure_category,
                        content_policy_blocked=incident.content_policy_blocked,
                        **incident.cutoff.model_dump(),
                    )
                )
                await session.flush()
            latest_report = await session.scalar(
                select(report)
                .where(report.session_id == session_id)
                .order_by(
                    report.started_at.desc(),
                    report.last_rank.desc(),
                    report.support_error_ref.desc(),
                )
                .limit(1)
            )
            granted_at = utcnow()
            if latest is not None:
                # Keep grant order stable when the next request lands on a different pod.
                granted_at = max(
                    granted_at, _utc(latest.granted_at) + timedelta(microseconds=1)
                )
            row = active(
                grant_id=str(uuid4()),
                session_id=session_id,
                actor_id=actor_id or reference.owner_id,
                source="manual" if source_note is not None else "owner",
                source_note=source_note,
                title_revision=owner.title_revision
                if (
                    (title_covered and owner.title_revision == reference.title_revision)
                    or (
                        previous is not None
                        and previous.title_revision == owner.title_revision
                    )
                )
                else None,
                incident=self._legacy_incident(latest_report),
                diagnostic_at=latest_report.started_at
                if latest_report is not None
                else cutoff.started_at,
                granted_at=granted_at,
                **cutoff.model_dump(),
            )
            session.add(row)
            return _consent(row), (
                "recorded"
                if source_note is not None
                else "reported"
                if reporting
                else "extended"
                if previous is not None
                else "granted"
            )

    @staticmethod
    def _legacy_incident(
        report: ConversationTraceIncidentRow | None,
    ) -> dict[str, object] | None:
        if report is None:
            return None
        return TraceHistoryIncident(
            cutoff=TraceHistoryBoundary(
                exchange_id=report.exchange_id,
                first_rank=report.first_rank,
                last_rank=report.last_rank,
                turn_number=report.turn_number,
                started_at=_utc(report.started_at),
            ),
            support_error_ref=report.support_error_ref,
            failure_category=TraceFailureCategory(report.failure_category)
            if report.failure_category is not None
            else None,
            content_policy_blocked=report.content_policy_blocked,
        ).model_dump(mode="json")

    async def incident_reported(
        self, session_id: str, grant_id: str | None, support_error_ref: str
    ) -> bool:
        if grant_id is None:
            return False
        grant, report = ConversationTraceConsentRow, ConversationTraceIncidentRow
        async with use_session(self._sessions) as session:
            return bool(
                await session.scalar(
                    select(report.support_error_ref)
                    .join(grant, grant.session_id == report.session_id)
                    .where(
                        report.session_id == session_id,
                        report.support_error_ref == support_error_ref,
                        grant.grant_id == grant_id,
                        grant.revoked_at.is_(None),
                    )
                )
            )

    async def list_conversations(
        self,
        filters: TraceCatalogFilters,
        *,
        cursor: str | None = None,
        expected_revision: str | None = None,
        before: tuple[datetime, str] | None = None,
        local_content_access: bool = False,
    ) -> ConversationTraceCatalog:
        limit = filters.limit
        async with use_session(self._sessions) as session:
            postgres = session.get_bind().dialect.name == "postgresql"
            if filters.selection_only:
                selection = await catalog_selection(
                    session,
                    filters,
                    postgres=postgres,
                    local_content_access=local_content_access,
                )
                return ConversationTraceCatalog(
                    conversations=[],
                    next_cursor=None,
                    total=len(selection),
                    selection=[
                        TraceCatalogSelectionEntry(
                            session_id=row.session_id, access=row.access
                        )
                        for row in selection
                    ],
                )
            rows, total, offset = await catalog_rows(
                session,
                filters,
                postgres=postgres,
                local_content_access=local_content_access,
                limit=limit,
                cursor=cursor,
                expected_revision=expected_revision,
                before=before,
            )
        last = rows[limit - 1] if len(rows) > limit else None
        return ConversationTraceCatalog(
            conversations=[
                ConversationTraceSummary(
                    session_id=row.session_id,
                    agent_display_name=row.display_name,
                    title=row.title,
                    user_id=row.user_id,
                    username=row.username,
                    user_display_name=row.user_display_name,
                    team_id=row.team_id,
                    team_name=row.team_name,
                    access=TraceContentAccess(row.access),
                    has_active_consent=row.grant_id is not None,
                    latest_started_at=_utc(row.latest_started_at),
                    last_error_at=_utc(row.last_error_at)
                    if row.last_error_at is not None
                    else None,
                    has_diagnostics=row.has_diagnostics,
                    recorded_turn_count=row.recorded_turn_count or 0,
                    outcome=TraceOutcome(row.outcome),
                    chat_stream_end=row.chat_stream_end,
                    failure_category=TraceFailureCategory(row.failure_category)
                    if row.failure_category is not None
                    else None,
                    outcomes=_catalog_outcomes(row),
                    content_policy_http_statuses=[
                        400 if value == "400" else 422 if value == "422" else None
                        for value in sorted(
                            (row.content_policy_statuses or "").split(",")
                        )
                        if value
                    ],
                    support_error_ref=row.support_error_ref,
                    availability=(
                        TraceAvailability.HISTORY_ONLY
                        if row.history_only
                        else _availability(
                            row.completed_at, row.outcome, row.http_availability
                        )
                    ),
                )
                for row in rows[:limit]
            ],
            next_cursor=f"v2|{cursor_revision(last._mapping, filters.sort)}|{last.session_id}"
            if last is not None
            else None,
            total=total,
            offset=offset if filters.include_total else None,
        )

    async def catalog_turn_failures(
        self, session_id: str
    ) -> list[TraceCatalogTurnFailure]:
        async with use_session(self._sessions) as session:
            rows = await catalog_failure_rows(session, session_id)
        ordinals = {
            row.exchange_id: row.turn_number
            for row in rows
            if row.turn_number is not None
        }
        concrete_statuses = {
            (row.exchange_id, row.outcome)
            for row in rows
            if row.http_status is not None
            and row.outcome != TraceFailureCategory.CONTENT_POLICY_BLOCKED.value
        }
        failures = {
            (row.exchange_id, row.outcome, row.http_status): TraceCatalogTurnFailure(
                exchange_id=row.exchange_id,
                turn_number=ordinals.get(row.exchange_id),
                outcome=row.outcome,
                http_status=row.http_status,
            )
            for row in rows
            if row.http_status is not None
            or (row.exchange_id, row.outcome) not in concrete_statuses
        }
        return sorted(
            failures.values(),
            key=lambda row: (
                row.turn_number is None,
                row.turn_number or 0,
                row.exchange_id,
                row.outcome,
                row.http_status or 0,
            ),
        )

    async def list_teams(self) -> list[TraceTeamOption]:
        async with use_session(self._sessions) as session:
            return await list_catalog_teams(session)

    async def conversation_page(
        self,
        reference: TraceConversationReference,
        *,
        limit: int,
        after: tuple[int, str] | None,
        retained_turns: list[TraceHistoryBoundary],
        local_content_access: bool,
    ) -> ConversationTraceDetail:
        turn = ConversationTraceTurnRow
        query = (
            select(turn)
            .options(
                defer(turn.http_attempts),
                defer(turn.sse_segments),
                defer(turn.model_calls),
                defer(turn.tool_calls),
            )
            .where(turn.session_id == reference.session_id)
            .order_by(turn.history_rank, turn.exchange_id)
            .limit(limit + 1)
        )
        if after is not None:
            rank, exchange_id = after
            query = query.where(
                turn.exchange_id != exchange_id,
                or_(
                    turn.history_rank > rank,
                    and_(turn.history_rank == rank, turn.exchange_id > exchange_id),
                ),
            )
        async with use_session(self._sessions) as session:
            http_status = content_policy_http_status(
                turn.failure_category,
                turn.http_attempts,
                turn.http_availability,
                turn.segment_receipts,
                postgres=session.get_bind().dialect.name == "postgresql",
            )
            rows = (await session.execute(query.add_columns(http_status))).all()
            incidents = await self._incident_page(session, reference, after, limit)
        captured_evidence = {
            (row.exchange_id, row.support_error_ref): (
                row.content_policy_blocked,
                row.failure_category,
                status,
            )
            for row, status in rows
        }
        cutoff = reference.consent.cutoff if reference.consent is not None else None

        def access(rank: int, exchange_id: str) -> TraceContentAccess:
            if local_content_access:
                return TraceContentAccess.LOCAL
            if cutoff is not None and cutoff.covers_exchange(rank, exchange_id):
                return TraceContentAccess.SHARED
            return TraceContentAccess.MASKED

        points = {
            item.exchange_id: (
                item.first_rank,
                ConversationTraceTurn(
                    exchange_id=item.exchange_id,
                    turn_number=item.turn_number,
                    started_at=_utc(item.started_at),
                    duration_ms=None,
                    outcome=TraceOutcome.UNKNOWN,
                    availability=TraceAvailability.HISTORY_ONLY,
                    call_ids=[],
                    trace_id=None,
                    span_id=None,
                    access=access(item.first_rank, item.exchange_id),
                    retained_cutoff=item,
                ),
            )
            for item in retained_turns
        }
        now = utcnow()
        for row, status in rows:
            retained = points.get(row.exchange_id)
            start_rank = retained[0] if retained is not None else row.history_rank
            points[row.exchange_id] = (
                start_rank,
                ConversationTraceTurn(
                    exchange_id=row.exchange_id,
                    turn_number=row.turn_number,
                    started_at=_utc(row.started_at),
                    duration_ms=row.duration_ms,
                    outcome=TraceOutcome(row.outcome),
                    chat_stream_end=TraceChatStreamEnd(row.chat_stream_end)
                    if row.chat_stream_end is not None
                    else None,
                    checkpoint_status=TraceCheckpointStatus(
                        row.checkpoint_status or TraceCheckpointStatus.UNKNOWN
                    ),
                    failure_category=TraceFailureCategory.CONTENT_POLICY_BLOCKED
                    if row.content_policy_blocked
                    else TraceFailureCategory(row.failure_category)
                    if row.failure_category is not None
                    else None,
                    content_policy_http_status=status
                    if row.content_policy_blocked
                    else None,
                    support_error_ref=row.support_error_ref,
                    availability=_availability(
                        row.completed_at, row.outcome, row.http_availability
                    ),
                    capture_status=_capture_status(row, now),
                    degradation_reason=(
                        TraceDegradation(row.degradation_reason)
                        if row.degradation_reason is not None
                        else None
                    ),
                    call_ids=row.call_ids,
                    trace_id=row.trace_id,
                    span_id=row.span_id,
                    access=access(start_rank, row.exchange_id),
                    retained_cutoff=retained[1].retained_cutoff
                    if retained is not None
                    else None,
                ),
            )
        for incident in incidents:
            key = (incident.first_rank, incident.exchange_id)
            point = points.get(incident.exchange_id)
            if point is None:
                point = (
                    incident.first_rank,
                    ConversationTraceTurn(
                        exchange_id=incident.exchange_id,
                        turn_number=incident.turn_number,
                        started_at=_utc(incident.started_at),
                        duration_ms=None,
                        outcome=TraceOutcome.FAILED,
                        availability=TraceAvailability.HISTORY_ONLY,
                        call_ids=[],
                        trace_id=None,
                        span_id=None,
                        access=access(*key),
                    ),
                )
            item = point[1]
            if incident.first_rank < point[0]:
                item.access = access(*key)
                point = (incident.first_rank, item)
            captured_blocked, captured_category, captured_status = (
                captured_evidence.get(
                    (incident.exchange_id, incident.support_error_ref),
                    (False, None, None),
                )
            )
            policy_blocked = incident.content_policy_blocked or captured_blocked
            status = None
            if policy_blocked:
                if incident.failure_category == TraceFailureCategory.HTTP_400.value:
                    status = 400
                elif incident.failure_category in (None, captured_category):
                    status = captured_status
            failure = TraceReportedFailure(
                support_error_ref=incident.support_error_ref,
                failure_category=TraceFailureCategory.CONTENT_POLICY_BLOCKED
                if policy_blocked
                else TraceFailureCategory(incident.failure_category)
                if incident.failure_category is not None
                else None,
                content_policy_http_status=status,
            )
            if not item.reported_failures:
                item.outcome = TraceOutcome.FAILED
                item.chat_stream_end = None
                item.support_error_ref = (
                    item.support_error_ref or failure.support_error_ref
                )
            if (
                item.support_error_ref == failure.support_error_ref
                and failure.failure_category is not None
            ):
                item.failure_category = failure.failure_category
                item.content_policy_http_status = failure.content_policy_http_status
            item.reported_failures.append(failure)
            points[incident.exchange_id] = point
        ordered = sorted(
            points.values(), key=lambda item: (item[0], item[1].exchange_id)
        )
        last = ordered[limit - 1] if len(ordered) > limit else None
        return ConversationTraceDetail(
            session_id=reference.session_id,
            agent_display_name=reference.agent_display_name,
            agent_instance_id=reference.agent_instance_id,
            agent_kind=reference.agent_kind,
            team_id=reference.team_id,
            user_id=reference.owner_id,
            turns=[item for _, item in ordered[:limit]],
            next_cursor=f"{last[0]}|{last[1].exchange_id}" if last else None,
            consent_cutoff=cutoff,
            consent_version=reference.consent_version,
            can_renew_title_consent=(
                not reference.retained_after_delete
                and reference.title_revision is not None
                and not reference.title_authorized
                and len(retained_turns) <= limit
                and cutoff is not None
                and bool(retained_turns)
                and retained_turns[-1] == cutoff
            ),
            local_content_access=local_content_access,
            retained_after_delete=reference.retained_after_delete,
            title=reference.title
            if local_content_access or reference.title_authorized
            else None,
        )

    @staticmethod
    async def _incident_page(
        session: AsyncSession,
        reference: TraceConversationReference,
        after: tuple[int, str] | None,
        limit: int,
    ) -> list[ConversationTraceIncidentRow]:
        if reference.consent is None:
            return []
        report, grant = ConversationTraceIncidentRow, ConversationTraceConsentRow
        exchanges = select(report.exchange_id, report.first_rank).where(
            report.session_id == reference.session_id
        )
        if after is not None:
            rank, exchange_id = after
            exchanges = exchanges.where(
                or_(
                    report.first_rank > rank,
                    and_(report.first_rank == rank, report.exchange_id > exchange_id),
                )
            )
        page = (
            exchanges.distinct()
            .order_by(report.first_rank, report.exchange_id)
            .limit(limit + 1)
            .subquery()
        )
        return list(
            await session.scalars(
                select(report)
                .join(page, page.c.exchange_id == report.exchange_id)
                .join(grant, grant.session_id == report.session_id)
                .where(
                    report.session_id == reference.session_id,
                    grant.grant_id == reference.consent.grant_id,
                    grant.revoked_at.is_(None),
                )
                .order_by(
                    report.first_rank,
                    report.exchange_id,
                    report.last_rank.desc(),
                    report.support_error_ref,
                )
            )
        )
