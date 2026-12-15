# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Move live Excel workbook requests to conversation-owned immutable specs.

Revision ID: 9c62fb13ae70
Revises: s5p1r2e3a4d5
"""

import hashlib

import sqlalchemy as sa
from alembic import op

revision = "9c62fb13ae70"  # pragma: allowlist secret
down_revision = "s5p1r2e3a4d5"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Keep live requests and replace their payloads with references."""
    op.create_table(
        "cap_spreadsheet_workbook_specs",
        sa.Column("session_id", sa.String(128), primary_key=True),
        sa.Column("sha256", sa.String(64), primary_key=True),
        sa.Column("spec_json", sa.Text(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("retained", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index(
        "ix_cap_spreadsheet_workbook_specs_unretained",
        "cap_spreadsheet_workbook_specs",
        ["session_id"],
        postgresql_where=sa.text("NOT retained"),
        sqlite_where=sa.text("NOT retained"),
    )
    op.add_column("cap_spreadsheet_workbook", sa.Column("spec_sha256", sa.String(64)))
    if op.get_context().dialect.name == "postgresql":
        op.execute("""
            INSERT INTO cap_spreadsheet_workbook_specs (session_id, sha256, spec_json, size)
            SELECT session_id, encode(sha256(convert_to(spec_json, 'UTF8')), 'hex'),
                   spec_json, octet_length(convert_to(spec_json, 'UTF8'))
            FROM cap_spreadsheet_workbook
            ON CONFLICT (session_id, sha256) DO NOTHING
        """)
        op.execute("""
            UPDATE cap_spreadsheet_workbook
            SET spec_sha256 = encode(sha256(convert_to(spec_json, 'UTF8')), 'hex')
        """)
    else:
        _move_sqlite_specs()
    with op.batch_alter_table("cap_spreadsheet_workbook") as batch:
        batch.alter_column("spec_sha256", existing_type=sa.String(64), nullable=False)
        batch.drop_column("spec_json")


def _move_sqlite_specs() -> None:
    """Hash local SQLite requests in Python because SQLite has no SHA-256."""
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT session_id, agent_instance_id, spec_json FROM cap_spreadsheet_workbook"
        )
    ).yield_per(1)
    for session_id, instance_id, spec_json in rows:
        content = spec_json.encode()
        digest = hashlib.sha256(content).hexdigest()
        bind.execute(
            sa.text("""
                INSERT INTO cap_spreadsheet_workbook_specs (session_id, sha256, spec_json, size)
                VALUES (:session_id, :digest, :spec_json, :size)
                ON CONFLICT (session_id, sha256) DO NOTHING
            """),
            {
                "session_id": session_id,
                "digest": digest,
                "spec_json": spec_json,
                "size": len(content),
            },
        )
        bind.execute(
            sa.text("""
                UPDATE cap_spreadsheet_workbook
                SET spec_sha256 = :digest
                WHERE session_id = :session_id AND agent_instance_id = :instance_id
            """),
            {"session_id": session_id, "instance_id": instance_id, "digest": digest},
        )


def downgrade() -> None:
    """Restore live requests to the layout used by older runtimes."""
    op.add_column("cap_spreadsheet_workbook", sa.Column("spec_json", sa.Text()))
    op.execute("""
        UPDATE cap_spreadsheet_workbook AS workbook
        SET spec_json = spec.spec_json
        FROM cap_spreadsheet_workbook_specs AS spec
        WHERE spec.session_id = workbook.session_id
          AND spec.sha256 = workbook.spec_sha256
    """)
    with op.batch_alter_table("cap_spreadsheet_workbook") as batch:
        batch.alter_column("spec_json", existing_type=sa.Text(), nullable=False)
        batch.drop_column("spec_sha256")
    op.drop_table("cap_spreadsheet_workbook_specs")
