"""Keep a private committed runtime position on successful final replies."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "h4d5e6f7a8b9"  # pragma: allowlist secret
down_revision = "g3c4d5e6f7a8"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Runtime state preparation only; no fork endpoint or resource copy is enabled.
    with op.batch_alter_table("session_history") as batch:
        for name in ("thread_id", "ns", "id"):
            batch.add_column(sa.Column(f"fork_checkpoint_{name}", sa.String()))
        batch.add_column(
            sa.Column(
                "fork_settings_json",
                JSONB(none_as_null=True).with_variant(
                    sa.JSON(none_as_null=True), "sqlite"
                ),
            )
        )
        batch.create_check_constraint(
            "ck_session_history_fork_anchor",
            "(fork_checkpoint_thread_id IS NULL AND fork_checkpoint_ns IS NULL "
            "AND fork_checkpoint_id IS NULL) OR "
            "(fork_checkpoint_thread_id IS NOT NULL AND fork_checkpoint_thread_id <> '' "
            "AND fork_checkpoint_ns = '' AND fork_checkpoint_ns IS NOT NULL "
            "AND fork_checkpoint_id IS NOT NULL AND fork_checkpoint_id <> '' "
            "AND fork_settings_json IS NOT NULL AND role = 'assistant' AND channel = 'final' "
            "AND agent_instance_id IS NOT NULL AND "
            "(fork_checkpoint_thread_id = session_id OR "
            "fork_checkpoint_thread_id = session_id || ':' || agent_instance_id))",
        )
        if op.get_bind().dialect.name == "postgresql":
            batch.create_foreign_key(
                "session_history_fork_checkpoint_fk",
                "v2_langgraph_checkpoint",
                [
                    "fork_checkpoint_thread_id",
                    "fork_checkpoint_ns",
                    "fork_checkpoint_id",
                ],
                ["thread_id", "checkpoint_ns", "checkpoint_id"],
                ondelete="SET NULL",
            )
        batch.create_index(
            "ix_session_history_fork_checkpoint",
            ["fork_checkpoint_thread_id", "fork_checkpoint_ns", "fork_checkpoint_id"],
            postgresql_where=sa.text("fork_checkpoint_id IS NOT NULL"),
            sqlite_where=sa.text("fork_checkpoint_id IS NOT NULL"),
        )


def downgrade() -> None:
    with op.batch_alter_table("session_history") as batch:
        batch.drop_index("ix_session_history_fork_checkpoint")
        if op.get_bind().dialect.name == "postgresql":
            batch.drop_constraint(
                "session_history_fork_checkpoint_fk", type_="foreignkey"
            )
        batch.drop_constraint("ck_session_history_fork_anchor", type_="check")
        for name in ("thread_id", "ns", "id"):
            batch.drop_column(f"fork_checkpoint_{name}")
        batch.drop_column("fork_settings_json")
