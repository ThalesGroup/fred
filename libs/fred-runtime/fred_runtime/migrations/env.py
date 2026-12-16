# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

import functools
from typing import cast

from alembic import context
from fred_core.history.history_models import (
    SessionHistoryRow,
    SessionTraceIncidentRow,
)
from fred_core.sql import make_alembic_env
from fred_core.sql.alembic_env import _build_url
from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Computed,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    MetaData,
    Table,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.ext.asyncio import create_async_engine

from fred_runtime.app.config_loader import load_agent_pod_config
from fred_runtime.app.web_research_activity import (
    WebResearchActivityRow,
)
from fred_runtime.app.web_research_settings import WebResearchSettingsRow
from fred_runtime.migrations import configure_migration_logging
from fred_runtime.runtime_support.active_turn import ACTIVE_TURN

# Alembic Config object — provides access to values in alembic.ini.
config = context.config

# Run through the alembic CLI, not the `migrate` command that already configured it.
if config.config_file_name is not None:
    configure_migration_logging()

# Build a MetaData scoped to only the tables fred-runtime owns.
# SessionHistoryRow shares Base with other backends (users, session, teammetadata),
# so we must not pass Base.metadata directly — that would make alembic check
# report drift for tables managed by control-plane-backend.
_runtime_metadata = MetaData()
ACTIVE_TURN.to_metadata(_runtime_metadata)
cast(Table, SessionHistoryRow.__table__).to_metadata(_runtime_metadata)
cast(Table, SessionTraceIncidentRow.__table__).to_metadata(_runtime_metadata)
cast(Table, WebResearchActivityRow.__table__).to_metadata(_runtime_metadata)
cast(Table, WebResearchSettingsRow.__table__).to_metadata(_runtime_metadata)


# One configuration read per migration run, however often Alembic needs the URL.
@functools.cache
def _postgres_config():
    return load_agent_pod_config().storage.postgres


if _build_url(_postgres_config).startswith("postgresql"):
    from fred_runtime.runtime_support.session_fence import _fences, _writes
    from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer

    # Metadata construction never connects. PostgreSQL checkpoint DDL now belongs
    # to this Alembic tree; SQLite still initializes its standalone tables.
    checkpoint = FredSqlCheckpointer(create_async_engine("postgresql+asyncpg://"))
    for table in checkpoint._metadata.tables.values():
        table.to_metadata(_runtime_metadata)
    Table(
        "session_metadata",
        _runtime_metadata,
        Column("session_id", Uuid, primary_key=True),
        schema="control_plane",
    )
    Table(
        "space",
        _runtime_metadata,
        Column("id", Uuid, primary_key=True),
        schema="control_plane",
    )
    activity = Table(
        "runtime_activity",
        _runtime_metadata,
        Column("organization_id", Uuid, nullable=False),
        Column("space_id", Uuid, nullable=False),
        Column("space_kind", Text, nullable=False),
        Column(
            "conversation_id",
            Uuid,
            ForeignKey("control_plane.session_metadata.session_id", ondelete="CASCADE"),
            nullable=False,
        ),
        Column("execution_id", Uuid, primary_key=True),
        Column("kind", Text, primary_key=True),
        Column("occurrence_id", Text, primary_key=True),
        Column("occurred_at", DateTime(timezone=True), nullable=False),
        Column("user_id", Text, nullable=False),
        Column("agent_instance_id", Uuid, nullable=False),
        Column("agent_space_id", Uuid, nullable=False),
        Column("agent_name", Text),
        Column("collective_agent", Boolean, nullable=False),
        Column("delegated", Boolean, nullable=False),
        Column("outcome", Text, nullable=False),
        Column("earliest_failed_tool_at", DateTime(timezone=True)),
        Column("earliest_failed_skill_at", DateTime(timezone=True)),
        Column("tool_name", Text),
        Column("capability_id", Text),
        Column("skill_id", Text),
        Column("skill_space_id", Uuid),
        Column("skill_name", Text),
        Column("skill_builtin", Boolean),
        Column("skill_origin", Text),
        Column("collective_skill", Boolean),
    )
    Index("runtime_activity_conversation_idx", activity.c.conversation_id)
    Index(
        "runtime_activity_scope_time_idx",
        activity.c.organization_id,
        activity.c.space_id,
        activity.c.occurred_at,
        activity.c.kind,
    )
    Index(
        "runtime_activity_person_time_idx",
        activity.c.organization_id,
        activity.c.user_id,
        activity.c.occurred_at,
        activity.c.kind,
    )
    Table(
        "runtime_activity_daily",
        _runtime_metadata,
        Column("day", Date, nullable=False),
        Column(
            "organization_id",
            Uuid,
            ForeignKey("control_plane.space.id", ondelete="CASCADE"),
            nullable=False,
        ),
        Column("space_id", Uuid, nullable=False),
        Column("kind", Text, nullable=False),
        Column("agent_instance_id", Uuid),
        Column("agent_space_id", Uuid),
        Column("agent_name", Text),
        Column("delegated", Boolean, nullable=False),
        Column("tool_name", Text),
        Column("capability_id", Text),
        Column("skill_id", Text),
        Column("skill_space_id", Uuid),
        Column("skill_name", Text),
        Column("skill_builtin", Boolean, nullable=False),
        Column("skill_origin", Text),
        Column("earliest_failed_tool_at", DateTime(timezone=True)),
        Column("earliest_failed_skill_at", DateTime(timezone=True)),
        Column("successes", BigInteger, nullable=False),
        Column("failures", BigInteger, nullable=False),
        Column("cancelled", BigInteger, nullable=False),
        Column("awaiting_human", BigInteger, nullable=False),
        UniqueConstraint(
            "organization_id",
            "space_id",
            "day",
            "kind",
            "agent_instance_id",
            "agent_space_id",
            "delegated",
            "tool_name",
            "capability_id",
            "skill_id",
            "skill_space_id",
            "skill_builtin",
            "skill_origin",
            name="runtime_activity_daily_dimensions",
            postgresql_nulls_not_distinct=True,
        ),
    )
    for name in (
        "session_history",
        "session_trace_incidents",
        *checkpoint._metadata.tables,
    ):
        table = _runtime_metadata.tables[name]
        source = (
            "split_part(thread_id, ':', 1)" if name.startswith("v2_") else "session_id"
        )
        table.append_column(
            Column(
                "conversation_id",
                Uuid,
                Computed(f"{source}::uuid", persisted=True),
                ForeignKey(
                    "control_plane.session_metadata.session_id",
                    ondelete="CASCADE",
                    name=f"{name}_conversation_fk",
                ),
                nullable=False,
            )
        )
        Index(f"{name}_conversation_idx", table.c.conversation_id)
    _runtime_metadata.tables["session_active_turn"].c.session_id.append_foreign_key(
        ForeignKey(
            "control_plane.session_metadata.session_id",
            ondelete="CASCADE",
            name="session_active_turn_root_fk",
        )
    )
    _runtime_metadata.tables["session_history"].append_constraint(
        ForeignKeyConstraint(
            ["fork_checkpoint_thread_id", "fork_checkpoint_ns", "fork_checkpoint_id"],
            [
                f"v2_langgraph_checkpoint.{key}"
                for key in ("thread_id", "checkpoint_ns", "checkpoint_id")
            ],
            name="session_history_fork_checkpoint_fk",
            ondelete="SET NULL",
        )
    )
    _fences.to_metadata(_runtime_metadata)
    _writes.to_metadata(_runtime_metadata)

run_migrations_offline, run_migrations_online = make_alembic_env(
    target_metadata=_runtime_metadata,
    get_postgres_config=_postgres_config,
    version_table="alembic_version_runtime",
    owned_tables=[
        table.name
        for table in _runtime_metadata.tables.values()
        if table.schema is None
    ],
)

if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
