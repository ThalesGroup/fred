# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Preserve the content policy decision in a trace incident receipt.

Revision ID: 2ca6e751bfd3
Revises: 55f2646c3d14
"""

import sqlalchemy as sa
from alembic import op

revision = "2ca6e751bfd3"  # pragma: allowlist secret
down_revision = "55f2646c3d14"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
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
