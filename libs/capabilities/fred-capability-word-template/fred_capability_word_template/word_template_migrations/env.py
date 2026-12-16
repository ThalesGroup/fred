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

"""Alembic env for the word_template capability's OWN migration tree
(AGENT-CAPABILITY-RFC §7.1).

Self-contained: its metadata is only this capability's tables, and its
history is versioned under `cap_word_template_alembic_version` - never
rebased against fred-runtime's tree or another capability's.
`python -m fred_runtime migrate` runs it after fred-runtime's own tree.
"""

from __future__ import annotations

import functools

from alembic import context
from fred_capability_word_template.preparation import WordTemplatePreparation
from fred_core.common import load_postgres_config
from fred_core.sql import make_alembic_env
from fred_core.sql.alembic_env import _build_url
from sqlalchemy import Column, Computed, ForeignKey, Index, MetaData, Table, Uuid

# One configuration read per migration run, however often Alembic needs the URL.
_postgres_config = functools.cache(load_postgres_config)

_metadata = MetaData()
for table in WordTemplatePreparation.metadata.tables.values():
    table.to_metadata(_metadata)
if _build_url(_postgres_config).startswith("postgresql"):
    Table(
        "session_metadata",
        _metadata,
        Column("session_id", Uuid, primary_key=True),
        schema="control_plane",
    )
    for suffix in ("sessions", "batches", "snapshots", "images", "analyses"):
        _table = _metadata.tables[f"cap_word_template_{suffix}"]
        _source = (
            "split_part(template_key, ':', 1)" if suffix == "analyses" else "session_id"
        )
        _table.append_column(
            Column(
                "conversation_id",
                Uuid,
                Computed(f"{_source}::uuid", persisted=True),
                ForeignKey(
                    "control_plane.session_metadata.session_id",
                    ondelete="CASCADE",
                    name=f"{_table.name}_conversation_fk",
                ),
                nullable=False,
            )
        )
        Index(f"{_table.name}_conversation_idx", _table.c.conversation_id)

run_migrations_offline, run_migrations_online = make_alembic_env(
    target_metadata=_metadata,
    get_postgres_config=_postgres_config,
    version_table="cap_word_template_alembic_version",
    owned_tables=list(WordTemplatePreparation.metadata.tables),
)

if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
