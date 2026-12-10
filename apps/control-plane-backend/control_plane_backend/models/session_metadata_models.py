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

from datetime import datetime

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    false,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from control_plane_backend.models.base import Base, utcnow


class SessionMetadataRow(Base):
    """ORM model for the ``session_metadata`` table.

    Stores control-plane-owned session metadata records.
    Runtime message history stays in fred-runtime (session_history table).
    session_id is frontend-generated; control-plane never mints it.
    """

    __tablename__ = "session_metadata"

    session_id: Mapped[str] = mapped_column(String, primary_key=True)
    team_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    agent_instance_id: Mapped[str | None] = mapped_column(
        String, nullable=True, index=True
    )
    # Runtime routing and display name survive deletion of the instance.
    # The name is refreshed atomically when the instance is deleted.
    source_runtime_id: Mapped[str | None] = mapped_column(String, nullable=True)
    agent_display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    user_id: Mapped[str | None] = mapped_column(String, nullable=True)
    title: Mapped[str | None] = mapped_column(String(500), nullable=True)
    title_revision: Mapped[str | None] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )
    last_activity_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # Soft-hide marker for the deferred delete window (CTRLP-12 A5). When set,
    # the conversation is hidden from the sidebar/team list but its row and
    # history survive until the lifecycle erases it at window expiry. NULL for
    # live conversations. Set by `SessionMetadataStore.mark_deleted`.
    trace_erasing: Mapped[bool] = mapped_column(Boolean, server_default=false())
    trace_retained_after_delete: Mapped[bool] = mapped_column(
        Boolean, server_default=false()
    )
    trace_last_captured_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), index=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    conversation_fork: Mapped[dict | None] = mapped_column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql")
    )
    # A queued or leased preparation is the only row with a due date.
    fork_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SessionContextPromptRow(Base):
    """ORM model for the ``session_context_prompts`` association table.

    Ordered many-to-many between a session and the prompt-library prompts a user
    has attached as chat context (PROMPT-05 / PROMPTS.md §5). Replaces the scalar
    ``session_metadata.context_prompt_id`` so a conversation can carry 0, 1, or
    many prompts, concatenated in ``position`` order at execution time.

    ``prompt_id`` is a prompt UUID or a synthetic ``default:{category}`` id for
    platform defaults; it is intentionally not a foreign key so a deleted prompt
    never breaks an open conversation (stale ids are skipped at resolution).
    """

    __tablename__ = "session_context_prompts"

    session_id: Mapped[str] = mapped_column(
        String,
        ForeignKey("session_metadata.session_id", ondelete="CASCADE"),
        primary_key=True,
    )
    prompt_id: Mapped[str] = mapped_column(String, primary_key=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)


Index(
    "ix_session_metadata_user_agent_activity",
    SessionMetadataRow.user_id,
    SessionMetadataRow.agent_instance_id,
    SessionMetadataRow.last_activity_at,
)
Index(
    "ix_session_metadata_due_forks",
    SessionMetadataRow.fork_due_at,
    postgresql_where=SessionMetadataRow.fork_due_at.is_not(None),
    sqlite_where=SessionMetadataRow.fork_due_at.is_not(None),
)
