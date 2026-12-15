"""Bind the atomic fork receipt to its exact resource reconstruction inputs."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "j6f7a8b9c0d1"  # pragma: allowlist secret
down_revision = "i5e6f7a8b9c0"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session_history", sa.Column("fork_copy_resources_hash", sa.String(64))
    )

    op.add_column(
        "session_history",
        sa.Column(
            "fork_files_json",
            JSONB(none_as_null=True).with_variant(sa.JSON(none_as_null=True), "sqlite"),
        ),
    )


def downgrade() -> None:
    op.drop_column("session_history", "fork_files_json")
    op.drop_column("session_history", "fork_copy_resources_hash")
