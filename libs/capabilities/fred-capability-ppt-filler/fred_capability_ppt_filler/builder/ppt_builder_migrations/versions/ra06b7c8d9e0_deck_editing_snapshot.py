"""Retain the exact editing inputs with each conversation working plan."""

import sqlalchemy as sa
from alembic import op

revision = "ra06b7c8d9e0"  # pragma: allowlist secret
down_revision = "r9f5a6b7c8d9"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "cap_ppt_builder_deck_plan",
        sa.Column("fork_state_json", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    raise RuntimeError(
        "Removing retained editing inputs requires recreating the database"
    )
