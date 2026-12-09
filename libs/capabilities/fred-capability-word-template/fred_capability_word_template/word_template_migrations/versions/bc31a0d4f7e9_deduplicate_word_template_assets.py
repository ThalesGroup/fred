# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Move Word bases and images to conversation-owned immutable assets.

Revision ID: bc31a0d4f7e9
Revises: w7t4d5e6f7a8
"""

import hashlib

import sqlalchemy as sa
from alembic import op

revision = "bc31a0d4f7e9"  # pragma: allowlist secret
down_revision = "w7t4d5e6f7a8"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "cap_word_template_assets",
        sa.Column("session_id", sa.String(128), primary_key=True),
        sa.Column("sha256", sa.String(64), primary_key=True),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("retained", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("cap_word_template_sessions", sa.Column("base_sha256", sa.String(64)))
    op.add_column(
        "cap_word_template_sessions",
        sa.Column(
            "last_image_number",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
    )
    op.execute("""
        UPDATE cap_word_template_sessions SET last_image_number = COALESCE((
            SELECT max(CAST(substr(image_id, 4) AS integer))
            FROM cap_word_template_images
            WHERE cap_word_template_images.session_id = cap_word_template_sessions.session_id
        ), 0)
    """)
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("""
            UPDATE cap_word_template_sessions
            SET base_sha256 = encode(sha256(base_content), 'hex')
            WHERE base_content IS NOT NULL
        """)
        op.execute("""
            INSERT INTO cap_word_template_assets (session_id, sha256, content, size, retained)
            SELECT session_id, base_sha256, base_content, octet_length(base_content), true
            FROM cap_word_template_sessions
            WHERE base_sha256 IS NOT NULL
            ON CONFLICT (session_id, sha256) DO NOTHING
        """)
    else:
        rows = bind.execute(
            sa.text("""
            SELECT session_id, base_content FROM cap_word_template_sessions
            WHERE base_content IS NOT NULL
        """)
        ).yield_per(1)
        for session_id, content in rows:
            digest = hashlib.sha256(content).hexdigest()
            bind.execute(
                sa.text("""
                UPDATE cap_word_template_sessions SET base_sha256 = :digest
                WHERE session_id = :session_id
            """),
                {"digest": digest, "session_id": session_id},
            )
            bind.execute(
                sa.text("""
                    INSERT INTO cap_word_template_assets (session_id, sha256, content, size, retained)
                    VALUES (:session_id, :digest, :content, :size, true)
                ON CONFLICT (session_id, sha256) DO NOTHING
            """),
                {
                    "session_id": session_id,
                    "digest": digest,
                    "content": content,
                    "size": len(content),
                },
            )
    op.execute("""
        INSERT INTO cap_word_template_assets (session_id, sha256, content, size)
        SELECT session_id, sha256, content, size FROM cap_word_template_images
        WHERE true
        ON CONFLICT (session_id, sha256) DO NOTHING
    """)
    op.drop_column("cap_word_template_sessions", "base_content")
    op.drop_column("cap_word_template_images", "content")


def downgrade() -> None:
    op.add_column(
        "cap_word_template_sessions", sa.Column("base_content", sa.LargeBinary())
    )
    op.add_column("cap_word_template_images", sa.Column("content", sa.LargeBinary()))
    op.execute("""
        UPDATE cap_word_template_sessions SET base_content = (
            SELECT content FROM cap_word_template_assets AS asset
            WHERE asset.session_id = cap_word_template_sessions.session_id
            AND asset.sha256 = cap_word_template_sessions.base_sha256
        )
    """)
    op.execute("""
        UPDATE cap_word_template_images SET content = (
            SELECT content FROM cap_word_template_assets AS asset
            WHERE asset.session_id = cap_word_template_images.session_id
            AND asset.sha256 = cap_word_template_images.sha256
        )
    """)
    with op.batch_alter_table("cap_word_template_images") as batch:
        batch.alter_column("content", existing_type=sa.LargeBinary(), nullable=False)
    op.drop_column("cap_word_template_sessions", "base_sha256")
    op.drop_column("cap_word_template_sessions", "last_image_number")
    op.drop_table("cap_word_template_assets")
