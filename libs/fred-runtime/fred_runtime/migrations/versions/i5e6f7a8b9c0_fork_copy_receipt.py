"""Record an atomic runtime copy, without enabling product preparation."""

import sqlalchemy as sa
from alembic import op

revision = "i5e6f7a8b9c0"  # pragma: allowlist secret
down_revision = "h4d5e6f7a8b9"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("session_history") as batch:
        batch.add_column(sa.Column("fork_copy_source_session_id", sa.String()))
        # No source FK: the copied snapshot survives independent source deletion.
        # Checkpoint deletion still clears its anchor, retaining this commit evidence.
        batch.create_check_constraint(
            "ck_session_history_fork_copy",
            "fork_copy_source_session_id IS NULL OR "
            "(fork_copy_source_session_id <> '' AND fork_copy_source_session_id <> session_id AND "
            "role = 'assistant' AND channel = 'final' AND fork_settings_json IS NOT NULL)",
        )
        batch.create_index(
            "ux_session_history_fork_copy",
            ["session_id"],
            unique=True,
            postgresql_where=sa.text("fork_copy_source_session_id IS NOT NULL"),
            sqlite_where=sa.text("fork_copy_source_session_id IS NOT NULL"),
        )


def downgrade() -> None:
    with op.batch_alter_table("session_history") as batch:
        batch.drop_index("ux_session_history_fork_copy")
        batch.drop_constraint("ck_session_history_fork_copy", type_="check")
        batch.drop_column("fork_copy_source_session_id")
