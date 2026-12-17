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

import fnmatch
import sqlite3
from pathlib import Path

import fred_runtime
import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from fred_runtime import migrations
from fred_runtime.__main__ import main
from fred_runtime.migrations import RUNTIME_ALEMBIC_DIR, upgrade_sqlite_database


def test_runtime_migration_tree_is_packaged_and_linear() -> None:
    """Verify discovery uses the package tree and preserves its revision chain."""
    package_dir = Path(fred_runtime.__file__).resolve().parent
    project_dir = Path(__file__).resolve().parents[1]
    assert RUNTIME_ALEMBIC_DIR == package_dir / "migrations"
    assert RUNTIME_ALEMBIC_DIR.is_dir()
    assert (RUNTIME_ALEMBIC_DIR / "env.py").is_file()
    assert (RUNTIME_ALEMBIC_DIR / "script.py.mako").is_file()
    assert {path.name for path in (RUNTIME_ALEMBIC_DIR / "versions").glob("*.py")} == {
        "__init__.py",
        "a1e2f3c4d5b6_create_session_history.py",  # pragma: allowlist secret
        "b2f3a4e5c6d7_add_exchange_id.py",  # pragma: allowlist secret
        "c3d4b5a6f7e8_add_team_and_instance.py",  # pragma: allowlist secret
        "e5f6a7b8c9d0_web_research_activity.py",  # pragma: allowlist secret
        "f6a7b8c9d0e1_shared_turn_steering.py",  # pragma: allowlist secret
        "a7b8c9d0e1f2_in_thread_steering.py",  # pragma: allowlist secret
        "b34a0d59ef71_add_session_trace_incidents.py",  # pragma: allowlist secret
        "2ca6e751bfd3_trace_content_policy_receipts.py",  # pragma: allowlist secret
        "d37ac41af81b_managed_session_write_fence.py",  # pragma: allowlist secret
        "d4e5c6b7a8f9_drop_demo_echo_tables.py",  # pragma: allowlist secret
        "55f2646c3d14_web_research_settings.py",  # pragma: allowlist secret
        "af7b400b6b16_add_conversation_fork_storage.py",  # pragma: allowlist secret
        "91d2e70fa9c4_mcp_oauth_credentials.py",  # pragma: allowlist secret
        "68dd2b5734ac_context_compaction_notice.py",  # pragma: allowlist secret
    }

    config = Config()
    config.set_main_option("script_location", str(RUNTIME_ALEMBIC_DIR))
    revisions = list(ScriptDirectory.from_config(config).walk_revisions(base="base"))

    assert [(revision.revision, revision.down_revision) for revision in revisions] == [
        ("68dd2b5734ac", "91d2e70fa9c4"),  # pragma: allowlist secret
        ("91d2e70fa9c4", "af7b400b6b16"),  # pragma: allowlist secret
        ("af7b400b6b16", "2ca6e751bfd3"),  # pragma: allowlist secret
        ("2ca6e751bfd3", "55f2646c3d14"),  # pragma: allowlist secret
        ("55f2646c3d14", "d37ac41af81b"),  # pragma: allowlist secret
        ("d37ac41af81b", "b34a0d59ef71"),  # pragma: allowlist secret
        ("b34a0d59ef71", "a7b8c9d0e1f2"),  # pragma: allowlist secret
        ("a7b8c9d0e1f2", "f6a7b8c9d0e1"),  # pragma: allowlist secret
        ("f6a7b8c9d0e1", "e5f6a7b8c9d0"),  # pragma: allowlist secret
        ("e5f6a7b8c9d0", "d4e5c6b7a8f9"),  # pragma: allowlist secret
        ("d4e5c6b7a8f9", "c3d4b5a6f7e8"),  # pragma: allowlist secret
        ("c3d4b5a6f7e8", "b2f3a4e5c6d7"),  # pragma: allowlist secret
        ("b2f3a4e5c6d7", "a1e2f3c4d5b6"),  # pragma: allowlist secret
        ("a1e2f3c4d5b6", None),  # pragma: allowlist secret
    ]
    assert not (project_dir / "alembic").exists()


def test_upgrade_sqlite_database_applies_packaged_migrations(tmp_path: Path) -> None:
    """Run the packaged tree against SQLite and verify its schema reaches head."""
    database_path = tmp_path / "runtime.db"

    upgrade_sqlite_database(database_path)

    with sqlite3.connect(database_path) as connection:
        columns = {
            row[1] for row in connection.execute("PRAGMA table_info(session_history)")
        }
        assert connection.execute(
            "PRAGMA table_info(runtime_web_research_activity)"
        ).fetchall()
        receipt_columns = {
            row[1]
            for row in connection.execute("PRAGMA table_info(session_trace_incidents)")
        }
        assert "content_policy_blocked" in receipt_columns
        assert connection.execute(
            "PRAGMA table_info(managed_session_write_fence)"
        ).fetchall()
        assert connection.execute(
            "PRAGMA table_info(session_editing_versions)"
        ).fetchall()
        assert connection.execute("PRAGMA table_info(runtime_mcp_oauth)").fetchall()
        assert not connection.execute(
            "PRAGMA table_info(runtime_turn_steering)"
        ).fetchall()
        revision = connection.execute(
            "SELECT version_num FROM alembic_version_runtime"
        ).fetchone()

    assert columns == {
        "session_id",
        "user_id",
        "rank",
        "timestamp",
        "role",
        "channel",
        "parts_json",
        "metadata_json",
        "exchange_id",
        "team_id",
        "agent_instance_id",
        "message_id",
        "delivery_state",
        "fork_checkpoint_id",
        "fork_settings_json",
        "fork_copy_source_session_id",
        "context_compacted_after",
    }
    assert revision == ("68dd2b5734ac",)  # pragma: allowlist secret


def test_upgrade_drops_old_pending_mailbox_entries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "runtime-with-pending.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    config = Config()
    config.set_main_option("script_location", str(RUNTIME_ALEMBIC_DIR))
    command.upgrade(config, "f6a7b8c9d0e1")  # pragma: allowlist secret
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            "INSERT INTO session_history (session_id, user_id, rank, timestamp, "
            "role, channel, exchange_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
            ("s", "user", 1, "2026-11-07", "assistant", "final", "old-exchange"),
        )
        connection.execute(
            "INSERT INTO runtime_turn_steering "
            "(session_id, turn_id, agent_instance_id, user_id, team_id, state, pending, seen, expires_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                "s",
                "turn",
                "agent",
                "user",
                "team",
                "running",
                '[{"id":"m","text":"old"}]',
                "[]",
                "2026-11-07",
            ),
        )
    command.upgrade(config, "head")
    with sqlite3.connect(database_path) as connection:
        assert not connection.execute(
            "PRAGMA table_info(runtime_turn_steering)"
        ).fetchall()
        assert {
            row[1] for row in connection.execute("PRAGMA table_info(session_history)")
        } >= {"message_id", "delivery_state"}
        assert connection.execute(
            "SELECT exchange_id, fork_checkpoint_id FROM session_history"
        ).fetchone() == ("old-exchange", None)
        connection.execute("UPDATE session_history SET fork_checkpoint_id = 'link'")
        connection.execute(
            "UPDATE session_history SET timestamp = '2026-11-08' WHERE rank = 1"
        )
        assert connection.execute(
            "SELECT fork_checkpoint_id FROM session_history WHERE rank = 1"
        ).fetchone() == (None,)

    previous_revision = "f6a7b8c9d0e1"  # pragma: allowlist secret
    migrations.downgrade_migration_tree("runtime", previous_revision)
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("PRAGMA table_info(runtime_turn_steering)").fetchall()
        assert connection.execute(
            "SELECT COUNT(*) FROM runtime_turn_steering"
        ).fetchone() == (0,)
        assert "delivery_state" not in {
            row[1] for row in connection.execute("PRAGMA table_info(session_history)")
        }


def test_downgrade_selects_only_one_tree(monkeypatch: pytest.MonkeyPatch) -> None:
    class Registry:
        def discover(self) -> None:
            pass

        def migration_locations(self) -> tuple[tuple[str, str], ...]:
            return (("alpha", "/alpha"), ("beta", "/beta"))

    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(migrations, "CapabilityRegistry", Registry)
    monkeypatch.setattr(
        migrations,
        "_downgrade",
        lambda location, *, label, revision: calls.append((location, revision)),
    )

    assert migrations.downgrade_migration_tree("capability:beta", "base") == "beta"
    assert calls == [("/beta", "base")]
    target_revision = "e5f6a7b8c9d0"  # pragma: allowlist secret
    assert (
        migrations.downgrade_migration_tree("runtime", target_revision)
        == "fred-runtime"
    )
    assert calls == [("/beta", "base"), (str(RUNTIME_ALEMBIC_DIR), target_revision)]


def test_downgrade_rejects_unknown_tree_without_running_alembic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Registry:
        def discover(self) -> None:
            pass

        def migration_locations(self) -> tuple[tuple[str, str], ...]:
            return (("alpha", "/alpha"), ("beta", "/beta"))

    calls: list[str] = []

    monkeypatch.setattr(migrations, "CapabilityRegistry", Registry)
    monkeypatch.setattr(
        migrations,
        "_downgrade",
        lambda location, *, label, revision: calls.append(location),
    )

    for tree in ("", "alpha", "capability:", "capability:missing"):
        with pytest.raises(ValueError):
            migrations.downgrade_migration_tree(tree, "base")

    assert calls == []


def test_downgrade_propagates_alembic_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail(_location: str, *, label: str, revision: str) -> None:
        raise RuntimeError("downgrade failed")

    monkeypatch.setattr(migrations, "_downgrade", fail)
    with pytest.raises(RuntimeError, match="downgrade failed"):
        migrations.downgrade_migration_tree("runtime", "base")


def test_downgrade_cli_requires_explicit_target(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(
        migrations,
        "downgrade_migration_tree",
        lambda tree, revision: calls.append((tree, revision)) or "fred-runtime",
    )

    for argv in (
        ["downgrade"],
        ["downgrade", "runtime"],
    ):
        with pytest.raises(SystemExit) as error:
            main(argv)
        assert error.value.code == 2
    assert calls == []

    target_revision = "e5f6a7b8c9d0"  # pragma: allowlist secret
    assert main(["downgrade", "runtime", target_revision]) == 0
    assert main(["downgrade", "capability:ppt_builder", "base"]) == 0
    assert calls == [("runtime", target_revision), ("capability:ppt_builder", "base")]
    assert "downgraded: fred-runtime" in capsys.readouterr().out


def test_downgrade_cli_reports_unknown_tree(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def reject(_tree: str, _revision: str) -> str:
        raise migrations.MigrationTreeSelectionError("unknown tree")

    monkeypatch.setattr(migrations, "downgrade_migration_tree", reject)

    assert main(["downgrade", "capability:missing", "base"]) == 2
    assert "unknown tree" in capsys.readouterr().err


def test_downgrade_rejects_non_exact_target_before_alembic(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        command, "downgrade", lambda _config, revision: calls.append(revision)
    )

    for revision in ("-1", "head", "e5f6", "missing"):
        with pytest.raises(migrations.MigrationTreeSelectionError, match="complete ID"):
            migrations.downgrade_migration_tree("runtime", revision)

    assert calls == []


def test_downgrade_runtime_to_exact_older_revision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "runtime-downgrade.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    upgrade_sqlite_database(database_path)

    target_revision = "d4e5c6b7a8f9"  # pragma: allowlist secret
    assert (
        migrations.downgrade_migration_tree("runtime", target_revision)
        == "fred-runtime"
    )

    with sqlite3.connect(database_path) as connection:
        assert connection.execute(
            "SELECT version_num FROM alembic_version_runtime"
        ).fetchone() == (target_revision,)
        assert not connection.execute(
            "PRAGMA table_info(runtime_turn_steering)"
        ).fetchall()
        assert not connection.execute(
            "PRAGMA table_info(runtime_web_research_activity)"
        ).fetchall()
        assert connection.execute("PRAGMA table_info(session_history)").fetchall()


def test_packaged_tree_is_not_excluded_from_the_docker_build_context() -> None:
    """
    Being packaged is not enough: the prod image installs fred-runtime from the
    source tree it COPYs, so a `.dockerignore` rule that drops a directory name
    also drops the migration tree - and `python -m fred_runtime migrate` then
    fails with ModuleNotFoundError in the pod while every test here still passes.

    This is not a full Docker matcher: it covers whole-name exclusions, the class
    of rule that can silently swallow the tree.
    """

    # Anchored on the test file, not the package: an editable install can resolve
    # fred_runtime into a different checkout than the one under test.
    dockerignore = Path(__file__).resolve().parents[3] / ".dockerignore"
    if not dockerignore.is_file():
        pytest.skip("fred-runtime consumed outside the monorepo build context")

    segments = {"fred_runtime", RUNTIME_ALEMBIC_DIR.name, "versions"}
    offenders = []
    for raw in dockerignore.read_text().splitlines():
        rule = raw.strip()
        if not rule or rule.startswith(("#", "!")):
            continue
        name = rule.removeprefix("**/").rstrip("/")
        if any(fnmatch.fnmatch(segment, name) for segment in segments):
            offenders.append(rule)

    assert offenders == [], (
        f"{dockerignore} excludes the packaged Alembic tree: {offenders}"
    )
