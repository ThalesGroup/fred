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

"""Offline checks of the PostgreSQL KPI store: generated SQL, config, factory.

The store's behaviour on a real database: tests/integration/test_postgres_kpi_store_sql.py.
"""

from __future__ import annotations

from datetime import datetime, timezone
from traceback import format_exception
from unittest.mock import Mock

import pytest
from fred_core.common.resilient_sink import ResilientSinkStore
from fred_core.common.structures import KpiObservabilityConfig, PostgresStoreConfig
from fred_core.kpi.kpi_factory import build_kpi_writer
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIQuery,
    TimeBucket,
    all_of,
    eq,
    prefix,
)
from fred_core.kpi.kpi_writer import KPIWriter
from fred_core.kpi.kpi_writer_structures import KPIEvent, Metric
from fred_core.kpi.log_kpi_store import KpiLogStore
from fred_core.kpi.postgres_kpi_query import statement
from fred_core.kpi.postgres_kpi_store import PostgresKPIStore, event_row
from fred_core.kpi.prometheus_kpi_store import PrometheusKPIStore
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import Engine
from sqlalchemy.exc import ProgrammingError


def _sql(q: KPIQuery) -> tuple[str, dict]:
    compiled = statement(q).compile(dialect=postgresql.dialect())
    return str(compiled), dict(compiled.params)


def test_values_and_json_paths_are_bound_never_inlined() -> None:
    sql, params = _sql(
        KPIQuery(
            where=all_of(
                eq("dims.user_id", "x' OR '1'='1"),
                eq("dims.agent_instance_name", "A"),
                prefix("dims.team_id", "personal-"),
            ),
            group_by=[GroupKey(bucket=TimeBucket(unit="day", tz="Europe/Paris"))],
        )
    )
    assert "OR '1'='1" not in sql and "agent_instance_name" not in sql
    assert "Europe/Paris" not in sql
    assert "x' OR '1'='1" in str(params.values())
    assert ("dims", "agent_instance_name") in params.values()


def test_promoted_fields_read_columns() -> None:
    sql, _ = _sql(
        KPIQuery(
            where=eq("metric.name", "turn"),
            group_by=[GroupKey(field="dims.team_id")],
            select=[KPIAgg(alias="users", op="distinct", field="dims.user_id")],
        )
    )
    assert "kpi_events.metric_name IN" in sql
    assert "count(DISTINCT kpi_events.user_id)" in sql
    assert "GROUP BY kpi_events.team_id ORDER BY k0" in sql
    assert "kpi_events.team_id IS NOT NULL" in sql


def test_event_row_copies_the_filtered_fields_into_columns() -> None:
    at = datetime(2026, 10, 1, 8)  # naive: read as UTC
    event = KPIEvent.model_validate(
        {
            "@timestamp": at,
            "metric": Metric(name="turn", type="counter", value=1),
            "dims": {"user_id": "alice", "team_id": "t1", "session_id": None},
        }
    )
    row = event_row(event)
    assert row["occurred_at"] == at.replace(tzinfo=timezone.utc)
    assert (row["metric_name"], row["user_id"], row["team_id"], row["session_id"]) == (
        "turn",
        "alice",
        "t1",
        None,
    )
    assert row["event"]["@timestamp"] == "2026-10-01T08:00:00+00:00"
    assert "session_id" not in row["event"]["dims"]


def test_one_event_store_at_most() -> None:
    with pytest.raises(ValidationError, match="one KPI event store"):
        KpiObservabilityConfig.model_validate(
            {"opensearch": {"enabled": True}, "postgres": {"enabled": True}}
        )
    config = KpiObservabilityConfig.model_validate(
        {"opensearch": {"enabled": False}, "postgres": {"enabled": True}}
    )
    assert config.postgres.enabled and not config.opensearch.enabled


def test_factory_builds_a_resilient_postgres_store_on_its_own_connection() -> None:
    config = KpiObservabilityConfig.model_validate(
        {
            "opensearch": {"enabled": False},
            "prometheus": {"enabled": False},
            "postgres": {
                "enabled": True,
                "host": "kpi-db",
                "database": "kpi",
                "username": "kpi_writer",
            },
        }
    )
    writer = build_kpi_writer(
        kpi_config=config, opensearch_config=None, service_name="test"
    )
    assert isinstance(writer, KPIWriter)
    sink = writer.store
    assert isinstance(sink, ResilientSinkStore)
    store = sink.wrapped
    assert isinstance(store, PostgresKPIStore)
    assert store.engine.hide_parameters
    url = store.engine.url
    assert (url.drivername, url.host, url.database, url.username) == (
        "postgresql+psycopg",
        "kpi-db",
        "kpi",
        "kpi_writer",
    )


def test_failed_write_does_not_expose_sql_parameters_or_driver_details() -> None:
    event = KPIEvent.model_validate(
        {
            "@timestamp": datetime(2026, 10, 1, tzinfo=timezone.utc),
            "metric": Metric(name="turn", type="counter", value=1),
            "dims": {"session_id": "sensitive-session"},
        }
    )
    engine = Mock(spec=Engine)
    engine.begin.side_effect = ProgrammingError(
        "INSERT INTO kpi_events (...)",
        {"session_id": "sensitive-session"},
        ValueError("driver detail: sensitive-user"),
    )
    store = PostgresKPIStore(PostgresStoreConfig(), engine=engine)
    with pytest.raises(RuntimeError, match="KPI write failed") as raised:
        store.index_event(event)

    trace = "".join(format_exception(raised.value))
    assert "sensitive-session" not in trace
    assert "sensitive-user" not in trace


def test_stores_without_events_anonymise_nothing() -> None:
    assert KpiLogStore(level="info").anonymise_for_session("s1") == 0
    assert PrometheusKPIStore().anonymise_for_session("s1") == 0
