# SPDX-License-Identifier: Apache-2.0
"""Persist platform-level defaults for agent capabilities."""

import sqlalchemy as sa
from alembic import op

revision = "eb5a03c8df42"  # pragma: allowlist secret
down_revision = "f5e04a172b32"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "capability_agent_default",
        sa.Column("capability_id", sa.String(length=255), primary_key=True),
    )


def downgrade() -> None:
    op.drop_table("capability_agent_default")
