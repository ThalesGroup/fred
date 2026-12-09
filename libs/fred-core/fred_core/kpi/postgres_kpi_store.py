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

"""PostgreSQL-backed KPI store: one `kpi_events` row per event.

Synchronous like the other KPI stores: writes run on the resilient sink's
worker thread, reads on a request's worker thread, both on one bounded pool.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timezone
from typing import Any

from sqlalchemy import Engine, insert, text
from sqlalchemy.exc import DBAPIError, SQLAlchemyError

from fred_core.common.structures import PostgresStoreConfig
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_event_models import KpiEventRow
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIQueryResult
from fred_core.kpi.kpi_writer_structures import KPIEvent
from fred_core.kpi.postgres_kpi_query import statement, to_row
from fred_core.sql.base_sql import create_engine_from_config

logger = logging.getLogger(__name__)

# The identifiers erasure removes, in the columns and in the event alike.
ANONYMISED_DIMS = ["session_id", "scope_id", "user_id", "exchange_id"]
_ANONYMISE = text(
    "UPDATE kpi_events SET user_id = NULL, session_id = NULL, "
    "event = jsonb_set(event, '{dims}', (event -> 'dims') - CAST(:dims AS text[])) "
    "WHERE session_id = :session_id"
)


@contextmanager
def _kpi_operation(operation: str) -> Iterator[None]:
    try:
        yield
    except SQLAlchemyError as exc:
        # PostgreSQL error details can contain row contents even with hidden binds.
        code = type(exc).__name__
        if isinstance(exc, DBAPIError):
            state = getattr(exc.orig, "sqlstate", None)
            if isinstance(state, str) and len(state) == 5 and state.isalnum():
                code = state
        raise RuntimeError(f"PostgreSQL KPI {operation} failed ({code})") from None


def event_row(event: KPIEvent) -> dict[str, Any]:
    """The row of one event; its columns are copies of the document's fields."""
    at = event.timestamp
    at = at if at.tzinfo is not None else at.replace(tzinfo=timezone.utc)
    doc = event.to_doc()
    doc["@timestamp"] = at.isoformat()
    dims = doc["dims"]
    return {
        "occurred_at": at,
        "metric_name": event.metric.name,
        "user_id": dims.get("user_id"),
        "team_id": dims.get("team_id"),
        "session_id": dims.get("session_id"),
        "event": doc,
    }


class PostgresKPIStore(BaseKPIStore):
    def __init__(self, config: PostgresStoreConfig, engine: Engine | None = None):
        self.engine = engine or create_engine_from_config(config, hide_parameters=True)

    def ensure_ready(self) -> None:
        """Nothing to provision: `kpi_events` belongs to the control-plane migration."""

    def index_event(self, event: KPIEvent) -> None:
        self.bulk_index([event])

    def bulk_index(self, events: list[KPIEvent]) -> None:
        if not events:
            return
        with _kpi_operation("write"), self.engine.begin() as connection:
            connection.execute(
                insert(KpiEventRow).inline(), [event_row(e) for e in events]
            )

    def query(self, q: KPIQuery) -> KPIQueryResult:
        with _kpi_operation("read"), self.engine.connect() as connection:
            records = connection.execute(statement(q)).all()
        return KPIQueryResult(rows=[to_row(q, r) for r in records])

    def anonymise_for_session(self, session_id: str) -> int:
        """Anonymise — not delete — the session's events; idempotent, since an
        anonymised row no longer carries the session id it is matched by."""
        with _kpi_operation("erasure"), self.engine.begin() as connection:
            result = connection.execute(
                _ANONYMISE, {"dims": ANONYMISED_DIMS, "session_id": session_id}
            )
        logger.info("[POSTGRES][KPI] anonymised %s row(s)", result.rowcount)
        return result.rowcount
