"""Keep bounded warnings with the private, independently replayable fork receipt."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "l8b9c0d1e2f3"  # pragma: allowlist secret
down_revision = "k7a8b9c0d1e2"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session_history",
        sa.Column(
            "fork_copy_warnings_json",
            JSONB(none_as_null=True).with_variant(sa.JSON(none_as_null=True), "sqlite"),
        ),
    )
    if op.get_bind().dialect.name == "postgresql":
        op.create_check_constraint(
            "ck_session_history_fork_warnings",
            "session_history",
            "fork_copy_warnings_json IS NULL OR ("
            "jsonb_typeof(fork_copy_warnings_json) = 'array' AND "
            "jsonb_array_length(fork_copy_warnings_json) <= 20 AND "
            "NOT jsonb_path_exists(fork_copy_warnings_json, "
            '\'$[*] ? (@.type() != "string" || @ like_regex "^$|.{255}.." flag "s")\'))',
        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.drop_constraint("ck_session_history_fork_warnings", "session_history")
    op.drop_column("session_history", "fork_copy_warnings_json")
