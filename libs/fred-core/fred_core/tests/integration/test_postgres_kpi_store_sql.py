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

"""`PostgresKPIStore` against a real PostgreSQL: writes, every query shape, erasure.

The SQL relies on PostgreSQL only (`FILTER`, `percentile_cont`, `date_trunc` in a
zone, JSONB paths), so SQLite cannot stand in for it.

Run:

    export FRED_PG_DSN="postgresql+asyncpg://fred:Azerty123_@localhost:5432/fred"  # pragma: allowlist secret
    .venv/bin/pytest fred_core/tests/integration/test_postgres_kpi_store_sql.py -m integration

Each test gets its own throwaway schema (dropped on teardown).
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import Engine, create_engine, select, text

from fred_core.common.structures import PostgresStoreConfig
from fred_core.kpi.kpi_event_models import KpiEventRow
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIOrder,
    KPIQuery,
    TimeBucket,
    all_of,
    between,
    eq,
    exists,
    none_of,
    prefix,
)
from fred_core.kpi.kpi_writer_structures import (
    Cost,
    KPIEvent,
    Metric,
    Quantities,
)
from fred_core.kpi.postgres_kpi_store import PostgresKPIStore

pytestmark = [pytest.mark.integration, pytest.mark.integration_postgres]

_DEFAULT_DSN = "postgresql+asyncpg://fred:Azerty123_@localhost:5432/fred"  # pragma: allowlist secret
PARIS = ZoneInfo("Europe/Paris")
T0 = datetime(2026, 10, 1, 8, tzinfo=timezone.utc)


def _engine(schema: str) -> Engine:
    dsn = os.environ.get("FRED_PG_DSN", _DEFAULT_DSN)
    return create_engine(
        dsn.replace("+asyncpg", "+psycopg"),
        connect_args={"options": f"-csearch_path={schema}"},
    )


@pytest.fixture
def schema() -> Iterator[str]:
    name = f"fred_kpi_itest_{uuid.uuid4().hex[:8]}"
    admin = _engine("public")
    with admin.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{name}"'))
    try:
        yield name
    finally:
        with admin.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{name}" CASCADE'))
        admin.dispose()


@pytest.fixture
def store(schema: str) -> Iterator[PostgresKPIStore]:
    engine = _engine(schema)
    KpiEventRow.metadata.create_all(engine, tables=[KpiEventRow.__table__])  # type: ignore[list-item]
    try:
        yield PostgresKPIStore(PostgresStoreConfig(), engine=engine)
    finally:
        engine.dispose()


def _event(
    metric: str,
    at: datetime,
    *,
    value: float | None = None,
    input_tokens: int | None = None,
    usd: float | None = None,
    **dims: str,
) -> KPIEvent:
    return KPIEvent.model_validate(
        {
            "@timestamp": at,  # the field is only settable by its alias
            "metric": Metric(name=metric, type="counter", value=value or 1),
            "dims": dict(dims),
            "quantities": Quantities(input_tokens=input_tokens)
            if input_tokens
            else None,
            "cost": Cost(usd=usd) if usd is not None else None,
        }
    )


def _seed(store: PostgresKPIStore) -> None:
    store.bulk_index(
        [
            _event(
                "turn",
                T0,
                value=100,
                input_tokens=10,
                user_id="alice",
                team_id="t1",
                agent_instance_name="A",
                session_id="s1",
            ),
            _event(
                "turn",
                T0 + timedelta(hours=1),
                value=200,
                input_tokens=20,
                user_id="alice",
                team_id="t1",
                agent_instance_name="A2",
                session_id="s1",
            ),
            _event(
                "turn",
                T0 + timedelta(hours=2),
                value=300,
                input_tokens=30,
                user_id="bob",
                team_id="personal-bob",
                session_id="s2",
            ),
            _event(
                "turn",
                T0 + timedelta(days=1),
                value=400,
                user_id="carol",
                team_id="t2",
                status="error",
            ),
            _event("visit", T0, user_id="dave", usd=0.5),
        ]
    )


def test_writes_derive_columns_from_the_event(store: PostgresKPIStore) -> None:
    store.index_event(
        _event("turn", T0, user_id="alice", team_id="t1", session_id="s1")
    )
    with store.engine.connect() as conn:
        row = conn.execute(select(KpiEventRow)).one()
    assert (row.metric_name, row.user_id, row.team_id, row.session_id) == (
        "turn",
        "alice",
        "t1",
        "s1",
    )
    assert row.occurred_at == T0
    assert row.event["dims"]["user_id"] == "alice"
    assert row.event["@timestamp"] == T0.isoformat()


def test_ungrouped_aggregates(store: PostgresKPIStore) -> None:
    _seed(store)
    turns = eq("metric.name", "turn")
    result = store.query(
        KPIQuery(
            where=turns,
            select=[
                KPIAgg(alias="input", op="sum", field="quantities.input_tokens"),
                KPIAgg(alias="users", op="distinct", field="dims.user_id"),
                KPIAgg(alias="errors", op="count", where=eq("dims.status", "error")),
                KPIAgg(alias="p95", op="p95", field="metric.value"),
                KPIAgg(alias="first", op="min", field="@timestamp"),
                KPIAgg(alias="worst", op="max", field="metric.value"),
                KPIAgg(
                    alias="latest_agent", op="latest", field="dims.agent_instance_name"
                ),
                KPIAgg(
                    alias="cost", op="sum", field="cost.usd", where=exists("cost.usd")
                ),
            ],
        )
    )
    (row,) = result.rows
    assert row.count == 4
    assert row.values["input"] == 60.0
    assert row.values["users"] == 3.0
    assert row.values["errors"] == 1.0
    assert row.values["p95"] == pytest.approx(385.0)
    assert row.values["first"] == T0
    assert row.values["worst"] == 400.0
    assert row.values["latest_agent"] is None  # carol's turn, the latest, has none
    assert row.values["cost"] == 0.0


def test_filters_ranges_prefix_and_empty_sets(store: PostgresKPIStore) -> None:
    _seed(store)
    store.index_event(_event("turn", T0, team_id="personal_x"))  # `_` is no wildcard

    def count(where) -> int:
        return store.query(KPIQuery(where=where)).rows[0].count

    assert count(eq("dims.user_id")) == 0  # an empty set is nobody, never everyone
    assert count(between(T0, lt=T0 + timedelta(hours=1))) == 3
    assert count(between(T0, lte=T0 + timedelta(hours=1))) == 4
    assert count(prefix("dims.team_id", "personal-")) == 1
    assert count(all_of(eq("metric.name", "turn"), none_of(exists("dims.status")))) == 4
    assert count(eq("dims.user_id", "alice", "bob")) == 3


def test_limited_query_orders_by_aggregate_then_key(store: PostgresKPIStore) -> None:
    _seed(store)
    result = store.query(
        KPIQuery(
            where=eq("metric.name", "turn"),
            group_by=[GroupKey(field="dims.user_id")],
            select=[
                KPIAgg(alias="input", op="sum", field="quantities.input_tokens"),
                KPIAgg(alias="name", op="latest", field="dims.agent_instance_name"),
            ],
            order_by=[KPIOrder(by="count")],
            limit=2,
        )
    )
    assert [(r.key["dims.user_id"], r.count) for r in result.rows] == [
        ("alice", 2),
        ("bob", 1),  # ties with carol, broken by key
    ]
    assert result.rows[0].values == {"input": 30.0, "name": "A2"}


def test_unlimited_query_returns_every_group_with_missing_and_local_days(
    store: PostgresKPIStore,
) -> None:
    _seed(store)
    # 23:30 UTC on Oct 1 is already Oct 2 in Paris.
    store.index_event(
        _event("turn", datetime(2026, 10, 1, 22, 30, tzinfo=timezone.utc))
    )
    result = store.query(
        KPIQuery(
            where=eq("metric.name", "turn"),
            group_by=[
                GroupKey(bucket=TimeBucket(unit="day", tz="Europe/Paris")),
                GroupKey(field="dims.agent_instance_name", missing="__none__"),
            ],
        )
    )
    keys = [
        (r.key["@timestamp"], r.key["dims.agent_instance_name"], r.count)
        for r in result.rows
    ]
    oct1, oct2 = (datetime(2026, 10, d, tzinfo=PARIS) for d in (1, 2))
    assert keys == [
        (oct1, "A", 1),
        (oct1, "A2", 1),
        (oct1, "__none__", 1),
        (oct2, "__none__", 2),
    ]
    first = result.rows[0].key["@timestamp"]
    assert isinstance(first, datetime) and first.utcoffset() == timedelta(hours=2)


def test_group_without_missing_leaves_events_lacking_the_field_out(
    store: PostgresKPIStore,
) -> None:
    _seed(store)
    result = store.query(
        KPIQuery(group_by=[GroupKey(field="dims.agent_instance_name")])
    )
    assert sorted(str(r.key["dims.agent_instance_name"]) for r in result.rows) == [
        "A",
        "A2",
    ]


def test_hourly_grouping_keeps_both_occurrences_of_the_repeated_hour(
    store: PostgresKPIStore,
) -> None:
    first = datetime(2026, 10, 25, 0, 15, tzinfo=timezone.utc)
    second = first + timedelta(hours=1)
    store.bulk_index(
        [_event("turn", first), _event("turn", second), _event("turn", second)]
    )
    result = store.query(
        KPIQuery(group_by=[GroupKey(bucket=TimeBucket(unit="hour", tz="Europe/Paris"))])
    )
    assert [row.text("@timestamp") for row in result.rows] == [
        "2026-10-25 02:00:00+02:00",
        "2026-10-25 02:00:00+01:00",
    ]
    assert [row.count for row in result.rows] == [1, 2]


def test_distinct_local_days_are_aggregated_per_user(store: PostgresKPIStore) -> None:
    first = datetime(2026, 10, 1, 22, 30, tzinfo=timezone.utc)
    store.bulk_index(
        [
            _event("turn", first - timedelta(hours=1), user_id="alice"),
            _event("turn", first, user_id="alice"),
            _event("turn", first + timedelta(hours=1), user_id="alice"),
        ]
    )
    result = store.query(
        KPIQuery(
            group_by=[GroupKey(field="dims.user_id")],
            select=[
                KPIAgg(
                    alias="days",
                    op="distinct",
                    field="@timestamp",
                    local_day_tz="Europe/Paris",
                )
            ],
        )
    )
    assert len(result.rows) == 1
    assert result.rows[0].number("days") == 2


def test_sum_of_daily_distinct_users_excludes_missing_users(
    store: PostgresKPIStore,
) -> None:
    first = datetime(2026, 10, 1, 22, 30, tzinfo=timezone.utc)
    store.bulk_index(
        [
            _event("turn", first - timedelta(hours=1), user_id="alice"),
            _event("turn", first, user_id="alice"),
            _event("turn", first + timedelta(hours=1), user_id="alice"),
            _event("turn", first, user_id="bob"),
            _event("turn", first),
            _event("session", first, user_id="carol"),
        ]
    )
    result = store.query(
        KPIQuery(
            select=[
                KPIAgg(
                    alias="user_days",
                    op="sum_daily_distinct",
                    field="dims.user_id",
                    local_day_tz="Europe/Paris",
                    where=eq("metric.name", "turn"),
                )
            ]
        )
    )
    assert result.rows[0].number("user_days") == 3


def test_anonymise_clears_columns_and_json_once(store: PostgresKPIStore) -> None:
    _seed(store)

    assert store.anonymise_for_session("s1") == 2
    assert store.anonymise_for_session("s1") == 0

    with store.engine.connect() as conn:
        rows = conn.execute(
            select(KpiEventRow).where(KpiEventRow.team_id == "t1")
        ).all()
    assert len(rows) == 2  # anonymised, not deleted
    for row in rows:
        assert (row.user_id, row.session_id) == (None, None)
        assert "user_id" not in row.event["dims"]
        assert "session_id" not in row.event["dims"]
        assert row.event["dims"]["team_id"] == "t1"
