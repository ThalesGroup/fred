# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Store each Word template edit batch as an immutable asset.

Revision ID: 4f7bdce039a1
Revises: bc31a0d4f7e9
"""

from hashlib import sha256

import sqlalchemy as sa
from alembic import op

revision = "4f7bdce039a1"  # pragma: allowlist secret
down_revision = "bc31a0d4f7e9"  # pragma: allowlist secret
branch_labels = None
depends_on = None

BATCHES = "cap_word_template_batches"


def upgrade() -> None:
    op.add_column(BATCHES, sa.Column("operations_sha256", sa.String(64)))
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("""
            UPDATE cap_word_template_batches
            SET operations_sha256 = encode(sha256(convert_to(operations, 'UTF8')), 'hex')
        """)
        op.execute("""
            INSERT INTO cap_word_template_assets (session_id, sha256, content, size, retained)
            SELECT DISTINCT session_id, operations_sha256, convert_to(operations, 'UTF8'),
                octet_length(convert_to(operations, 'UTF8')), true
            FROM cap_word_template_batches
            ON CONFLICT (session_id, sha256) DO UPDATE SET retained = true
        """)
    else:
        for sid, seq, operations in bind.execute(
            sa.text("SELECT session_id, seq, operations FROM cap_word_template_batches")
        ).yield_per(1):
            content = operations.encode()
            digest = sha256(content).hexdigest()
            bind.execute(
                sa.text("""
                INSERT INTO cap_word_template_assets (session_id, sha256, content, size, retained)
                VALUES (:sid, :digest, :content, :size, true)
                ON CONFLICT (session_id, sha256) DO UPDATE SET retained = true
            """),
                dict(sid=sid, digest=digest, content=content, size=len(content)),
            )
            bind.execute(
                sa.text("""
                UPDATE cap_word_template_batches SET operations_sha256 = :digest
                WHERE session_id = :sid AND seq = :seq
            """),
                dict(sid=sid, seq=seq, digest=digest),
            )
    with op.batch_alter_table(BATCHES) as batch:
        batch.alter_column(
            "operations_sha256", existing_type=sa.String(64), nullable=False
        )
        batch.drop_column("operations")


def downgrade() -> None:
    op.add_column(BATCHES, sa.Column("operations", sa.Text()))
    batches = sa.table(
        BATCHES,
        sa.column("session_id"),
        sa.column("operations_sha256"),
        sa.column("operations"),
    )
    assets = sa.table(
        "cap_word_template_assets",
        sa.column("session_id"),
        sa.column("sha256"),
        sa.column("content"),
    )
    content = (
        sa.func.convert_from(assets.c.content, "UTF8")
        if op.get_bind().dialect.name == "postgresql"
        else assets.c.content.cast(sa.Text())
    )
    op.execute(
        batches.update().values(
            operations=sa.select(content)
            .where(
                assets.c.session_id == batches.c.session_id,
                assets.c.sha256 == batches.c.operations_sha256,
            )
            .scalar_subquery()
        )
    )
    op.execute("""
        DELETE FROM cap_word_template_assets AS asset WHERE EXISTS (
            SELECT 1 FROM cap_word_template_batches AS batch
            WHERE batch.session_id = asset.session_id
              AND batch.operations_sha256 = asset.sha256
        )
        AND NOT EXISTS (
            SELECT 1 FROM cap_word_template_sessions AS base
            WHERE base.session_id = asset.session_id AND base.base_sha256 = asset.sha256
        )
        AND NOT EXISTS (
            SELECT 1 FROM cap_word_template_images AS image
            WHERE image.session_id = asset.session_id AND image.sha256 = asset.sha256
        )
    """)
    with op.batch_alter_table(BATCHES) as batch:
        batch.alter_column("operations", existing_type=sa.Text(), nullable=False)
        batch.drop_column("operations_sha256")
