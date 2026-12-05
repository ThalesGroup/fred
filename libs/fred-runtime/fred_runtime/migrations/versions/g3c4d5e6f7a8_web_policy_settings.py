# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Add platform overrides of the web research policy.

Revises: f2b3c4d5e6a7
"""

import sqlalchemy as sa
from alembic import op

revision = "g3c4d5e6f7a8"  # pragma: allowlist secret
down_revision = "f2b3c4d5e6a7"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "runtime_web_research_settings",
        sa.Column("id", sa.String(16), primary_key=True),
        sa.Column("overrides", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_by", sa.String(128)),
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
    op.drop_table("runtime_web_research_settings")
