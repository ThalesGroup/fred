# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Store encrypted MCP OAuth data across runtime replicas."""

import sqlalchemy as sa
from alembic import op

revision = "91d2e70fa9c4"  # pragma: allowlist secret
down_revision = "af7b400b6b16"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "runtime_mcp_oauth",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("revision", sa.String(32), nullable=False),
        sa.Column("payload", sa.LargeBinary),
        sa.Column("discard_at", sa.Float),
        sa.Column("lease", sa.String(32)),
        sa.Column("lease_until", sa.Float),
    )
    op.create_index(
        "ix_runtime_mcp_oauth_discard_at", "runtime_mcp_oauth", ["discard_at"]
    )


def downgrade() -> None:
    op.drop_table("runtime_mcp_oauth")
