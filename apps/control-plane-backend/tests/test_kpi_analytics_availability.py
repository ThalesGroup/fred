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

"""The frontend can read KPI analytics only through a KPI event store
(OpenSearch or PostgreSQL), never through the log or Prometheus sinks."""

from types import SimpleNamespace

import pytest
from control_plane_backend.app.context import ApplicationContext
from fred_core.common.resilient_sink import ResilientSinkStore
from fred_core.common.structures import (
    KpiLogSinkConfig,
    KpiObservabilityConfig,
    KpiOpenSearchSinkConfig,
    KpiPostgresSinkConfig,
    KpiPrometheusSinkConfig,
    OpenSearchStoreConfig,
)
from fred_core.kpi.kpi_factory import build_kpi_writer
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIQueryResult, KPIRow
from fred_core.kpi.opensearch_kpi_store import OpenSearchKPIStore
from fred_core.kpi.postgres_kpi_store import PostgresKPIStore

OPENSEARCH = OpenSearchStoreConfig(
    host="http://localhost:9200",
    username="test",
    password="test",  # pragma: allowlist secret
)


def _context(
    kpi_config: KpiObservabilityConfig, opensearch: OpenSearchStoreConfig | None
) -> ApplicationContext:
    context = object.__new__(ApplicationContext)
    context.configuration = SimpleNamespace(  # type: ignore[assignment]
        observability=SimpleNamespace(kpi=kpi_config),
        storage=SimpleNamespace(opensearch=opensearch),
    )
    context._kpi_writer = build_kpi_writer(
        kpi_config=kpi_config,
        opensearch_config=opensearch,
        service_name="control-plane",
    )
    return context


@pytest.mark.parametrize(
    "log_enabled,prometheus_enabled,opensearch_enabled",
    [
        (False, False, False),
        (True, False, False),
        (False, True, False),
        (True, True, False),
        (False, False, True),
        (True, False, True),
        (False, True, True),
        (True, True, True),
    ],
    ids=[
        "none",
        "log",
        "prometheus",
        "log-and-prometheus",
        "opensearch",
        "log-and-opensearch",
        "prometheus-and-opensearch",
        "all",
    ],
)
def test_kpi_analytics_requires_an_event_store(
    monkeypatch: pytest.MonkeyPatch,
    log_enabled: bool,
    prometheus_enabled: bool,
    opensearch_enabled: bool,
) -> None:
    monkeypatch.setattr(OpenSearchKPIStore, "ensure_ready", lambda self: None)
    monkeypatch.setattr(
        ResilientSinkStore,
        "__init__",
        lambda self, wrapped: setattr(self, "_wrapped", wrapped),
    )
    context = _context(
        KpiObservabilityConfig(
            log=KpiLogSinkConfig(enabled=log_enabled),
            prometheus=KpiPrometheusSinkConfig(enabled=prometheus_enabled),
            opensearch=KpiOpenSearchSinkConfig(enabled=opensearch_enabled),
        ),
        OPENSEARCH,
    )

    assert (context.get_kpi_store() is not None) is opensearch_enabled


def test_kpi_analytics_requires_configured_opensearch_storage() -> None:
    context = _context(
        KpiObservabilityConfig(
            log=KpiLogSinkConfig(enabled=False),
            prometheus=KpiPrometheusSinkConfig(enabled=False),
            opensearch=KpiOpenSearchSinkConfig(enabled=True),
        ),
        None,
    )

    assert context.get_kpi_store() is None


@pytest.mark.parametrize("prometheus_enabled", [False, True])
def test_kpi_analytics_reads_the_postgres_store(
    monkeypatch: pytest.MonkeyPatch, prometheus_enabled: bool
) -> None:
    answer = KPIQueryResult(rows=[KPIRow(count=7)])
    monkeypatch.setattr(PostgresKPIStore, "query", lambda self, q: answer)
    monkeypatch.setattr(PostgresKPIStore, "anonymise_for_session", lambda self, s: 4)
    context = _context(
        KpiObservabilityConfig(
            prometheus=KpiPrometheusSinkConfig(enabled=prometheus_enabled),
            opensearch=KpiOpenSearchSinkConfig(enabled=False),
            postgres=KpiPostgresSinkConfig(
                enabled=True, host="db", database="fred", username="fred"
            ),
        ),
        None,
    )

    store = context.get_kpi_store()
    # The writer's wrappers pass reads and session erasure through to PostgreSQL.
    assert store is not None and store.query(KPIQuery()) is answer
    assert store.anonymise_for_session("s1") == 4
