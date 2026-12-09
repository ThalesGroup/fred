# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Create conversation diagram heads and immutable revisions."""

import sqlalchemy as sa
from alembic import op

revision = "7f657fd0cd6b"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "cap_technical_diagram_head",
        sa.Column("session_id", sa.String(128), primary_key=True),
        sa.Column("diagram_id", sa.String(36), primary_key=True),
        sa.Column("exchange_id", sa.String(128), primary_key=True),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("agent_instance_id", sa.String(128), nullable=False),
        sa.Column("revision_id", sa.String(64), nullable=False),
        sa.Column("base_revision_id", sa.String(64)),
        sa.Column("title", sa.String(100), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_cap_technical_diagram_head_scope",
        "cap_technical_diagram_head",
        ["session_id", "exchange_id", "diagram_id"],
    )
    op.create_table(
        "cap_technical_diagram_revision",
        sa.Column("session_id", sa.String(128), primary_key=True),
        sa.Column("diagram_id", sa.String(36), primary_key=True),
        sa.Column("revision_id", sa.String(64), primary_key=True),
        sa.Column("graph_json", sa.Text(), nullable=False),
        sa.Column("xml", sa.LargeBinary(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("retained", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index(
        "ix_cap_technical_diagram_revision_draft",
        "cap_technical_diagram_revision",
        ["session_id", "retained"],
    )


def downgrade() -> None:
    op.drop_table("cap_technical_diagram_revision")
    op.drop_table("cap_technical_diagram_head")
