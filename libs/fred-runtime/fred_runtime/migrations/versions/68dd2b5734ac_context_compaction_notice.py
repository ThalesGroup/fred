# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Place manual context compaction notices after completed replies."""

import sqlalchemy as sa
from alembic import op

revision = "68dd2b5734ac"  # pragma: allowlist secret
down_revision = "91d2e70fa9c4"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("session_history", sa.Column("context_compacted_after", sa.Boolean()))


def downgrade() -> None:
    op.drop_column("session_history", "context_compacted_after")
