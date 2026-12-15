# SPDX-License-Identifier: Apache-2.0
"""Add the platform-wide home trends and responsible AI visibility settings.

Revision ID: f5e04a172b32
Revises: cd9f29e40d86
"""

import sqlalchemy as sa
from alembic import op

revision = "f5e04a172b32"  # pragma: allowlist secret
down_revision = "cd9f29e40d86"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "platform_ui_settings",
        sa.Column(
            "home_show_trends", sa.Boolean(), nullable=False, server_default=sa.true()
        ),
    )
    op.add_column(
        "platform_ui_settings",
        sa.Column(
            "home_show_responsible_ai",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
    )


def downgrade() -> None:
    op.drop_column("platform_ui_settings", "home_show_responsible_ai")
    op.drop_column("platform_ui_settings", "home_show_trends")
