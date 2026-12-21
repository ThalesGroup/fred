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

"""
SQLAlchemy ORM model for conversation history storage.

Why this module exists:
- the ``session_history`` table schema must be defined in ``fred-core`` so that
  both ``agentic-backend`` and ``fred-runtime`` pods share the same table layout
  without duplicating the DDL

How to use it:
- import ``SessionHistoryRow`` when building or querying the ``session_history``
  table through SQLAlchemy
- use ``PostgresHistoryStore`` (in ``postgres_history_store``) for all reads and
  writes; do not query ``SessionHistoryRow`` directly from application code

Example:
    from fred_core.history.history_models import SessionHistoryRow
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Index, Integer, String, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from fred_core.models.base import Base, JsonColumn


class SessionEditingVersionRow(Base):
    __tablename__ = "session_editing_versions"

    session_id: Mapped[str] = mapped_column(String, primary_key=True)
    version_id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String)
    capability_id: Mapped[str] = mapped_column(String)
    state: Mapped[dict] = mapped_column(JsonColumn)


class ManagedSessionWriteFenceRow(Base):
    """Keep a content-free fence for one managed conversation identity."""

    __tablename__ = "managed_session_write_fence"

    session_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    erased: Mapped[bool] = mapped_column(Boolean, nullable=False)


class SessionHistoryRow(Base):
    """
    ORM model for the ``session_history`` table.

    Primary key: ``(session_id, user_id, rank)`` — one row per message, ordered
    by rank within a session.

    Why ``rank`` is part of the primary key:
    - upserts on ``(session_id, user_id, rank)`` are idempotent; retried writes
      from the same turn overwrite the same row rather than duplicating it

    Why ``exchange_id`` is stored:
    - groups all messages produced during a single user turn so analytics and
      the UI can reconstruct the turn boundary without scanning timestamps

    Why ``team_id`` and ``agent_instance_id`` are stored:
    - admin and retention queries must be filterable by team and managed agent
    - these are nullable for backward compatibility with rows written before
      Phase 3c; new rows always carry these values when execution is managed
    """

    __tablename__ = "session_history"

    __table_args__ = (
        Index("ix_session_history_timestamp", "timestamp"),
        Index("ix_session_history_team_id", "team_id"),
        Index("ix_session_history_agent_instance_id", "agent_instance_id"),
        Index(
            "ux_session_history_message_id",
            "session_id",
            "user_id",
            "message_id",
            unique=True,
        ),
        Index(
            "ix_session_history_delivery",
            "session_id",
            "user_id",
            "delivery_state",
            "rank",
        ),
        Index("ix_session_history_exchange_rank", "session_id", "exchange_id", "rank"),
    )

    session_id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    rank: Mapped[int] = mapped_column(Integer, primary_key=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    role: Mapped[str] = mapped_column(String, nullable=False)
    channel: Mapped[str] = mapped_column(String, nullable=False)
    exchange_id: Mapped[str | None] = mapped_column(String, nullable=True)
    team_id: Mapped[str | None] = mapped_column(String, nullable=True)
    agent_instance_id: Mapped[str | None] = mapped_column(String, nullable=True)
    parts_json: Mapped[list | None] = mapped_column(JsonColumn, nullable=True)
    metadata_json: Mapped[dict | None] = mapped_column(JsonColumn, nullable=True)
    context_compacted_after: Mapped[bool | None]
    message_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    delivery_state: Mapped[str | None] = mapped_column(String(16), nullable=True)
    fork_checkpoint_id: Mapped[str | None] = mapped_column(String, nullable=True)
    fork_copy_source_session_id: Mapped[str | None] = mapped_column(
        String, nullable=True
    )
    fork_settings_json: Mapped[dict | None] = mapped_column(
        JSONB(none_as_null=True).with_variant(JSON(none_as_null=True), "sqlite"),
        nullable=True,
    )


class SessionTraceIncidentRow(Base):
    """Runtime-issued terminal evidence that can survive a failed transcript write."""

    __tablename__ = "session_trace_incidents"
    __table_args__ = (
        Index("ix_session_trace_incidents_rank", "session_id", "last_rank"),
    )

    session_id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    support_error_ref: Mapped[str] = mapped_column(String(32), primary_key=True)
    exchange_id: Mapped[str] = mapped_column(String, nullable=False)
    first_rank: Mapped[int] = mapped_column(Integer, nullable=False)
    last_rank: Mapped[int] = mapped_column(Integer, nullable=False)
    turn_number: Mapped[int] = mapped_column(Integer, nullable=False)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    failure_category: Mapped[str | None] = mapped_column(String(64), nullable=True)
    content_policy_blocked: Mapped[bool] = mapped_column(server_default=text("false"))
