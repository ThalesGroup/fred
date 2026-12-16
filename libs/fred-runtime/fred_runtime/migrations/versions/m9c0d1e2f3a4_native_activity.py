"""Conversation-owned activity and anonymous collective daily totals."""

from alembic import op

revision = "m9c0d1e2f3a4"  # pragma: allowlist secret
down_revision = "l8b9c0d1e2f3"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("""
        CREATE TABLE runtime_activity (
            organization_id uuid NOT NULL,
            space_id uuid NOT NULL,
            space_kind text NOT NULL CHECK (space_kind IN ('personal','team','project','organization')),
            conversation_id uuid NOT NULL REFERENCES control_plane.session_metadata(session_id) ON DELETE CASCADE,
            execution_id uuid NOT NULL,
            kind text NOT NULL CHECK (kind IN ('turn','tool','skill')),
            occurrence_id text NOT NULL CHECK (length(occurrence_id) BETWEEN 1 AND 512),
            occurred_at timestamptz NOT NULL,
            user_id text NOT NULL,
            agent_instance_id uuid NOT NULL,
            agent_space_id uuid NOT NULL,
            agent_name text,
            collective_agent boolean NOT NULL,
            delegated boolean NOT NULL,
            earliest_failed_tool_at timestamptz,
            earliest_failed_skill_at timestamptz,
            outcome text NOT NULL CHECK (outcome IN ('succeeded','failed','cancelled','awaiting_human')),
            tool_name text,
            capability_id text,
            skill_id text,
            skill_space_id uuid,
            skill_name text,
            skill_builtin boolean,
            skill_origin text CHECK (skill_origin IN ('user','agent')),
            collective_skill boolean,
            PRIMARY KEY (execution_id, kind, occurrence_id),
            CONSTRAINT runtime_activity_variant CHECK (
                (kind = 'turn' AND occurrence_id = 'turn' AND tool_name IS NULL
                    AND capability_id IS NULL AND skill_id IS NULL)
                OR (kind = 'tool' AND tool_name IS NOT NULL AND skill_id IS NULL)
                OR (kind = 'skill' AND outcome = 'succeeded' AND tool_name IS NULL
                    AND capability_id IS NULL AND skill_id IS NOT NULL
                    AND skill_name IS NOT NULL AND skill_builtin IS NOT NULL
                    AND skill_origin IS NOT NULL AND collective_skill IS NOT NULL
                    AND (skill_builtin OR skill_space_id IS NOT NULL))
            ),
            CONSTRAINT runtime_activity_skill_fields CHECK (
                kind = 'skill' OR (skill_space_id IS NULL AND skill_name IS NULL
                AND skill_builtin IS NULL AND skill_origin IS NULL AND collective_skill IS NULL)
            )
        )
    """)
    op.execute(
        "CREATE INDEX runtime_activity_conversation_idx ON runtime_activity (conversation_id)"
    )
    op.execute(
        "CREATE INDEX runtime_activity_scope_time_idx ON runtime_activity (organization_id, space_id, occurred_at, kind)"
    )
    op.execute(
        "CREATE INDEX runtime_activity_person_time_idx ON runtime_activity (organization_id, user_id, occurred_at, kind)"
    )
    op.execute("""
        CREATE TABLE runtime_activity_daily (
            day date NOT NULL,
            organization_id uuid NOT NULL REFERENCES control_plane.space(id) ON DELETE CASCADE,
            space_id uuid NOT NULL,
            kind text NOT NULL CHECK (kind IN ('turn','tool','skill')),
            agent_instance_id uuid,
            agent_space_id uuid,
            agent_name text,
            delegated boolean NOT NULL,
            tool_name text,
            capability_id text,
            skill_id text,
            skill_space_id uuid,
            skill_name text,
            skill_builtin boolean NOT NULL,
            skill_origin text CHECK (skill_origin IN ('user','agent')),
            earliest_failed_tool_at timestamptz,
            earliest_failed_skill_at timestamptz,
            successes bigint NOT NULL CHECK (successes >= 0),
            failures bigint NOT NULL CHECK (failures >= 0),
            cancelled bigint NOT NULL CHECK (cancelled >= 0),
            awaiting_human bigint NOT NULL CHECK (awaiting_human >= 0),
            CONSTRAINT runtime_activity_daily_dimensions UNIQUE NULLS NOT DISTINCT
                (organization_id, space_id, day, kind, agent_instance_id, agent_space_id,
                 delegated, tool_name, capability_id, skill_id, skill_space_id, skill_builtin, skill_origin),
            CONSTRAINT runtime_activity_daily_agent CHECK (
                (agent_instance_id IS NULL AND agent_space_id IS NULL AND agent_name IS NULL)
                OR (kind = 'turn' AND agent_instance_id IS NOT NULL AND agent_space_id IS NOT NULL)
            ),
            CONSTRAINT runtime_activity_daily_variant CHECK (
                (kind = 'turn' AND tool_name IS NULL AND capability_id IS NULL AND skill_origin IS NULL)
                OR (kind = 'tool' AND tool_name IS NOT NULL AND skill_origin IS NULL AND NOT delegated)
                OR (kind = 'skill' AND tool_name IS NULL AND capability_id IS NULL AND NOT delegated
                    AND skill_origin IS NOT NULL AND failures = 0 AND cancelled = 0 AND awaiting_human = 0)
            ),
            CONSTRAINT runtime_activity_daily_skill CHECK (
                (skill_id IS NULL AND skill_space_id IS NULL AND skill_name IS NULL AND NOT skill_builtin)
                OR (kind = 'skill' AND skill_id IS NOT NULL AND skill_name IS NOT NULL
                    AND ((skill_builtin AND skill_space_id IS NULL) OR (NOT skill_builtin AND skill_space_id IS NOT NULL)))
            )
        )
    """)
    # CP gets only typed analytics projections, never the history/content tables.
    op.execute("""
        CREATE VIEW analytics_activity AS SELECT organization_id, space_id, space_kind,
            conversation_id, execution_id, kind, occurrence_id, occurred_at, user_id,
            agent_instance_id, agent_space_id, agent_name, collective_agent, delegated,
            outcome, earliest_failed_tool_at, earliest_failed_skill_at, tool_name, capability_id, skill_id, skill_space_id, skill_name,
            skill_builtin, skill_origin, collective_skill FROM runtime_activity
    """)
    op.execute("""
        CREATE VIEW analytics_activity_daily AS SELECT day, organization_id, space_id,
            kind, agent_instance_id, agent_space_id, agent_name, delegated, tool_name,
            capability_id, skill_id, skill_space_id, skill_name, skill_builtin,
            skill_origin, earliest_failed_tool_at, earliest_failed_skill_at, successes, failures, cancelled, awaiting_human
            FROM runtime_activity_daily
    """)
    op.execute(
        "GRANT SELECT ON analytics_activity, analytics_activity_daily TO fred_cp"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("DROP VIEW analytics_activity, analytics_activity_daily")
    op.execute("DROP TABLE runtime_activity, runtime_activity_daily")
