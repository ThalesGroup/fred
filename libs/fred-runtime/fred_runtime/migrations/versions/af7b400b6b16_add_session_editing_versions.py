# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Pin native capability editing state at managed reply checkpoints."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "af7b400b6b16"  # pragma: allowlist secret
down_revision = "0a84df19c652"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "session_editing_versions",
        sa.Column("session_id", sa.String(), primary_key=True),
        sa.Column("version_id", sa.String(), primary_key=True),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("capability_id", sa.String(), nullable=False),
        sa.Column(
            "state", sa.JSON().with_variant(JSONB(), "postgresql"), nullable=False
        ),
    )


def downgrade() -> None:
    op.drop_table("session_editing_versions")
