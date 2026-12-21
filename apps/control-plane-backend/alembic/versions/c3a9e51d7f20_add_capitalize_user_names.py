# SPDX-License-Identifier: Apache-2.0
"""Add the platform switch that formats OIDC user names.

Revision ID: c3a9e51d7f20
Revises: eb5a03c8df42
"""

import sqlalchemy as sa
from alembic import op

revision = "c3a9e51d7f20"  # pragma: allowlist secret
down_revision = "eb5a03c8df42"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "platform_ui_settings",
        sa.Column(
            "capitalize_user_names",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("platform_ui_settings", "capitalize_user_names")
