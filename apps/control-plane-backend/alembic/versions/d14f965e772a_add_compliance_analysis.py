"""Store the Compliance analysis prompt and latest reports.

Revision ID: d14f965e772a
Revises: eb5a03c8df42
"""

from alembic import op
import sqlalchemy as sa

revision = "d14f965e772a"
down_revision = "eb5a03c8df42"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "compliance_prompt",
        sa.Column("id", sa.String(16), primary_key=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("version", sa.String(64), nullable=False),
        sa.Column("updated_by", sa.String(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 'default'", name="ck_compliance_prompt_singleton"),
    )
    op.create_table(
        "compliance_report",
        sa.Column("kind", sa.String(16), primary_key=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("report", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("compliance_report")
    op.drop_table("compliance_prompt")
