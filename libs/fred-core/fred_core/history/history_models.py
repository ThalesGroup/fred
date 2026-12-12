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

from sqlalchemy import JSON, CheckConstraint, DateTime, Index, Integer, String, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from fred_core.models.base import Base, JsonColumn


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

    Why ``space_id`` and ``agent_instance_id`` are stored:
    - retention metadata identifies the admitted space and managed agent
    - local SDK writes may omit them; managed turns carry their admitted space
    - these columns never grant access; Weaver conversation provenance does
    """

    __tablename__ = "session_history"

    __table_args__ = (
        CheckConstraint(
            "fork_copy_source_session_id IS NULL OR "
            "(fork_copy_source_session_id <> '' AND fork_copy_source_session_id <> session_id AND "
            "role = 'assistant' AND channel = 'final' AND fork_settings_json IS NOT NULL)",
            name="ck_session_history_fork_copy",
        ),
        Index(
            "ux_session_history_fork_copy",
            "session_id",
            unique=True,
            postgresql_where=text("fork_copy_source_session_id IS NOT NULL"),
            sqlite_where=text("fork_copy_source_session_id IS NOT NULL"),
        ),
        CheckConstraint(
            "(fork_checkpoint_thread_id IS NULL AND fork_checkpoint_ns IS NULL "
            "AND fork_checkpoint_id IS NULL) OR "
            "(fork_checkpoint_thread_id IS NOT NULL AND fork_checkpoint_thread_id <> '' "
            "AND fork_checkpoint_ns = '' AND fork_checkpoint_ns IS NOT NULL "
            "AND fork_checkpoint_id IS NOT NULL AND fork_checkpoint_id <> '' "
            "AND fork_settings_json IS NOT NULL AND role = 'assistant' AND channel = 'final' "
            "AND agent_instance_id IS NOT NULL AND "
            "(fork_checkpoint_thread_id = session_id OR "
            "fork_checkpoint_thread_id = session_id || ':' || agent_instance_id))",
            name="ck_session_history_fork_anchor",
        ),
        Index(
            "ix_session_history_fork_checkpoint",
            "fork_checkpoint_thread_id",
            "fork_checkpoint_ns",
            "fork_checkpoint_id",
            postgresql_where=text("fork_checkpoint_id IS NOT NULL"),
            sqlite_where=text("fork_checkpoint_id IS NOT NULL"),
        ),
        Index("ix_session_history_timestamp", "timestamp"),
        Index("ix_session_history_space_id", "space_id"),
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
    space_id: Mapped[str | None] = mapped_column(String, nullable=True)
    agent_instance_id: Mapped[str | None] = mapped_column(String, nullable=True)
    parts_json: Mapped[list | None] = mapped_column(JsonColumn, nullable=True)
    metadata_json: Mapped[dict | None] = mapped_column(JsonColumn, nullable=True)
    message_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    delivery_state: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Private runtime state; never serialized into ChatMessage or its metadata.
    fork_checkpoint_thread_id: Mapped[str | None] = mapped_column(String)
    fork_checkpoint_ns: Mapped[str | None] = mapped_column(String)
    fork_checkpoint_id: Mapped[str | None] = mapped_column(String)
    # Commit receipt only, independent of product preparation and source lifetime.
    fork_copy_source_session_id: Mapped[str | None] = mapped_column(String)
    fork_copy_resources_hash: Mapped[str | None] = mapped_column(String(64))
    fork_copy_warnings_json: Mapped[list[str] | None] = mapped_column(
        JSONB(none_as_null=True).with_variant(JSON(none_as_null=True), "sqlite")
    )
    fork_capabilities_json: Mapped[dict | None] = mapped_column(
        JSONB(none_as_null=True).with_variant(JSON(none_as_null=True), "sqlite")
    )
    fork_files_json: Mapped[list | None] = mapped_column(
        JSONB(none_as_null=True).with_variant(JSON(none_as_null=True), "sqlite")
    )
    fork_settings_json: Mapped[dict | None] = mapped_column(
        JSONB(none_as_null=True).with_variant(JSON(none_as_null=True), "sqlite")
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
