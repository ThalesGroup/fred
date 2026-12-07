# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Fence pending message withdrawal against runtime delivery."""

import sqlalchemy as sa
from alembic import op

revision = "e4c927d618ab"  # pragma: allowlist secret
down_revision = "2ca6e751bfd3"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session_history", sa.Column("claim_token", sa.String(length=64), nullable=True)
    )
    op.add_column(
        "session_history",
        sa.Column("claim_expires_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("session_history", "claim_expires_at")
    op.drop_column("session_history", "claim_token")
