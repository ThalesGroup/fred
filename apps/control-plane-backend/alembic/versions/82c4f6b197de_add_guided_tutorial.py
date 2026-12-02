"""Persist guided tutorial settings, progress, and account eligibility.

Revision ID: 82c4f6b197de
Revises: b6e47a91c3d0
"""

import sqlalchemy as sa
from alembic import op

revision = "82c4f6b197de"  # pragma: allowlist secret
down_revision = "b6e47a91c3d0"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users_preferences",
        sa.Column("completed_tours", sa.JSON(), nullable=False, server_default="{}"),
    )
    op.add_column(
        "users_preferences",
        sa.Column(
            "announced_discover_tours", sa.JSON(), nullable=False, server_default="[]"
        ),
    )
    op.add_column("users_preferences", sa.Column("onboarding_state", sa.String(8)))
    op.add_column(
        "platform_ui_settings",
        sa.Column(
            "onboarding_tour_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("platform_ui_settings", "onboarding_tour_enabled")
    op.drop_column("users_preferences", "onboarding_state")
    op.drop_column("users_preferences", "announced_discover_tours")
    op.drop_column("users_preferences", "completed_tours")
