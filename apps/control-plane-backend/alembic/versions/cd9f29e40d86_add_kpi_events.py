# SPDX-License-Identifier: Apache-2.0
"""Add the kpi_events table of the PostgreSQL KPI store.

Revision ID: cd9f29e40d86
Revises: d3f00e8d8291
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "cd9f29e40d86"  # pragma: allowlist secret
down_revision = "d3f00e8d8291"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "kpi_events",
        sa.Column(
            "id",
            sa.BigInteger().with_variant(sa.Integer(), "sqlite"),
            primary_key=True,
            autoincrement=True,
        ),
        sa.Column(
            "occurred_at",
            postgresql.TIMESTAMP(timezone=True).with_variant(
                sa.DateTime(timezone=True), "sqlite"
            ),
            nullable=False,
        ),
        sa.Column("metric_name", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=True),
        sa.Column("team_id", sa.String(), nullable=True),
        sa.Column("session_id", sa.String(), nullable=True),
        sa.Column(
            "event",
            postgresql.JSONB().with_variant(sa.JSON(), "sqlite"),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_kpi_events_metric_time", "kpi_events", ["metric_name", "occurred_at"]
    )
    op.create_index("ix_kpi_events_user_time", "kpi_events", ["user_id", "occurred_at"])
    op.create_index("ix_kpi_events_team_time", "kpi_events", ["team_id", "occurred_at"])
    op.create_index("ix_kpi_events_session", "kpi_events", ["session_id"])


def downgrade() -> None:
    op.drop_table("kpi_events")
