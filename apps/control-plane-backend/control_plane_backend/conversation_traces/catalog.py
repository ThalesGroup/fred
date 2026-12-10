# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Build the operator's catalog from safe, consent-scoped SQL projections."""

from collections.abc import Mapping
from datetime import datetime
from hashlib import sha256
from typing import Any

from fred_core.conversation_trace import (
    TraceAvailability,
    TraceHttpFailureStage,
    TraceOutcome,
)
from fred_core.history.history_schema import TraceFailureCategory
from fred_core.teams.team_metatada_models import TeamMetadataRow
from fred_core.users.user_models import UserRow
from sqlalchemy import (
    JSON,
    Integer,
    String,
    Uuid,
    and_,
    case,
    cast,
    column,
    distinct,
    func,
    literal,
    or_,
    select,
    union_all,
)
from sqlalchemy.ext.asyncio import AsyncSession

from control_plane_backend.conversation_traces.schemas import (
    TraceCatalogFilters,
    TraceCatalogSort,
    TraceChatStreamEnd,
    TraceConsentFilter,
    TraceContentAccess,
    TraceTeamOption,
)
from control_plane_backend.models.agent_instance_models import AgentInstanceRow
from control_plane_backend.models.conversation_trace_models import (
    ConversationTraceConsentRow as Grant,
)
from control_plane_backend.models.conversation_trace_models import (
    ConversationTraceIncidentRow as Incident,
)
from control_plane_backend.models.conversation_trace_models import (
    ConversationTraceTurnRow as Turn,
)
from control_plane_backend.models.session_metadata_models import (
    SessionMetadataRow as Owner,
)


def _visible_owner():
    return (
        or_(Owner.deleted_at.is_(None), Owner.trace_retained_after_delete.is_(True)),
        Owner.trace_erasing.is_(False),
    )


def _active_grant():
    return and_(Grant.session_id == Owner.session_id, Grant.revoked_at.is_(None))


class StaleTraceCursor(Exception):
    pass


class TraceCatalogSelectionTooLarge(Exception):
    pass


_SELECTION_LIMIT = 50_000


def cursor_revision(row: Mapping[str, Any], sort: TraceCatalogSort) -> str:
    # Title revisions are independent of their text, including when masked.
    sort_key = None if sort == TraceCatalogSort.TITLE else row["sort_key"]
    state = (
        row["session_id"],
        row["entry_id"],
        row["latest_started_at"],
        row["title_revision"] if sort == TraceCatalogSort.TITLE else None,
        row["grant_id"],
        row["access"],
        sort_key,
    )
    return sha256(repr(state).encode()).hexdigest()[:32]


async def list_catalog_teams(session: AsyncSession) -> list[TraceTeamOption]:
    rows = await session.execute(
        select(
            Owner.team_id,
            func.coalesce(TeamMetadataRow.name, Owner.team_id).label("team_name"),
        )
        .outerjoin(TeamMetadataRow, TeamMetadataRow.id == Owner.team_id)
        .where(
            *_visible_owner(),
            or_(
                select(Turn.capture_id)
                .where(Turn.session_id == Owner.session_id)
                .exists(),
                select(Grant.grant_id).where(_active_grant()).exists(),
            ),
        )
        .distinct()
        .order_by("team_name", Owner.team_id)
    )
    return [TraceTeamOption(team_id=team_id, name=name) for team_id, name in rows]


def _catalog_events(owners, name: str = "trace_events"):
    captured = (
        select(
            Turn.session_id,
            Turn.agent_display_name,
            Turn.started_at,
            Turn.capture_id.label("entry_id"),
            Turn.history_rank,
            Turn.outcome,
            case(
                (
                    Turn.content_policy_blocked,
                    TraceFailureCategory.CONTENT_POLICY_BLOCKED.value,
                ),
                else_=Turn.failure_category,
            ).label("failure_category"),
            Turn.chat_stream_end,
            Turn.completed_at,
            Turn.http_availability,
            literal(False).label("history_only"),
            Turn.support_error_ref,
            literal(-1).label("report_rank"),
            Turn.failure_category.label("transport_failure_category"),
            Turn.capture_id.label("policy_capture_id"),
            Turn.exchange_id,
            Turn.turn_number,
        )
        .select_from(Turn)
        .join(owners, owners.c.session_id == Turn.session_id)
        .where(
            ~select(Incident.support_error_ref)
            .join(
                Grant,
                and_(
                    Grant.session_id == Incident.session_id, Grant.revoked_at.is_(None)
                ),
            )
            .where(
                Incident.session_id == Turn.session_id,
                Incident.exchange_id == Turn.exchange_id,
                or_(
                    Turn.support_error_ref.is_(None),
                    Incident.support_error_ref == Turn.support_error_ref,
                ),
            )
            .correlate(Turn)
            .exists()
        )
    )
    reported = (
        select(
            Incident.session_id,
            func.coalesce(Turn.agent_display_name, ""),
            func.coalesce(Turn.started_at, Incident.started_at),
            Incident.support_error_ref,
            Incident.first_rank,
            literal(TraceOutcome.FAILED.value),
            case(
                (
                    or_(
                        Incident.content_policy_blocked,
                        and_(
                            Turn.content_policy_blocked,
                            Turn.support_error_ref == Incident.support_error_ref,
                        ),
                    ),
                    TraceFailureCategory.CONTENT_POLICY_BLOCKED.value,
                ),
                else_=func.coalesce(Incident.failure_category, Turn.failure_category),
            ),
            literal(None),
            case(
                (Turn.capture_id.is_(None), Grant.granted_at), else_=Turn.completed_at
            ),
            Turn.http_availability,
            Turn.capture_id.is_(None),
            Incident.support_error_ref,
            Incident.last_rank,
            func.coalesce(
                Incident.failure_category,
                case(
                    (
                        Turn.support_error_ref == Incident.support_error_ref,
                        Turn.failure_category,
                    )
                ),
            ),
            case(
                (
                    and_(
                        Turn.support_error_ref == Incident.support_error_ref,
                        or_(
                            Incident.failure_category.is_(None),
                            Incident.failure_category == Turn.failure_category,
                        ),
                    ),
                    Turn.capture_id,
                )
            ),
            Incident.exchange_id,
            Incident.turn_number,
        )
        .select_from(Incident)
        .join(owners, owners.c.session_id == Incident.session_id)
        .join(
            Grant,
            and_(Grant.session_id == Incident.session_id, Grant.revoked_at.is_(None)),
        )
        .outerjoin(
            Turn,
            and_(
                Turn.session_id == Incident.session_id,
                Turn.exchange_id == Incident.exchange_id,
            ),
        )
    )
    history_only = (
        select(
            Grant.session_id,
            literal(""),
            func.coalesce(Grant.diagnostic_at, Grant.started_at),
            Grant.grant_id,
            Grant.first_rank,
            literal(TraceOutcome.UNKNOWN.value),
            literal(None),
            literal(None),
            Grant.granted_at,
            literal(None),
            literal(True),
            literal(None),
            literal(-1),
            literal(None),
            literal(None),
            Grant.exchange_id,
            Grant.turn_number,
        )
        .select_from(Grant)
        .join(owners, owners.c.session_id == Grant.session_id)
        .where(
            Grant.revoked_at.is_(None),
            ~select(Turn.capture_id)
            .where(Turn.session_id == Grant.session_id)
            .exists(),
            ~select(Incident.support_error_ref)
            .where(Incident.session_id == Grant.session_id)
            .exists(),
        )
    )
    return union_all(captured, reported, history_only).cte(name)


def _json_elements(entries, *, postgres: bool):
    if postgres:
        items = func.json_array_elements(
            case(
                (func.json_typeof(entries) == "array", entries),
                else_=cast(literal("[]"), JSON),
            )
        )
    else:
        items = func.json_each(entries)
    return items.table_valued(column("value", JSON)).c.value


def content_policy_http_status(
    category, attempts, availability, receipts, *, postgres: bool
):
    # Facts can arrive before the terminal segment's HTTP evidence is published.
    # Until then, a visible HTTP attempt may belong to an earlier segment.
    receipt = _json_elements(receipts, postgres=postgres)
    unpublished_or_partial = (
        select(literal(1))
        .where(
            receipt["discarded"].as_boolean().is_not(True),
            or_(
                receipt["published"].as_boolean().is_not(True),
                receipt["recording_complete"].as_boolean().is_(False),
            ),
        )
        .exists()
    )
    attempt = _json_elements(attempts, postgres=postgres)
    status = attempt["status"].as_integer()
    unambiguous_422 = (
        select(func.min(status))
        .where(
            attempt["model"].as_string().is_not(None),
            attempt["tool_ref"].as_string().is_(None),
            status.between(401, 499),
            status != 429,
        )
        .having(func.min(status) == 422, func.max(status) == 422)
        .scalar_subquery()
    )
    return case(
        (category == TraceFailureCategory.HTTP_400.value, 400),
        (
            and_(
                category == TraceFailureCategory.HTTP_OTHER_4XX.value,
                availability == TraceAvailability.CAPTURED.value,
                ~unpublished_or_partial,
            ),
            unambiguous_422,
        ),
    )


def _matching_failure(events, filters: TraceCatalogFilters):
    outcomes = filters.outcomes
    categories = [
        outcome.value
        for outcome in outcomes
        if isinstance(outcome, TraceFailureCategory)
    ]
    if filters.include_content_policy_blocked:
        categories.append(TraceFailureCategory.CONTENT_POLICY_BLOCKED.value)
    kinds = [events.c.failure_category.in_(categories)]
    if TraceOutcome.FAILED in outcomes:
        kinds.append(events.c.failure_category.is_(None))
    return or_(
        and_(events.c.outcome == TraceOutcome.FAILED.value, or_(*kinds)),
        and_(
            events.c.chat_stream_end == TraceChatStreamEnd.DISCONNECTED,
            literal(
                TraceFailureCategory.STREAM_INTERRUPTED.value in categories
                or TraceChatStreamEnd.DISCONNECTED in outcomes
            ),
        ),
    )


def _is_failure(events):
    return or_(
        events.c.outcome == TraceOutcome.FAILED.value,
        events.c.chat_stream_end == TraceChatStreamEnd.DISCONNECTED,
    )


def _is_technical_failure(events):
    return and_(
        _is_failure(events),
        func.coalesce(events.c.failure_category, "")
        != TraceFailureCategory.CONTENT_POLICY_BLOCKED.value,
    )


def _display_outcome(events, fallback):
    return case(
        (
            events.c.chat_stream_end == TraceChatStreamEnd.DISCONNECTED,
            TraceFailureCategory.STREAM_INTERRUPTED.value,
        ),
        else_=func.coalesce(
            events.c.chat_stream_end, events.c.failure_category, fallback
        ),
    )


def trace_user_match(postgres: bool):
    if postgres:
        # Invalid legacy identifiers never reach PostgreSQL's UUID input function.
        candidate = case(
            (
                Owner.user_id.op("~*")(
                    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
                ),
                cast(Owner.user_id, Uuid),
            ),
        )
        return UserRow.id == candidate
    return cast(UserRow.id, String) == func.replace(Owner.user_id, "-", "")


def _trace_user_full_name():
    return func.trim(
        func.coalesce(func.trim(UserRow.first_name), "")
        + " "
        + func.coalesce(func.trim(UserRow.last_name), "")
    )


def trace_user_display_name():
    return func.coalesce(func.nullif(_trace_user_full_name(), ""), UserRow.username)


def _catalog_entries(
    filters: TraceCatalogFilters,
    *,
    postgres: bool,
    local_content_access: bool,
):
    owners_query = select(Owner.session_id).where(*_visible_owner())
    if filters.team_ids or filters.personal_spaces:
        team_scope = Owner.team_id.in_(filters.team_ids)
        if filters.personal_spaces:
            team_scope = or_(team_scope, Owner.team_id.like("personal-%"))
        owners_query = owners_query.where(team_scope)
    owners = owners_query.cte("trace_owners")
    events = _catalog_events(owners)
    sort_by_last_error = (
        filters.sort == TraceCatalogSort.LAST_ERROR and not filters.selection_only
    )
    search = filters.query.strip().lower()
    query_outcomes = [
        TraceFailureCategory.STREAM_INTERRUPTED.value
        if item == TraceChatStreamEnd.DISCONNECTED
        else item
        for item in filters.query_outcomes
    ]
    if filters.query_content_policy_blocked:
        query_outcomes.append(TraceFailureCategory.CONTENT_POLICY_BLOCKED.value)
    stop_selected = TraceChatStreamEnd.STOP_REQUESTED in filters.outcomes
    prefer_stop = stop_selected or (
        not filters.outcomes
        and not filters.failed_only
        and bool(search)
        and TraceChatStreamEnd.STOP_REQUESTED in filters.query_outcomes
    )
    ranked_query = select(
        events,
        func.row_number()
        .over(
            partition_by=events.c.session_id,
            order_by=(
                case(
                    (
                        and_(
                            literal(prefer_stop),
                            events.c.chat_stream_end
                            == TraceChatStreamEnd.STOP_REQUESTED,
                        ),
                        -1,
                    ),
                    (_is_failure(events), 0),
                    else_=1,
                ),
                events.c.history_rank.desc(),
                events.c.report_rank.desc(),
                events.c.entry_id.desc(),
            ),
        )
        .label("representative"),
        func.max(events.c.started_at)
        .over(partition_by=events.c.session_id)
        .label("latest_started_at"),
        func.count().over(partition_by=events.c.session_id).label("event_count"),
        func.max(case((_matching_failure(events, filters), 1), else_=0))
        .over(partition_by=events.c.session_id)
        .label("matches_failure"),
    )
    if sort_by_last_error:
        ranked_query = ranked_query.add_columns(
            func.max(case((_is_failure(events), events.c.started_at)))
            .over(partition_by=events.c.session_id)
            .label("last_terminal_error_at")
        )
    if filters.technical_failures_only:
        ranked_query = ranked_query.add_columns(
            func.max(case((_is_technical_failure(events), 1), else_=0))
            .over(partition_by=events.c.session_id)
            .label("has_technical_failure")
        )
    if search:
        event_outcome = _display_outcome(events, events.c.outcome)
        outcome_matches = or_(
            func.lower(event_outcome).contains(search, autoescape=True),
            event_outcome.in_(query_outcomes),
        )
        ranked_query = ranked_query.add_columns(
            func.max(
                case(
                    (
                        and_(
                            _is_failure(events),
                            outcome_matches,
                        ),
                        1,
                    ),
                    else_=0,
                )
            )
            .over(partition_by=events.c.session_id)
            .label("matches_failure_query"),
        )
    ranked = ranked_query.subquery()
    is_local = literal(local_content_access) & Owner.trace_retained_after_delete.is_(
        False
    )
    is_shared = Grant.grant_id.is_not(None)
    title = case(
        (
            or_(
                is_local, and_(is_shared, Owner.title_revision == Grant.title_revision)
            ),
            Owner.title,
        )
    )
    access = case(
        (is_local, TraceContentAccess.LOCAL.value),
        (is_shared, TraceContentAccess.SHARED.value),
        else_=TraceContentAccess.MASKED.value,
    )
    agent_name = func.coalesce(
        AgentInstanceRow.display_name,
        Owner.agent_display_name,
        ranked.c.agent_display_name,
    )
    team_name = func.coalesce(TeamMetadataRow.name, Owner.team_id)
    user_name = func.coalesce(trace_user_display_name(), Owner.user_id)
    catalog_outcome = case(
        (
            and_(
                ranked.c.event_count == 1,
                ranked.c.history_rank == 0,
                ranked.c.outcome == TraceOutcome.UNKNOWN.value,
                ranked.c.completed_at.is_(None),
                ~ranked.c.history_only,
            ),
            "in_progress",
        ),
        else_=ranked.c.outcome,
    ).label("catalog_outcome")
    outcome = _display_outcome(ranked, catalog_outcome)
    if sort_by_last_error:
        sort_key = ranked.c.last_terminal_error_at
    else:
        sort_key = {
            TraceCatalogSort.TITLE: func.lower(func.coalesce(title, "")),
            TraceCatalogSort.USER: func.lower(func.coalesce(user_name, "")),
            TraceCatalogSort.TEAM: func.lower(team_name),
            TraceCatalogSort.OUTCOME: outcome,
            TraceCatalogSort.CONSENT: case((is_shared, 1), else_=0),
        }.get(filters.sort, ranked.c.latest_started_at)
    filtered = (
        select(
            ranked,
            catalog_outcome,
            title.label("title"),
            agent_name.label("display_name"),
            Owner.user_id,
            UserRow.username,
            user_name.label("user_display_name"),
            Owner.team_id,
            team_name.label("team_name"),
            access.label("access"),
            case((title.is_not(None), Owner.title_revision)).label("title_revision"),
            Grant.grant_id,
            sort_key.label("sort_key"),
        )
        .select_from(ranked)
        .join(Owner, Owner.session_id == ranked.c.session_id)
        .outerjoin(Grant, _active_grant())
        .outerjoin(
            AgentInstanceRow,
            and_(
                AgentInstanceRow.agent_instance_id == Owner.agent_instance_id,
                AgentInstanceRow.team_id == Owner.team_id,
            ),
        )
        .outerjoin(TeamMetadataRow, TeamMetadataRow.id == Owner.team_id)
        .outerjoin(UserRow, trace_user_match(postgres))
        .where(ranked.c.representative == 1)
    )
    if filters.user_id is not None:
        filtered = filtered.where(
            or_(
                Owner.user_id == filters.user_id,
                func.lower(UserRow.username) == filters.user_id.lower(),
            )
        )
    if filters.consent == TraceConsentFilter.SHARED:
        filtered = filtered.where(is_shared)
    elif filters.consent == TraceConsentFilter.MASKED:
        filtered = filtered.where(access == TraceContentAccess.MASKED.value)
    if filters.technical_failures_only:
        filtered = filtered.where(ranked.c.has_technical_failure == 1)
    if filters.completed_only:
        filtered = filtered.where(catalog_outcome == TraceOutcome.COMPLETED)
    if filters.outcomes or filters.include_content_policy_blocked:
        states = [
            str(state)
            for state in filters.outcomes
            if not isinstance(state, TraceFailureCategory)
            and state != TraceOutcome.FAILED
        ]
        filtered = filtered.where(
            or_(
                and_(catalog_outcome.in_(states), ranked.c.chat_stream_end.is_(None)),
                ranked.c.matches_failure == 1,
                and_(
                    literal(stop_selected),
                    ranked.c.chat_stream_end == TraceChatStreamEnd.STOP_REQUESTED,
                ),
            )
        )
    elif filters.failed_only:
        filtered = filtered.where(_is_failure(ranked))
    if filters.since is not None:
        filtered = filtered.where(ranked.c.latest_started_at >= filters.since)
    if filters.until is not None:
        filtered = filtered.where(ranked.c.latest_started_at <= filters.until)
    if search:
        fields = (
            ranked.c.session_id,
            title,
            agent_name,
            Owner.agent_instance_id,
            Owner.user_id,
            UserRow.username,
            _trace_user_full_name(),
            team_name,
        )
        error_match = (
            select(Turn.capture_id)
            .where(
                Turn.session_id == Owner.session_id, Turn.support_error_ref == search
            )
            .correlate(Owner)
            .exists()
        )
        filtered = filtered.where(
            or_(
                *(
                    func.lower(field).contains(search, autoescape=True)
                    for field in fields
                ),
                func.lower(outcome).contains(search, autoescape=True),
                outcome.in_(query_outcomes),
                ranked.c.matches_failure_query == 1,
                error_match,
                select(Incident.support_error_ref)
                .where(
                    Incident.session_id == Owner.session_id,
                    Incident.support_error_ref == search,
                    is_shared,
                )
                .correlate(Owner, Grant)
                .exists(),
            )
        )
    return filtered.cte("trace_catalog")


async def catalog_selection(
    session: AsyncSession,
    filters: TraceCatalogFilters,
    *,
    postgres: bool,
    local_content_access: bool,
) -> list[Any]:
    entries = _catalog_entries(
        filters, postgres=postgres, local_content_access=local_content_access
    )
    rows = list(
        await session.execute(
            select(entries.c.session_id, entries.c.access).limit(_SELECTION_LIMIT + 1)
        )
    )
    if len(rows) > _SELECTION_LIMIT:
        raise TraceCatalogSelectionTooLarge()
    return rows


def _http_diagnostics(*, postgres: bool):
    """Share the attempt classification between the catalog and popup details."""
    attempt = _json_elements(Turn.http_attempts, postgres=postgres)
    status = attempt["status"].as_integer()
    stage = attempt["failure_stage"].as_string()
    status_failure = status.between(400, 599)
    reported_policy_blocked = (
        select(literal(True))
        .select_from(Incident)
        .join(
            Grant,
            and_(Grant.session_id == Incident.session_id, Grant.revoked_at.is_(None)),
        )
        .where(
            Incident.session_id == Turn.session_id,
            Incident.exchange_id == Turn.exchange_id,
            Incident.content_policy_blocked,
            or_(
                Turn.support_error_ref.is_(None),
                Incident.support_error_ref == Turn.support_error_ref,
            ),
        )
        .correlate(Turn)
        .exists()
    )
    # Keep a separate HTTP error when the terminal policy block has a confirmed, different code.
    different_from_policy_status = case(
        (
            and_(status.in_((400, 422)), Turn.content_policy_blocked),
            status
            != content_policy_http_status(
                Turn.failure_category,
                Turn.http_attempts,
                Turn.http_availability,
                Turn.segment_receipts,
                postgres=postgres,
            ),
        ),
        else_=False,
    )
    technical_status = and_(
        status_failure,
        or_(
            status.not_in((400, 422)),
            attempt["tool_ref"].as_string().is_not(None),
            ~(Turn.content_policy_blocked | reported_policy_blocked),
            different_from_policy_status,
        ),
    )
    is_diagnostic = or_(
        technical_status,
        and_(
            ~func.coalesce(status_failure, False),
            stage.in_(
                (
                    TraceHttpFailureStage.RESPONSE_HEADERS.value,
                    TraceHttpFailureStage.RESPONSE_BODY.value,
                )
            ),
        ),
    )
    outcome = case(
        (status >= 500, TraceFailureCategory.HTTP_5XX.value),
        (status == 429, TraceFailureCategory.HTTP_429.value),
        (status == 400, TraceFailureCategory.HTTP_400.value),
        (status_failure, TraceFailureCategory.HTTP_OTHER_4XX.value),
        (
            stage == TraceHttpFailureStage.RESPONSE_BODY.value,
            TraceFailureCategory.STREAM_INTERRUPTED.value,
        ),
        else_=TraceFailureCategory.TIMEOUT_OR_CONNECTION.value,
    )
    return attempt, is_diagnostic, outcome, case((technical_status, status))


def _has_tool_error(*, postgres: bool):
    call = _json_elements(Turn.tool_calls, postgres=postgres)
    return (
        select(literal(1))
        .where(call["outcome"].as_string() == "error")
        .correlate(Turn)
        .exists()
    )


def _has_captured_diagnostics(page, *, postgres: bool):
    """Keep the popup available for recovered errors on otherwise normal rows."""
    _, is_http_diagnostic, _, _ = _http_diagnostics(postgres=postgres)
    has_http_error = (
        select(literal(1)).where(is_http_diagnostic).correlate(Turn).exists()
    )
    return (
        select(literal(1))
        .where(
            Turn.session_id == page.c.session_id,
            or_(_has_tool_error(postgres=postgres), has_http_error),
        )
        .correlate(page)
        .exists()
    )


def _catalog_diagnostics(owners, events, *, postgres: bool):
    blocked = TraceFailureCategory.CONTENT_POLICY_BLOCKED.value
    terminal = select(
        events.c.exchange_id,
        events.c.turn_number,
        case(
            (events.c.failure_category == blocked, blocked),
            else_=_display_outcome(events, events.c.outcome),
        ).label("outcome"),
        cast(literal(None), Integer).label("http_status"),
        events.c.transport_failure_category,
        events.c.policy_capture_id,
    ).where(_is_failure(events))
    captures = Turn.__table__.join(owners, owners.c.session_id == Turn.session_id)
    attempt, is_http_diagnostic, outcome, status = _http_diagnostics(postgres=postgres)
    http = (
        select(
            Turn.exchange_id,
            Turn.turn_number,
            outcome,
            status,
            literal(None),
            literal(None),
        )
        .select_from(captures.join(attempt.table, literal(True)))
        .where(is_http_diagnostic)
    )
    tools = (
        select(
            Turn.exchange_id,
            Turn.turn_number,
            literal(TraceFailureCategory.TOOL_OR_CAPABILITY.value),
            cast(literal(None), Integer),
            literal(None),
            literal(None),
        )
        .select_from(captures)
        .where(_has_tool_error(postgres=postgres))
    )
    return union_all(terminal, http, tools).subquery()


async def catalog_failure_rows(session: AsyncSession, session_id: str) -> list[Any]:
    owners = (
        select(Owner.session_id)
        .where(Owner.session_id == session_id, *_visible_owner())
        .cte("trace_failure_owner")
    )
    postgres = session.get_bind().dialect.name == "postgresql"
    diagnostics = _catalog_diagnostics(
        owners, _catalog_events(owners), postgres=postgres
    )
    policy_event = (
        diagnostics.c.outcome == TraceFailureCategory.CONTENT_POLICY_BLOCKED.value
    )
    policy_status = content_policy_http_status(
        diagnostics.c.transport_failure_category,
        Turn.http_attempts,
        Turn.http_availability,
        Turn.segment_receipts,
        postgres=postgres,
    )
    query = (
        select(
            diagnostics.c.exchange_id,
            diagnostics.c.turn_number,
            diagnostics.c.outcome,
            case((policy_event, policy_status), else_=diagnostics.c.http_status).label(
                "http_status"
            ),
        )
        .select_from(diagnostics)
        .outerjoin(
            Turn, and_(policy_event, Turn.capture_id == diagnostics.c.policy_capture_id)
        )
        .distinct()
    )
    return list(await session.execute(query))


def _catalog_order(rows, *, asc: bool):
    key, tie = rows.c.sort_key, rows.c.session_id
    return (
        (key.asc().nulls_last(), tie.asc())
        if asc
        else (key.desc().nulls_last(), tie.desc())
    )


async def catalog_rows(
    session: AsyncSession,
    filters: TraceCatalogFilters,
    *,
    postgres: bool,
    local_content_access: bool,
    limit: int,
    cursor: str | None,
    expected_revision: str | None,
    before: tuple[datetime, str] | None,
) -> tuple[list[Any], int | None, int | None]:
    entries = _catalog_entries(
        filters, postgres=postgres, local_content_access=local_content_access
    )
    asc = filters.direction == "asc"
    sort_by_last_error = filters.sort == TraceCatalogSort.LAST_ERROR
    result = select(entries)
    anchor = None
    after_anchor = None
    if cursor is not None:
        anchor = (
            select(entries).where(entries.c.session_id == cursor).cte("trace_anchor")
        )
        key_after = (
            entries.c.sort_key > anchor.c.sort_key
            if asc
            else entries.c.sort_key < anchor.c.sort_key
        )
        id_after = (
            entries.c.session_id > cursor if asc else entries.c.session_id < cursor
        )
        same_key = entries.c.sort_key == anchor.c.sort_key
        if sort_by_last_error:
            key_after = or_(
                func.coalesce(key_after, False),
                and_(entries.c.sort_key.is_(None), anchor.c.sort_key.is_not(None)),
            )
            same_key = entries.c.sort_key.is_not_distinct_from(anchor.c.sort_key)
        after_anchor = or_(key_after, and_(same_key, id_after))
        result = result.join(anchor, literal(True)).where(after_anchor)
    elif before is not None:
        date, entry_id = before
        result = result.where(
            or_(
                entries.c.latest_started_at < date,
                and_(
                    entries.c.latest_started_at == date, entries.c.entry_id < entry_id
                ),
            )
        )
    result = result.order_by(*_catalog_order(entries, asc=asc)).limit(limit + 1)
    page = result.cte("trace_page")
    events = _catalog_events(page, "trace_page_events")
    failure = distinct(
        case((_is_failure(events), _display_outcome(events, events.c.outcome)))
    )
    aggregate = (
        func.string_agg(failure, ",") if postgres else func.group_concat(failure)
    )
    policy_turn = Turn.__table__.alias("policy_turn")
    policy_block = and_(
        _is_failure(events),
        events.c.failure_category == TraceFailureCategory.CONTENT_POLICY_BLOCKED.value,
    )
    policy_status = content_policy_http_status(
        events.c.transport_failure_category,
        policy_turn.c.http_attempts,
        policy_turn.c.http_availability,
        policy_turn.c.segment_receipts,
        postgres=postgres,
    )
    policy_outcome = distinct(
        case((policy_block, func.coalesce(cast(policy_status, String), "unknown")))
    )
    policy_aggregate = (
        func.string_agg(policy_outcome, ",")
        if postgres
        else func.group_concat(policy_outcome)
    )
    failure_fields = [
        events.c.session_id,
        aggregate.label("failure_outcomes"),
        policy_aggregate.label("content_policy_statuses"),
        func.count(distinct(events.c.exchange_id)).label("recorded_turn_count"),
    ]
    if not sort_by_last_error:
        failure_fields.append(
            func.max(case((_is_failure(events), events.c.started_at))).label(
                "last_terminal_error_at"
            )
        )
    page_failures = (
        select(*failure_fields)
        .outerjoin(
            policy_turn,
            and_(policy_block, policy_turn.c.capture_id == events.c.policy_capture_id),
        )
        .group_by(events.c.session_id)
        .subquery()
    )
    last_error_at = (
        page.c.sort_key
        if sort_by_last_error
        else page_failures.c.last_terminal_error_at
    )
    page_with_details = page.outerjoin(
        page_failures, page.c.session_id == page_failures.c.session_id
    )
    page_order = _catalog_order(page, asc=asc)
    columns = [
        page,
        page_failures.c.failure_outcomes,
        page_failures.c.content_policy_statuses,
        page_failures.c.recorded_turn_count,
        last_error_at.label("last_error_at"),
        case(
            (last_error_at.is_not(None), True),
            else_=_has_captured_diagnostics(page, postgres=postgres),
        ).label("has_diagnostics"),
    ]
    if filters.include_total:
        columns.append(
            select(func.count()).select_from(entries).scalar_subquery().label("total")
        )
    if anchor is None:
        rows = list(
            await session.execute(
                select(*columns).select_from(page_with_details).order_by(*page_order)
            )
        )
        return (
            rows,
            (rows[0].total if rows else (0 if before is None else None))
            if filters.include_total
            else None,
            0 if before is None else None,
        )
    # The anchor and page must come from the same snapshot. Retain an anchor
    # row even for a valid empty page so deletion is distinguishable.
    revision_columns = (
        "session_id",
        "entry_id",
        "latest_started_at",
        "title_revision",
        "grant_id",
        "access",
        "sort_key",
    )
    if filters.include_total and after_anchor is not None:
        columns.append(
            select(func.count())
            .select_from(entries)
            .where(~after_anchor)
            .correlate(anchor)
            .scalar_subquery()
            .label("offset")
        )
    anchored_page = select(
        *columns,
        *(anchor.c[name].label(f"anchor_{name}") for name in revision_columns),
    ).select_from(anchor.outerjoin(page_with_details, literal(True)))
    rows = list(await session.execute(anchored_page.order_by(*page_order)))
    if not rows:
        raise StaleTraceCursor()
    state = {name: rows[0]._mapping[f"anchor_{name}"] for name in revision_columns}
    if expected_revision is not None and expected_revision != cursor_revision(
        state, filters.sort
    ):
        raise StaleTraceCursor()
    return (
        rows if rows[0].session_id is not None else [],
        rows[0].total if filters.include_total else None,
        rows[0].offset if filters.include_total else None,
    )
