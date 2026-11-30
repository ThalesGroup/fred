# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Store the policy decision separately from the technical failure category."""

import sqlalchemy as sa
from alembic import op

revision = "c76e4921bd5a"  # pragma: allowlist secret
down_revision = "b6e47a91c3d0"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("conversation_trace_turn", "conversation_trace_incident"):
        op.add_column(
            table,
            sa.Column(
                "content_policy_blocked",
                sa.Boolean(),
                server_default=sa.false(),
                nullable=False,
            ),
        )


def downgrade() -> None:
    for table in ("conversation_trace_incident", "conversation_trace_turn"):
        op.drop_column(table, "content_policy_blocked")
