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

"""PodApplicationContext — single composition root for a fred-runtime agent pod."""

from __future__ import annotations

import asyncio
import logging
import threading
from collections import deque
from datetime import datetime, timezone
from typing import TYPE_CHECKING, TypedDict

import httpx
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.kpi.kpi_factory import build_kpi_writer
from fred_core.kpi.kpi_process import emit_process_kpis, emit_sql_pool_kpis
from fred_core.kpi.noop_kpi_writer import NoOpKPIWriter
from fred_core.security.fork_workload import uses_loopback_credential
from fred_core.sql.bounded_work import BoundedSqlWork
from fred_sdk.contracts.runtime import HistoryStorePort
from prometheus_client import start_http_server
from sqlalchemy.ext.asyncio import AsyncEngine

from fred_runtime.app.config import AgentPodConfig, LocalRuntimeFilesystemConfig
from fred_runtime.app.conversation_trace import ConversationTraceClient
from fred_runtime.app.session_visibility import (
    OwnerSessionVisibility,
    runtime_workload_auth,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from fred_core.filesystem.structures import BaseFilesystem

    from fred_runtime.app.conversation_trace_storage import TraceObjectIO
    from fred_runtime.app.platform_sql import PlatformSqlAdapter
    from fred_runtime.app.web_research import WebResearchService
    from fred_runtime.app.web_research_activity import WebResearchActivityStore

logger = logging.getLogger(__name__)

# Dedicated to control-plane runtime-binding calls only (TURN-01) — a
# per-turn resolution, not the LLM/KF traffic shape, hence deliberately
# smaller pool bounds than fred_core.model.http_clients.
_CONTROL_PLANE_CLIENT_TIMEOUT = httpx.Timeout(10.0)
_CONTROL_PLANE_CLIENT_LIMITS = httpx.Limits(
    max_connections=50, max_keepalive_connections=20, keepalive_expiry=10.0
)

# Bounds the one-time connectivity check in initialize_sql() — asyncpg's own
# connect timeout defaults to 60s, which would otherwise let a single boot
# attempt hang well past what a readiness-driven operator expects.
_SQL_BOOT_PING_TIMEOUT_S = 5.0

# Schema ownership: fred-runtime's Alembic tree creates `session_history` and
# stamps `alembic_version_runtime`; no store creates tables at runtime (#2290).
# This is the exact command the Helm migration hook and `make db-upgrade` run.
_MIGRATE_COMMAND = "python -m fred_runtime migrate"
_RUNTIME_VERSION_TABLE = "alembic_version_runtime"


# ---------------------------------------------------------------------------
# TypedDicts for ring buffer entries
# ---------------------------------------------------------------------------


class _KpiTurnRequired(TypedDict):
    ts: str
    exchange_id: str
    session_id: str | None
    user_id: str
    total_ms: int
    is_error: bool


class KpiTurnRecord(_KpiTurnRequired, total=False):
    team_id: str | None
    template_agent_id: str | None
    runtime_id: str | None
    model_name: str | None
    finish_reason: str
    tool_count: int
    input_tokens: int | None
    output_tokens: int | None


class _AuditEventRequired(TypedDict):
    ts: str
    audit_event: str


class AuditEventRecord(_AuditEventRequired, total=False):
    user_id: str
    team_id: str | None
    agent_id: str | None
    agent_instance_id: str | None


# ---------------------------------------------------------------------------
# PodApplicationContext
# ---------------------------------------------------------------------------


class PodApplicationContext:
    """
    Single composition root for one fred-runtime pod.

    All resource construction is lazy and side-effect-free in __init__.
    Call the initialize_* methods inside the FastAPI lifespan after log setup.

    Boot order (enforced by lifespan):
    1. initialize_kpi_writer()          — sync, fast; needed by bootstrap_observability
    2. initialize_control_plane_client() — sync, fast; no network until first call
    3. initialize_sql()                 — async; may take time on first start
    4. initialize_platform_sql()        — sync, lazy engine; Postgres-only (OPSCAP-01-PG)
    5. start_metrics_exporter()         — sync; starts prometheus thread if configured
    6. start_kpi_tasks()                — async; starts background asyncio tasks
    """

    def __init__(self, configuration: AgentPodConfig) -> None:
        self.configuration = configuration
        self._sql_engine: AsyncEngine | None = None
        self._file_write_engine: AsyncEngine | None = None
        self._control_plane_engine: AsyncEngine | None = None
        self._checkpointer: object | None = None
        self._history_store: HistoryStorePort | None = None
        self._filesystem: BaseFilesystem | None = None
        self._managed_file_io: TraceObjectIO | None = None
        self._kpi_writer: BaseKPIWriter | None = None
        self._platform_sql: PlatformSqlAdapter | None = None
        self.web_research: WebResearchService | None = None
        self.web_research_activity: WebResearchActivityStore | None = None
        self._control_plane_http_client: httpx.AsyncClient | None = None
        self.owner_session_visibility: OwnerSessionVisibility | None = None
        # Pod-local admission leaves the binding client and SQL pool available for turns.
        self.conversation_search_work = BoundedSqlWork(2, queued=4)
        self.conversation_trace_client: ConversationTraceClient | None = None
        self._metrics_exporter: tuple[object, ...] | None = None
        self._kpi_tasks: list[asyncio.Task[None]] = []
        self._kpi_turns_lock = threading.Lock()
        self._audit_events_lock = threading.Lock()
        self.kpi_turns_buffer: deque[KpiTurnRecord] = deque(maxlen=200)
        self.audit_events_buffer: deque[AuditEventRecord] = deque(maxlen=200)

    # ------------------------------------------------------------------
    # Initialization steps — called in order from the FastAPI lifespan
    # ------------------------------------------------------------------

    def initialize_kpi_writer(self) -> None:
        """Build the KPI writer from pod observability config."""
        config = self.configuration
        self._kpi_writer = build_kpi_writer(
            kpi_config=config.observability.kpi,
            opensearch_config=config.storage.opensearch,
            service_name=config.app.runtime_id,
            log_level=config.app.log_level,
        )

    def initialize_control_plane_client(self) -> None:
        """Build the pod-wide async HTTP client for control-plane runtime-binding calls."""
        self._control_plane_http_client = httpx.AsyncClient(
            timeout=_CONTROL_PLANE_CLIENT_TIMEOUT,
            limits=_CONTROL_PLANE_CLIENT_LIMITS,
            # Never route private loopback credentials through an environment proxy.
            trust_env=not uses_loopback_credential(
                self.configuration.security,
                self.configuration.storage.postgres.sqlite_path,
            ),
        )
        if self.configuration.platform.control_plane_url is not None:
            auth = runtime_workload_auth(self.configuration)
            self.owner_session_visibility = OwnerSessionVisibility(
                self._control_plane_http_client, self.configuration
            )
            self.conversation_trace_client = ConversationTraceClient(
                httpx.AsyncClient(
                    timeout=httpx.Timeout(2.0),
                    limits=httpx.Limits(
                        max_connections=24, max_keepalive_connections=12
                    ),
                    follow_redirects=False,
                ),
                self.configuration,
                self.get_kpi_writer(),
                auth=auth,
            )

    async def initialize_filesystem(self) -> None:
        """Build the pod-wide filesystem and the optional private trace backend."""
        from fred_runtime.app.conversation_trace_storage import TraceObjectIO
        from fred_runtime.app.filesystem_factory import build_runtime_filesystem

        config = self.configuration.storage.object_store
        self._filesystem = await build_runtime_filesystem(config)
        if not isinstance(config, LocalRuntimeFilesystemConfig):
            # Keep tool writes independent of trace capacity and leave the
            # ordinary filesystem transport untouched.
            try:
                self._managed_file_io = await TraceObjectIO.build(
                    config, workers=8, operation_seconds=30
                )
            except Exception as exc:
                logger.warning(
                    "event=managed_file.storage_initialization_failed error_type=%s",
                    type(exc).__name__,
                )
        if self.conversation_trace_client is not None:
            try:
                trace_io = (
                    self._filesystem
                    if isinstance(config, LocalRuntimeFilesystemConfig)
                    else await TraceObjectIO.build(config)
                )
            except Exception as exc:
                logger.warning(
                    "event=conversation_trace.storage_initialization_failed error_type=%s",
                    type(exc).__name__,
                )
                return
            self.conversation_trace_client.configure_artifacts(trace_io)
            self.conversation_trace_client.start_cleanup()

    async def initialize_sql(self) -> None:
        """Build SQL engine, checkpointer, and history store.

        Durable storage is mandatory for every fred-runtime pod — dev uses a
        local SQLite file (`sqlite_path`), production uses Postgres, but both
        are "durable", never "no storage". Any failure here (bad config,
        unreachable/misconfigured Postgres, unmigrated schema) must abort pod
        startup so the FastAPI lifespan never completes and Kubernetes never
        routes traffic to this replica — see RUNTIME-EXECUTION-CONTRACT.md §8
        (dated entries) for the incidents this closes.
        """
        from fred_core.history.history_models import (
            ManagedSessionWriteFenceRow,
            SessionEditingVersionRow,
            SessionHistoryRow,
            SessionTraceIncidentRow,
        )
        from fred_core.history.postgres_history_store import PostgresHistoryStore
        from fred_core.sql.base_sql import create_async_engine_from_config
        from fred_core.sql.schema_guard import require_tables
        from fred_core.users.store.postgres_user_store import init_user_store
        from sqlalchemy import text

        from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer

        postgres_config = self.configuration.storage.postgres
        engine = create_async_engine_from_config(postgres_config)

        async def _ping(target: AsyncEngine) -> None:
            # SQLAlchemy async engines are lazy — nothing above opened a real
            # connection. Without this, an unreachable/misconfigured Postgres
            # would pass initialize_sql() silently and only fail mid-turn.
            async with target.connect() as conn:
                await conn.execute(text("SELECT 1"))

        try:
            await asyncio.wait_for(_ping(engine), timeout=_SQL_BOOT_PING_TIMEOUT_S)
        except Exception as exc:
            logger.error(
                "[fred-runtime] SQL storage unreachable at startup — "
                "dialect=%s host=%s port=%s database=%s error_type=%s",
                engine.dialect.name,
                postgres_config.host,
                postgres_config.port,
                postgres_config.database,
                type(exc).__name__,
            )
            # This engine never reaches self._sql_engine on this path, so
            # shutdown()'s own dispose() (below) can never reach it either —
            # dispose it here or it leaks. Harmless today (the sole caller,
            # agent_app.py's lifespan, has no retry and the process exits on
            # this raise) but becomes a real leak the moment any retry/backoff
            # wrapper is added around initialize_sql() or the lifespan.
            await engine.dispose()
            raise

        try:
            # Startup-only (never on a read/write path): the history store no
            # longer creates its own tables — Alembic owns that DDL (#2290) —
            # so an install that skipped its migration job must be caught here,
            # not hours later as an UndefinedTableError mid-turn (#2137).
            await require_tables(
                engine,
                [
                    ManagedSessionWriteFenceRow.__tablename__,
                    SessionEditingVersionRow.__tablename__,
                    SessionHistoryRow.__tablename__,
                    SessionTraceIncidentRow.__tablename__,
                ],
                component="fred-runtime",
                migrate_command=_MIGRATE_COMMAND,
                version_table=_RUNTIME_VERSION_TABLE,
                required_columns={
                    SessionHistoryRow.__tablename__: (
                        "fork_checkpoint_id",
                        "fork_settings_json",
                        "fork_copy_source_session_id",
                    )
                },
            )
        except Exception:
            # Same leak-on-failure reasoning as the ping path above.
            await engine.dispose()
            raise

        control_plane_engine = engine
        control_plane_database = self.configuration.storage.control_plane_database
        if control_plane_database:
            try:
                control_plane_engine = create_async_engine_from_config(
                    postgres_config.model_copy(
                        update={"database": control_plane_database}
                    )
                )
                await asyncio.wait_for(
                    _ping(control_plane_engine), timeout=_SQL_BOOT_PING_TIMEOUT_S
                )
                await require_tables(
                    control_plane_engine,
                    ["users"],
                    component="fred-runtime control plane",
                    migrate_command="make db-upgrade (apps/control-plane-backend)",
                    version_table="alembic_version_control_plane",
                )
            except Exception as exc:
                logger.error(
                    "[fred-runtime] Control Plane database unusable at startup "
                    "— database=%s error_type=%s",
                    control_plane_database,
                    type(exc).__name__,
                )
                if control_plane_engine is not engine:
                    await control_plane_engine.dispose()
                await engine.dispose()
                raise
            self._control_plane_engine = control_plane_engine
        init_user_store(control_plane_engine)
        checkpointer = FredSqlCheckpointer(engine, kpi=self.get_kpi_writer())
        trace_sql_slots = int(
            postgres_config.pool_size != 1 or postgres_config.max_overflow != 0
        )
        pool_size = postgres_config.pool_size or 5
        overflow = postgres_config.max_overflow
        connections = pool_size + (10 if overflow is None else max(0, overflow))
        file_write_slots = 1
        if engine.dialect.name == "postgresql":
            if connections == 1:
                self._file_write_engine = create_async_engine_from_config(
                    postgres_config.model_copy(
                        update={"pool_size": 2, "max_overflow": 0, "pool_timeout": 2}
                    )
                )
                file_write_slots = 2
            else:
                file_write_slots = min(8, connections - 1, max(2, connections // 4))
        history_store = PostgresHistoryStore(
            engine,
            kpi=self.get_kpi_writer(),
            trace_sql_slots=trace_sql_slots,
            file_write_engine=self._file_write_engine,
            file_write_slots=file_write_slots,
        )
        self._sql_engine = engine
        self._checkpointer = checkpointer
        self._history_store = history_store
        logger.info(
            "[fred-runtime] SQL checkpointer and history store ready (dialect=%s)",
            engine.dialect.name,
        )

    def initialize_platform_sql(self) -> None:
        """Build the dedicated read-only platform SQL adapter (OPSCAP-01-PG).

        Called after initialize_sql(): the shared engine has already proven
        the Postgres config reachable and migrated, so no second boot ping is
        needed here — the dedicated engine stays lazy until the first
        `platform_postgres` tool call. Postgres-only: on the SQLite dev
        escape hatch the factory returns None (and logs why), leaving the
        `platform_sql` runtime service unset so the capability's missing-port
        guard fails loud instead of pretending SQLite can enforce read-only.
        """
        from fred_runtime.app.platform_sql import build_platform_sql_adapter

        self._platform_sql = build_platform_sql_adapter(
            self.configuration.storage.postgres
        )
        if self._platform_sql is not None:
            logger.info(
                "[fred-runtime] platform SQL adapter ready (dedicated pool, "
                "read-only enforced server-side)"
            )

    async def initialize_web_research(self) -> None:
        from fred_runtime.app.web_research import WebResearchService
        from fred_runtime.app.web_research_activity import WebResearchActivityStore

        policy = self.configuration.web_research
        if self._sql_engine is None:
            if policy.enabled:
                raise RuntimeError(
                    "Web research requires durable SQL activity storage."
                )
            return
        store = WebResearchActivityStore(
            self._sql_engine, policy.activity_retention_days
        )
        try:
            await store.check_ready()
        except Exception:
            if policy.enabled:
                raise RuntimeError(
                    "Web research activity migration is required."
                ) from None
            return
        self.web_research_activity = store
        if policy.enabled:
            self.web_research = WebResearchService(
                policy, self._sql_engine, service_name=self.configuration.app.runtime_id
            )
        self._kpi_tasks.append(asyncio.create_task(self._purge_web_activity()))

    async def _purge_web_activity(self) -> None:
        while True:
            try:
                if self.web_research_activity is not None:
                    await self.web_research_activity.purge()
            except Exception:
                from fred_runtime.app.web_research import ACTIVITY_FAILURES

                ACTIVITY_FAILURES.labels(
                    service=self.configuration.app.runtime_id, stage="purge"
                ).inc()
                logger.error(
                    "event=web_activity_purge outcome=failed reason=storage_unavailable"
                )
            policy = (
                self.web_research.config
                if self.web_research is not None
                else self.configuration.web_research
            )
            await asyncio.sleep(policy.purge_interval_seconds)

    def start_metrics_exporter(self) -> None:
        """Start the Prometheus scrape endpoint when configured."""
        prom_cfg = self.configuration.observability.kpi.prometheus
        if not prom_cfg.enabled:
            return
        result = start_http_server(prom_cfg.port, addr=prom_cfg.address)
        self._metrics_exporter = result if isinstance(result, tuple) else None
        logger.info(
            "[fred-runtime] Prometheus metrics exporter ready at %s:%s",
            prom_cfg.address,
            prom_cfg.port,
        )

    async def start_kpi_tasks(self) -> None:
        """Start background KPI flush tasks (process + SQL pool health)."""
        kpi_writer = self.get_kpi_writer()
        interval_s = float(
            self.configuration.observability.kpi.process_metrics_interval_sec
        )
        if interval_s <= 0 or isinstance(kpi_writer, NoOpKPIWriter):
            return
        tasks: list[asyncio.Task[None]] = [
            asyncio.create_task(emit_process_kpis(interval_s, kpi_writer))
        ]
        if self._sql_engine is not None:
            tasks.append(
                asyncio.create_task(
                    emit_sql_pool_kpis(
                        interval_s,
                        kpi_writer,
                        self._sql_engine,
                        pool_name="fred-runtime-postgres",
                    )
                )
            )
        self._kpi_tasks.extend(tasks)

    # ------------------------------------------------------------------
    # Accessors
    # ------------------------------------------------------------------

    def get_sql_engine(self) -> AsyncEngine | None:
        return self._sql_engine

    def get_control_plane_engine(self) -> AsyncEngine | None:
        """Engine reading Control Plane tables: platform access, users, terms."""
        return self._control_plane_engine or self._sql_engine

    def get_checkpointer(self) -> object | None:
        return self._checkpointer

    def get_history_store(self) -> HistoryStorePort | None:
        return self._history_store

    def get_filesystem(self) -> BaseFilesystem:
        if self._filesystem is None:
            raise RuntimeError(
                "Runtime filesystem not initialized — call initialize_filesystem() first"
            )
        return self._filesystem

    def get_managed_file_writer(self) -> Callable[[str, bytes], Awaitable[None]] | None:
        if self._managed_file_io is not None:
            return self._managed_file_io.write
        if isinstance(
            self.configuration.storage.object_store, LocalRuntimeFilesystemConfig
        ):
            return None
        return self._unavailable_managed_file_write

    @staticmethod
    async def _unavailable_managed_file_write(_path: str, _data: bytes) -> None:
        raise OSError("Managed conversation file writes are unavailable")

    def get_platform_sql(self) -> PlatformSqlAdapter | None:
        return self._platform_sql

    def get_control_plane_http_client(self) -> httpx.AsyncClient:
        if self._control_plane_http_client is None:
            raise RuntimeError(
                "Control-plane HTTP client not initialized — "
                "call initialize_control_plane_client() first"
            )
        return self._control_plane_http_client

    def get_kpi_writer(self) -> BaseKPIWriter:
        if self._kpi_writer is None:
            raise RuntimeError(
                "KPI writer not initialized — call initialize_kpi_writer() first"
            )
        return self._kpi_writer

    # ------------------------------------------------------------------
    # Shutdown
    # ------------------------------------------------------------------

    async def shutdown(self) -> None:
        """Cancel background tasks, dispose SQL engine, stop metrics exporter."""
        for task in self._kpi_tasks:
            task.cancel()
        if self._kpi_tasks:
            await asyncio.gather(*self._kpi_tasks, return_exceptions=True)
        self._kpi_tasks = []
        if self.conversation_trace_client is not None:
            await self.conversation_trace_client.drain()
        if self._managed_file_io is not None:
            await self._managed_file_io.close()
        if self._sql_engine is not None:
            await self._sql_engine.dispose()
            logger.info("[fred-runtime] SQL engine disposed")
        if self._file_write_engine is not None:
            await self._file_write_engine.dispose()
        if self._control_plane_engine is not None:
            await self._control_plane_engine.dispose()
        if self._platform_sql is not None:
            await self._platform_sql.dispose()
            logger.info("[fred-runtime] platform SQL engine disposed")
        if self.web_research is not None:
            await self.web_research.close()
        if self._control_plane_http_client is not None:
            await self._control_plane_http_client.aclose()
        self._stop_metrics_exporter()

    def _stop_metrics_exporter(self) -> None:
        if self._metrics_exporter is None:
            return
        exporter = self._metrics_exporter
        server = exporter[0] if isinstance(exporter, tuple) and exporter else exporter
        shutdown = getattr(server, "shutdown", None)
        if callable(shutdown):
            shutdown()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()
