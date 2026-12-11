# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from alembic import context
from fred_capability_technical_diagram.store import DiagramBase
from fred_core.common import load_postgres_config
from fred_core.sql import make_alembic_env

run_migrations_offline, run_migrations_online = make_alembic_env(
    target_metadata=DiagramBase.metadata,
    get_postgres_config=load_postgres_config,
    version_table="cap_technical_diagram_alembic_version",
)

if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
