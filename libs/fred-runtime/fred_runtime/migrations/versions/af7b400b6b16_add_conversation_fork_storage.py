# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Store fork checkpoints, copy receipts and editing versions.

Revision ID: af7b400b6b16
Revises: 2ca6e751bfd3
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "af7b400b6b16"  # pragma: allowlist secret
down_revision = "2ca6e751bfd3"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session_history", sa.Column("fork_checkpoint_id", sa.String(), nullable=True)
    )
    op.add_column(
        "session_history",
        sa.Column("fork_settings_json", sa.JSON().with_variant(JSONB(), "postgresql")),
    )
    op.add_column(
        "session_history", sa.Column("fork_copy_source_session_id", sa.String())
    )
    _install_checkpoint_trigger()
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


def _install_checkpoint_trigger() -> None:
    # Older runtime replicas can overwrite a history row without updating its link.
    if op.get_context().dialect.name == "postgresql":
        op.execute("""
            CREATE FUNCTION clear_stale_fork_checkpoint() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                NEW.fork_checkpoint_id := NULL;
                NEW.fork_settings_json := NULL;
                NEW.fork_copy_source_session_id := NULL;
                RETURN NEW;
            END;
            $$
        """)
        op.execute("""
            CREATE TRIGGER clear_stale_fork_checkpoint
            BEFORE UPDATE OF parts_json, metadata_json, timestamp, team_id, agent_instance_id
            ON session_history FOR EACH ROW
            WHEN (OLD.fork_checkpoint_id IS NOT NULL
                  AND OLD.fork_checkpoint_id = NEW.fork_checkpoint_id
                  AND (OLD.parts_json::text, OLD.metadata_json::text, OLD.timestamp, OLD.team_id, OLD.agent_instance_id)
                      IS DISTINCT FROM
                      (NEW.parts_json::text, NEW.metadata_json::text, NEW.timestamp, NEW.team_id, NEW.agent_instance_id))
            EXECUTE FUNCTION clear_stale_fork_checkpoint()
        """)
    else:
        op.execute("""
            CREATE TRIGGER clear_stale_fork_checkpoint
            AFTER UPDATE OF parts_json, metadata_json, timestamp, team_id, agent_instance_id
            ON session_history FOR EACH ROW
            WHEN OLD.fork_checkpoint_id IS NOT NULL
                 AND OLD.fork_checkpoint_id = NEW.fork_checkpoint_id
                 AND (OLD.parts_json IS NOT NEW.parts_json
                      OR OLD.metadata_json IS NOT NEW.metadata_json
                      OR OLD.timestamp IS NOT NEW.timestamp
                      OR OLD.team_id IS NOT NEW.team_id
                      OR OLD.agent_instance_id IS NOT NEW.agent_instance_id)
            BEGIN
                UPDATE session_history
                SET fork_checkpoint_id = NULL, fork_settings_json = NULL, fork_copy_source_session_id = NULL
                WHERE session_id = NEW.session_id AND user_id = NEW.user_id AND rank = NEW.rank;
            END
        """)


def downgrade() -> None:
    op.drop_table("session_editing_versions")
    if op.get_context().dialect.name == "postgresql":
        op.execute("DROP TRIGGER clear_stale_fork_checkpoint ON session_history")
        op.execute("DROP FUNCTION clear_stale_fork_checkpoint()")
    else:
        op.execute("DROP TRIGGER clear_stale_fork_checkpoint")
    op.drop_column("session_history", "fork_copy_source_session_id")
    op.drop_column("session_history", "fork_settings_json")
    op.drop_column("session_history", "fork_checkpoint_id")
