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
    op.add_column(
        "platform_ui_settings",
        sa.Column("onboarding_cutover_at", sa.DateTime(timezone=True)),
    )
    op.execute(
        "UPDATE platform_ui_settings SET onboarding_cutover_at = CURRENT_TIMESTAMP"
    )
    op.execute(
        "INSERT INTO platform_ui_settings (id, onboarding_cutover_at, updated_at) "
        "VALUES ('default', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) ON CONFLICT (id) DO NOTHING"
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM platform_ui_settings "
        "WHERE updated_by IS NULL AND updated_at = onboarding_cutover_at "
        "AND default_theme IS NULL AND CAST(hidden_themes AS TEXT) = '[]' "
        "AND onboarding_tour_enabled IS FALSE AND home_layout = 'classic' "
        "AND home_ask_agent_instance_id IS NULL"
    )
    op.drop_column("platform_ui_settings", "onboarding_cutover_at")
    op.drop_column("platform_ui_settings", "onboarding_tour_enabled")
    op.drop_column("users_preferences", "onboarding_state")
    op.drop_column("users_preferences", "completed_tours")
