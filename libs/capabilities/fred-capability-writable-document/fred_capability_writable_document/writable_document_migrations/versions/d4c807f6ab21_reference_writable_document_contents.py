# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Store writable document content once per conversation.

Revision ID: d4c807f6ab21
Revises: w1r2i3t4a5b6
"""

from hashlib import sha256

import sqlalchemy as sa
from alembic import op

revision = "d4c807f6ab21"  # pragma: allowlist secret
down_revision = "w1r2i3t4a5b6"  # pragma: allowlist secret
branch_labels = None
depends_on = None

DOCS = "cap_writable_document_docs"
PAYLOAD = "cap_writable_document_contents"


def upgrade() -> None:
    op.create_table(
        PAYLOAD,
        sa.Column("session_id", sa.String(128), primary_key=True),
        sa.Column("sha256", sa.String(64), primary_key=True),
        sa.Column("content_md", sa.Text(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("retained", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index(
        "ix_cap_writable_document_contents_unretained",
        PAYLOAD,
        ["session_id"],
        postgresql_where=sa.text("NOT retained"),
        sqlite_where=sa.text("NOT retained"),
    )
    op.add_column(DOCS, sa.Column("content_sha256", sa.String(64)))
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("""
            UPDATE cap_writable_document_docs
            SET content_sha256 = encode(sha256(convert_to(content_md, 'UTF8')), 'hex')
        """)
        op.execute("""
            INSERT INTO cap_writable_document_contents (session_id, sha256, content_md, size)
            SELECT session_id, content_sha256, content_md, octet_length(convert_to(content_md, 'UTF8'))
            FROM cap_writable_document_docs
            ON CONFLICT (session_id, sha256) DO NOTHING
        """)
    else:
        for sid, doc_id, markdown in bind.execute(
            sa.text(
                "SELECT session_id, document_id, content_md FROM cap_writable_document_docs"
            )
        ).yield_per(1):
            content = markdown.encode()
            digest = sha256(content).hexdigest()
            bind.execute(
                sa.text("""
                INSERT INTO cap_writable_document_contents (session_id, sha256, content_md, size)
                VALUES (:sid, :digest, :markdown, :size)
                ON CONFLICT (session_id, sha256) DO NOTHING
            """),
                dict(sid=sid, digest=digest, markdown=markdown, size=len(content)),
            )
            bind.execute(
                sa.text("""
                UPDATE cap_writable_document_docs SET content_sha256 = :digest
                WHERE session_id = :sid AND document_id = :doc_id
            """),
                dict(sid=sid, doc_id=doc_id, digest=digest),
            )
    with op.batch_alter_table(DOCS) as batch:
        batch.alter_column(
            "content_sha256", existing_type=sa.String(64), nullable=False
        )
        batch.drop_column("content_md")


def downgrade() -> None:
    op.add_column(DOCS, sa.Column("content_md", sa.Text()))
    op.execute("""
        UPDATE cap_writable_document_docs SET content_md = (
            SELECT payload.content_md FROM cap_writable_document_contents AS payload
            WHERE payload.session_id = cap_writable_document_docs.session_id
              AND payload.sha256 = cap_writable_document_docs.content_sha256
        )
    """)
    with op.batch_alter_table(DOCS) as batch:
        batch.alter_column("content_md", existing_type=sa.Text(), nullable=False)
        batch.drop_column("content_sha256")
    op.drop_table(PAYLOAD)
