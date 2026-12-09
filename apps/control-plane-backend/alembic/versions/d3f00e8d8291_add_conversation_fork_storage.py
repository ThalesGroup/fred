# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Persist fork preparation and attachment cleanup state.

Revision ID: d3f00e8d8291
Revises: a81d6c5072e4
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "d3f00e8d8291"  # pragma: allowlist secret
down_revision = "a81d6c5072e4"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session_metadata",
        sa.Column("conversation_fork", sa.JSON().with_variant(JSONB(), "postgresql")),
    )
    op.add_column(
        "session_metadata", sa.Column("fork_due_at", sa.DateTime(timezone=True))
    )
    op.create_index(
        "ix_session_metadata_due_forks",
        "session_metadata",
        ["fork_due_at"],
        postgresql_where=sa.text("fork_due_at IS NOT NULL"),
        sqlite_where=sa.text("fork_due_at IS NOT NULL"),
    )
    op.add_column(
        "session_attachments", sa.Column("released_at", sa.DateTime(timezone=True))
    )
    op.create_index(
        "ix_session_attachments_document_uid", "session_attachments", ["document_uid"]
    )
    op.create_table(
        "session_attachment_ingestions",
        sa.Column("document_uid", sa.String(), primary_key=True),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("session_id", sa.String(), nullable=False),
        sa.Column("deleting", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_table("session_attachment_ingestions")
    op.execute("DELETE FROM session_attachments WHERE released_at IS NOT NULL")
    op.drop_index(
        "ix_session_attachments_document_uid", table_name="session_attachments"
    )
    op.drop_column("session_attachments", "released_at")
    op.drop_index("ix_session_metadata_due_forks", table_name="session_metadata")
    op.drop_column("session_metadata", "fork_due_at")
    op.drop_column("session_metadata", "conversation_fork")
