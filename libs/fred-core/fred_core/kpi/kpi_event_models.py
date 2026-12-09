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

"""ORM model of the `kpi_events` table read and written by `PostgresKPIStore`.

`event` holds the whole KPI document; the other columns are copies of its most
filtered fields, always derived from it (see `PostgresKPIStore`). Migrated by
the control-plane Alembic tree.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from fred_core.models.base import Base, JsonColumn, TimestampColumn


class KpiEventRow(Base):
    __tablename__ = "kpi_events"

    # SQLite auto-increments an INTEGER primary key only.
    id: Mapped[int] = mapped_column(
        BigInteger().with_variant(Integer(), "sqlite"),
        primary_key=True,
        autoincrement=True,
    )
    occurred_at: Mapped[datetime] = mapped_column(TimestampColumn, nullable=False)
    metric_name: Mapped[str] = mapped_column(String, nullable=False)
    user_id: Mapped[str | None] = mapped_column(String, nullable=True)
    team_id: Mapped[str | None] = mapped_column(String, nullable=True)
    session_id: Mapped[str | None] = mapped_column(String, nullable=True)
    event: Mapped[dict[str, Any]] = mapped_column(JsonColumn, nullable=False)

    __table_args__ = (
        Index("ix_kpi_events_metric_time", "metric_name", "occurred_at"),
        Index("ix_kpi_events_user_time", "user_id", "occurred_at"),
        Index("ix_kpi_events_team_time", "team_id", "occurred_at"),
        Index("ix_kpi_events_session", "session_id"),
    )
