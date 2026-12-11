"""Keep private capability manifests with the exact reply anchor."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "k7a8b9c0d1e2"  # pragma: allowlist secret
down_revision = "j6f7a8b9c0d1"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session_history",
        sa.Column(
            "fork_capabilities_json",
            JSONB(none_as_null=True).with_variant(sa.JSON(none_as_null=True), "sqlite"),
        ),
    )


def downgrade() -> None:
    op.drop_column("session_history", "fork_capabilities_json")
