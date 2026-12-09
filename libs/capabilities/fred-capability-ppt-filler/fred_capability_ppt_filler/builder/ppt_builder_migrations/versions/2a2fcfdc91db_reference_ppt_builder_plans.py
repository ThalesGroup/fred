# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Store PowerPoint Builder plans once per conversation.

Revision ID: 2a2fcfdc91db
Revises: r9d3f4a5b6c7
"""

from hashlib import sha256

import sqlalchemy as sa
from alembic import op

revision = "2a2fcfdc91db"  # pragma: allowlist secret
down_revision = "r9d3f4a5b6c7"  # pragma: allowlist secret
branch_labels = None
depends_on = None

PLAN = "cap_ppt_builder_deck_plan"
PAYLOAD = "cap_ppt_builder_deck_plan_payloads"


def upgrade() -> None:
    op.create_table(
        PAYLOAD,
        sa.Column("session_id", sa.String(128), primary_key=True),
        sa.Column("sha256", sa.String(64), primary_key=True),
        sa.Column("plan_json", sa.Text(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
    )
    op.add_column(PLAN, sa.Column("plan_sha256", sa.String(64)))
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("""
            UPDATE cap_ppt_builder_deck_plan
            SET plan_sha256 = encode(sha256(convert_to(plan_json, 'UTF8')), 'hex')
        """)
        op.execute("""
            INSERT INTO cap_ppt_builder_deck_plan_payloads (session_id, sha256, plan_json, size)
            SELECT session_id, plan_sha256, plan_json, octet_length(convert_to(plan_json, 'UTF8'))
            FROM cap_ppt_builder_deck_plan
            ON CONFLICT (session_id, sha256) DO NOTHING
        """)
    else:
        for sid, instance, plan in bind.execute(
            sa.text(
                "SELECT session_id, agent_instance_id, plan_json FROM cap_ppt_builder_deck_plan"
            )
        ).yield_per(1):
            content = plan.encode()
            digest = sha256(content).hexdigest()
            bind.execute(
                sa.text("""
                INSERT INTO cap_ppt_builder_deck_plan_payloads (session_id, sha256, plan_json, size)
                VALUES (:sid, :digest, :plan, :size)
                ON CONFLICT (session_id, sha256) DO NOTHING
            """),
                dict(sid=sid, digest=digest, plan=plan, size=len(content)),
            )
            bind.execute(
                sa.text("""
                UPDATE cap_ppt_builder_deck_plan SET plan_sha256 = :digest
                WHERE session_id = :sid AND agent_instance_id = :instance
            """),
                dict(sid=sid, instance=instance, digest=digest),
            )
    with op.batch_alter_table(PLAN) as batch:
        batch.alter_column("plan_sha256", existing_type=sa.String(64), nullable=False)
        batch.drop_column("plan_json")


def downgrade() -> None:
    op.add_column(PLAN, sa.Column("plan_json", sa.Text()))
    op.execute("""
        UPDATE cap_ppt_builder_deck_plan SET plan_json = (
            SELECT payload.plan_json FROM cap_ppt_builder_deck_plan_payloads AS payload
            WHERE payload.session_id = cap_ppt_builder_deck_plan.session_id
              AND payload.sha256 = cap_ppt_builder_deck_plan.plan_sha256
        )
    """)
    with op.batch_alter_table(PLAN) as batch:
        batch.alter_column("plan_json", existing_type=sa.Text(), nullable=False)
        batch.drop_column("plan_sha256")
    op.drop_table(PAYLOAD)
