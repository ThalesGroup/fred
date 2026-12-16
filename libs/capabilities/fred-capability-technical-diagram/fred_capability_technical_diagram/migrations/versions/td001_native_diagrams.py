# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Fresh native conversation-owned diagrams and immutable revisions."""

import sqlalchemy as sa
from alembic import op

revision = "td001_native_diagrams"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    postgres = op.get_bind().dialect.name == "postgresql"
    head_constraints = (
        []
        if postgres
        else [
            sa.ForeignKeyConstraint(
                ["session_id", "diagram_id", "revision_id"],
                [
                    "cap_technical_diagram_revision.session_id",
                    "cap_technical_diagram_revision.diagram_id",
                    "cap_technical_diagram_revision.revision_id",
                ],
                name="technical_diagram_published_head_fk",
                deferrable=True,
                initially="DEFERRED",
                use_alter=True,
            )
        ]
    )
    op.create_table(
        "cap_technical_diagram_head",
        sa.Column("session_id", sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column("diagram_id", sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column("revision_id", sa.String(64)),
        *head_constraints,
    )
    op.create_table(
        "cap_technical_diagram_revision",
        sa.Column("session_id", sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column("diagram_id", sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column("revision_id", sa.String(64), primary_key=True),
        sa.Column("base_revision_id", sa.String(64)),
        sa.Column("seq", sa.Integer, nullable=False),
        sa.Column("exchange_id", sa.String(128)),
        sa.Column("tool_call_id", sa.String(256)),
        sa.Column("published", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("title", sa.String(100), nullable=False),
        sa.Column("graph_json", sa.Text, nullable=False),
        sa.Column("xml", sa.LargeBinary, nullable=False),
        sa.ForeignKeyConstraint(
            ["session_id", "diagram_id"],
            [
                "cap_technical_diagram_head.session_id",
                "cap_technical_diagram_head.diagram_id",
            ],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["session_id", "diagram_id", "base_revision_id"],
            [
                "cap_technical_diagram_revision.session_id",
                "cap_technical_diagram_revision.diagram_id",
                "cap_technical_diagram_revision.revision_id",
            ],
        ),
        sa.UniqueConstraint(
            "session_id",
            "exchange_id",
            "tool_call_id",
            name="technical_diagram_tool_receipt",
        ),
        sa.UniqueConstraint(
            "session_id", "diagram_id", "seq", name="technical_diagram_revision_order"
        ),
        sa.CheckConstraint("seq > 0", name="technical_diagram_positive_seq"),
        sa.CheckConstraint(
            "(exchange_id IS NULL) = (tool_call_id IS NULL)",
            name="technical_diagram_complete_receipt",
        ),
        sa.CheckConstraint(
            "published OR exchange_id IS NOT NULL",
            name="technical_diagram_draft_receipt",
        ),
    )
    if not postgres:
        return
    op.execute("""
        ALTER TABLE cap_technical_diagram_head ADD CONSTRAINT technical_diagram_conversation_fk
        FOREIGN KEY (session_id) REFERENCES control_plane.session_metadata(session_id) ON DELETE CASCADE
    """)
    op.execute("""
        ALTER TABLE cap_technical_diagram_revision
        ADD CHECK (revision_id ~ '^[0-9a-f]{64}$'),
        ADD CHECK (octet_length(graph_json) + octet_length(xml) <= 524288)
    """)
    op.execute("""
        ALTER TABLE cap_technical_diagram_head ADD CONSTRAINT technical_diagram_published_head_fk
        FOREIGN KEY (session_id, diagram_id, revision_id) REFERENCES cap_technical_diagram_revision
        DEFERRABLE INITIALLY DEFERRED
    """)
    op.execute("""
        CREATE FUNCTION technical_diagram_immutable_revision() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF (to_jsonb(NEW) - 'published') IS DISTINCT FROM (to_jsonb(OLD) - 'published')
               OR (OLD.published AND NOT NEW.published) THEN
                RAISE EXCEPTION 'Diagram revisions are immutable';
            END IF;
            RETURN NEW;
        END $$
    """)
    op.execute("""
        CREATE TRIGGER technical_diagram_immutable_revision BEFORE UPDATE ON cap_technical_diagram_revision
        FOR EACH ROW EXECUTE FUNCTION technical_diagram_immutable_revision()
    """)
    op.execute("""
        CREATE FUNCTION technical_diagram_published_head() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.revision_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM cap_technical_diagram_revision
                WHERE session_id = NEW.session_id AND diagram_id = NEW.diagram_id
                AND revision_id = NEW.revision_id AND published
            ) THEN
                RAISE EXCEPTION 'Diagram heads must reference published revisions';
            END IF;
            RETURN NEW;
        END $$
    """)
    op.execute("""
        CREATE CONSTRAINT TRIGGER technical_diagram_published_head
        AFTER INSERT OR UPDATE ON cap_technical_diagram_head DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION technical_diagram_published_head()
    """)


def downgrade() -> None:
    postgres = op.get_bind().dialect.name == "postgresql"
    if postgres:
        op.drop_constraint(
            "technical_diagram_published_head_fk",
            "cap_technical_diagram_head",
            type_="foreignkey",
        )
    op.drop_table("cap_technical_diagram_revision")
    op.drop_table("cap_technical_diagram_head")
    if postgres:
        op.execute("DROP FUNCTION technical_diagram_immutable_revision()")
        op.execute("DROP FUNCTION technical_diagram_published_head()")
