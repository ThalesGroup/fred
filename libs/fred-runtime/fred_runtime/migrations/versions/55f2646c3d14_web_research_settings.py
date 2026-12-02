# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Add platform overrides of the web research policy.

Revises: d37ac41af81b
"""

import sqlalchemy as sa
from alembic import op

revision = "55f2646c3d14"  # pragma: allowlist secret
down_revision = "d37ac41af81b"  # pragma: allowlist secret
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


def downgrade() -> None:
    op.drop_table("runtime_web_research_settings")
