"""Persist conversation fork provenance and preparation.

Revision ID: a6c1419f7b20
Revises: 82c4f6b197de
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "a6c1419f7b20"  # pragma: allowlist secret
down_revision = "82c4f6b197de"  # pragma: allowlist secret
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


def downgrade() -> None:
    op.drop_index("ix_session_metadata_due_forks", table_name="session_metadata")
    op.drop_column("session_metadata", "fork_due_at")
    op.drop_column("session_metadata", "conversation_fork")
