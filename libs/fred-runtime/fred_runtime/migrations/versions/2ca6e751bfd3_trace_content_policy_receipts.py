# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Store content policy analysis jobs and trace incident markers.

Revision ID: 2ca6e751bfd3
Revises: d37ac41af81b
"""

import sqlalchemy as sa
from alembic import op
from fred_core.models.base import JsonColumn

revision = "2ca6e751bfd3"  # pragma: allowlist secret
down_revision = "d37ac41af81b"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("session_history", sa.Column("content_policy_job", JsonColumn))
    op.add_column(
        "session_history", sa.Column("content_policy_due", sa.DateTime(timezone=True))
    )
    op.add_column("session_history", sa.Column("content_policy_runtime", sa.String()))
    op.create_index(
        "ix_session_history_content_policy_due",
        "session_history",
        ["content_policy_runtime", "content_policy_due"],
        postgresql_where=sa.text("content_policy_due IS NOT NULL"),
        sqlite_where=sa.text("content_policy_due IS NOT NULL"),
    )
    op.add_column(
        "session_trace_incidents",
        sa.Column(
            "content_policy_blocked",
            sa.Boolean(),
            server_default=sa.false(),
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("session_trace_incidents", "content_policy_blocked")
    op.drop_index("ix_session_history_content_policy_due", table_name="session_history")
    op.drop_column("session_history", "content_policy_runtime")
    op.drop_column("session_history", "content_policy_due")
    op.drop_column("session_history", "content_policy_job")
