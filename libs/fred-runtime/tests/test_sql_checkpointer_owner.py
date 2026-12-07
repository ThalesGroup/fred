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
"""
Offline tests for the ``checkpoint_thread_owner`` index (CTRLP-12 A4).

Why this file exists:
- every ``aput`` must write exactly one owner row per thread (upsert, not
  duplicate) and its owner write must be best-effort — a forced failure must
  NEVER raise out of ``aput`` (it cannot fail a user's turn);
- the per-user purge must delete exactly that user's threads and no others.

All tests are offline — a temporary SQLite database, no external services.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

import pytest
from fred_core.kpi.noop_kpi_writer import NoOpKPIWriter
from fred_runtime.runtime_support.checkpoints import (
    CheckpointWriteObservation,
    active_checkpoint_write,
)
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
from fred_sdk.contracts.context import ToolContentKind
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import empty_checkpoint
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

_NOW = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)


@pytest.fixture
def engine(tmp_path):
    """A throwaway file-backed async SQLite engine (shared across connections)."""
    db = tmp_path / "checkpointer.sqlite3"
    eng = create_async_engine(f"sqlite+aiosqlite:///{db}")
    yield eng


@pytest.fixture
def checkpointer(engine) -> FredSqlCheckpointer:
    return FredSqlCheckpointer(engine, prefix="v2_")


def _config(thread_id: str, **configurable) -> RunnableConfig:
    return {
        "configurable": {
            "thread_id": thread_id,
            "checkpoint_ns": "",
            **configurable,
        }
    }


async def _put(cp: FredSqlCheckpointer, thread_id: str, **configurable) -> None:
    """Persist one empty checkpoint for a thread (mirrors a real turn's aput)."""
    checkpoint = empty_checkpoint()
    await cp.aput(_config(thread_id, **configurable), checkpoint, {}, {})


async def _owner_rows(cp: FredSqlCheckpointer) -> list:
    async with cp.store.begin() as conn:
        return list((await conn.execute(select(cp.thread_owner_table))).fetchall())


@pytest.mark.asyncio
async def test_aput_emits_persist_sql_and_pool_wait_metrics(engine):
    """
    TURN-01 instrumentation: `aput`/`aput_writes` must emit `persist_sql_ms`
    and `persist_pool_wait_ms` (previously referenced by the KPI summary
    formatter but emitted by no code site at all), dims={store, op}.
    """
    emitted: list[dict] = []

    class _RecordingKPIWriter(NoOpKPIWriter):
        def emit(self, **kwargs) -> None:
            emitted.append(kwargs)

    cp = FredSqlCheckpointer(engine, prefix="v2_", kpi=_RecordingKPIWriter())
    await _put(cp, "thread-A")

    names = {e["name"] for e in emitted}
    assert {"persist_sql_ms", "persist_pool_wait_ms"} <= names
    put_events = [
        e for e in emitted if e["dims"] == {"store": "checkpoint", "op": "put"}
    ]
    assert len(put_events) == 2  # sql + pool_wait, same dims
    for event in put_events:
        assert event["value"] >= 0.0

    # The owner-index transaction and the checkpoint read are operations too,
    # including a read that finds no checkpoint.
    emitted.clear()
    await cp.aget_tuple(_config("thread-A"))
    await cp.aget_tuple(_config("thread-unknown"))
    await _put(cp, "thread-A")
    ops = [e["dims"]["op"] for e in emitted if e["name"] == "persist_sql_ms"]
    assert ops == ["get_tuple", "get_tuple", "put", "owner"]


@pytest.mark.asyncio
async def test_aput_is_silent_without_a_kpi_writer(engine):
    # Default kpi=None (matches the plain `checkpointer` fixture) must not raise.
    cp = FredSqlCheckpointer(engine, prefix="v2_")
    await _put(cp, "thread-A")


@pytest.mark.asyncio
async def test_checkpoint_observation_counts_only_new_root_commits(
    checkpointer: FredSqlCheckpointer, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _put(checkpointer, "root")
    observation = CheckpointWriteObservation("root")
    token = active_checkpoint_write.set(observation)
    try:
        await _put(checkpointer, "other")
        await _put(checkpointer, "root", checkpoint_ns="child")
        assert not observation.persisted

        async def fail_write(*args: object, **kwargs: object) -> None:
            raise RuntimeError("checkpoint write failed")

        with monkeypatch.context() as patches:
            patches.setattr(checkpointer.store, "upsert", fail_write)
            with pytest.raises(RuntimeError, match="checkpoint write failed"):
                await _put(checkpointer, "root")
        assert not observation.persisted

        await _put(checkpointer, "root")
        assert observation.persisted
    finally:
        active_checkpoint_write.reset(token)


@pytest.mark.asyncio
async def test_aput_writes_exactly_one_owner_row_upsert(checkpointer):
    # Two turns on the same thread → still exactly one owner row (upsert).
    await _put(checkpointer, "thread-A")
    await _put(checkpointer, "thread-A")

    rows = await _owner_rows(checkpointer)
    assert len(rows) == 1
    row = rows[0]
    assert row.thread_id == "thread-A"
    assert row.user_id is None  # low-level writes may omit identity
    assert row.last_activity_at is not None
    assert row.created_at is not None


@pytest.mark.asyncio
async def test_owner_row_is_written_once_per_graph_run_not_per_step(engine):
    emitted: list[dict] = []

    class _RecordingKPIWriter(NoOpKPIWriter):
        def emit(self, **kwargs) -> None:
            emitted.append(kwargs)

    cp = FredSqlCheckpointer(engine, prefix="v2_", kpi=_RecordingKPIWriter())
    for source in ("input", "loop", "loop"):
        await cp.aput(_config("thread-A"), empty_checkpoint(), {"source": source}, {})

    ops = [e["dims"]["op"] for e in emitted if e["name"] == "persist_sql_ms"]
    assert ops == ["put", "owner", "put", "put"]
    assert len(await _owner_rows(cp)) == 1


@pytest.mark.asyncio
async def test_aput_records_injected_identity(checkpointer):
    # If a caller injects __fred_user_id/__fred_space_id, aput records them.
    await _put(
        checkpointer,
        "thread-Z",
        __fred_user_id="alice",
        __fred_space_id="project-1",
    )
    rows = await _owner_rows(checkpointer)
    assert len(rows) == 1
    assert rows[0].user_id == "alice"
    assert rows[0].space_id == "project-1"
    assert await checkpointer.aget_conversation_binding("thread-Z") is None


@pytest.mark.asyncio
async def test_injected_identity_not_leaked_into_checkpoint_metadata(checkpointer):
    # The __-prefixed identity keys must not land in persisted checkpoint metadata.
    await _put(
        checkpointer,
        "thread-Z",
        __fred_user_id="alice",
        __fred_space_id="project-1",
    )
    tuple_ = await checkpointer.aget_tuple(_config("thread-Z"))
    assert tuple_ is not None
    assert "__fred_user_id" not in tuple_.metadata
    assert "__fred_space_id" not in tuple_.metadata


@pytest.mark.asyncio
async def test_tool_content_kind_round_trips_without_msgpack_warning(
    checkpointer, caplog
):
    # ToolContentKind (fred_sdk.contracts.context) must be msgpack-allowlisted
    # alongside its pre-rename path, or LangGraph blocks deserialization on load.
    checkpoint = empty_checkpoint()
    checkpoint["channel_values"]["tool_kind"] = ToolContentKind.TEXT
    checkpoint["channel_versions"]["tool_kind"] = 1

    with caplog.at_level(logging.WARNING, logger="langgraph.checkpoint.serde.jsonplus"):
        await checkpointer.aput(
            _config("thread-tool-kind"), checkpoint, {}, {"tool_kind": 1}
        )
        tuple_ = await checkpointer.aget_tuple(_config("thread-tool-kind"))

    assert tuple_ is not None
    assert tuple_.checkpoint["channel_values"]["tool_kind"] == ToolContentKind.TEXT
    assert not any(
        "Blocked deserialization" in record.message for record in caplog.records
    )


@pytest.mark.asyncio
async def test_owner_write_failure_does_not_raise_out_of_aput(checkpointer, caplog):
    # Force the owner write to blow up; aput must still succeed and persist the
    # checkpoint, and no owner row must be written.
    async def _boom(*_args, **_kwargs):
        raise RuntimeError("forced owner-write failure")

    checkpointer._upsert_owner = _boom  # type: ignore[assignment]

    await _put(checkpointer, "thread-B")  # must NOT raise

    # The checkpoint itself is intact...
    assert await checkpointer.aget_tuple(_config("thread-B")) is not None
    # ...and the failure left no owner row (and was logged, not swallowed silently).
    assert await _owner_rows(checkpointer) == []


@pytest.mark.asyncio
async def test_adelete_thread_returns_checkpoint_row_count(checkpointer):
    # Two turns on the same thread -> two distinct checkpoint rows to purge.
    await _put(checkpointer, "thread-C")
    await _put(checkpointer, "thread-C")

    deleted = await checkpointer.adelete_thread("thread-C")

    assert deleted == 2
    assert await checkpointer.aget_tuple(_config("thread-C")) is None
    assert await _owner_rows(checkpointer) == []


@pytest.mark.asyncio
async def test_adelete_thread_purges_all_checkpoint_namespaces(checkpointer):
    """Deleting one thread must erase every agent namespace in that session."""
    await _put(checkpointer, "thread-multi-ns", checkpoint_ns="agent-a")
    await _put(checkpointer, "thread-multi-ns", checkpoint_ns="agent-b")

    assert (
        await checkpointer.aget_tuple(
            _config("thread-multi-ns", checkpoint_ns="agent-a")
        )
        is not None
    )
    assert (
        await checkpointer.aget_tuple(
            _config("thread-multi-ns", checkpoint_ns="agent-b")
        )
        is not None
    )

    deleted = await checkpointer.adelete_thread("thread-multi-ns")

    assert deleted == 2
    assert (
        await checkpointer.aget_tuple(
            _config("thread-multi-ns", checkpoint_ns="agent-a")
        )
        is None
    )
    assert (
        await checkpointer.aget_tuple(
            _config("thread-multi-ns", checkpoint_ns="agent-b")
        )
        is None
    )
    assert await _owner_rows(checkpointer) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("session", ["s_1", r"s%_\1"])
async def test_adelete_session_threads_also_purges_derived_graph_threads(
    checkpointer, session
):
    """A session purge reaches the LangGraph-native graph threads derived from
    it (`session:<namespace>`), and nothing that merely shares a prefix."""
    targets = (session, f"{session}:agent-a", f"{session}:dynamic:child")
    neighbors = (f"{session}0", "sx1:agent-a")
    for thread in (*targets, *neighbors):
        await _put(checkpointer, thread)

    deleted = await checkpointer.adelete_session_threads(
        session, derived_prefix=f"{session}:"
    )

    assert deleted == len(targets)
    for thread in targets:
        assert await checkpointer.aget_tuple(_config(thread)) is None
    for thread in neighbors:
        assert await checkpointer.aget_tuple(_config(thread)) is not None


@pytest.mark.asyncio
async def test_session_thread_owners_lists_each_thread_and_its_recorded_owner(
    checkpointer,
):
    await _put(checkpointer, "s1", __fred_user_id="alice")
    await _put(checkpointer, "s1:agent-a", __fred_user_id="alice")
    await _put(checkpointer, "s1:agent-b")
    await _put(checkpointer, "s10", __fred_user_id="bob")

    owners = await checkpointer.session_thread_owners("s1", derived_prefix="s1:")

    assert owners == {"s1": "alice", "s1:agent-a": "alice", "s1:agent-b": None}
    assert (
        await checkpointer.session_thread_owners("gone", derived_prefix="gone:") == {}
    )


@pytest.mark.asyncio
async def test_adelete_thread_returns_zero_for_unknown_thread(checkpointer):
    assert await checkpointer.adelete_thread("no-such-thread") == 0


@pytest.mark.asyncio
async def test_purge_deletes_exactly_that_users_threads(checkpointer, engine):
    # Current invocation metadata owns retention; no history backfill is needed.
    for thread, user, space in [
        ("s1", "u1", "p1"),
        ("s2", "u2", "p2"),
        ("s3", "u1", "p2"),
    ]:
        await _put(checkpointer, thread, __fred_user_id=user, __fred_space_id=space)

    purged = await checkpointer.purge_threads_for_user("u1")

    assert sorted(purged) == ["s1", "s3"]
    # u1's checkpoints and owner rows are gone; u2's survive.
    assert await checkpointer.aget_tuple(_config("s1")) is None
    assert await checkpointer.aget_tuple(_config("s3")) is None
    assert await checkpointer.aget_tuple(_config("s2")) is not None
    remaining = {r.thread_id for r in await _owner_rows(checkpointer)}
    assert remaining == {"s2"}


@pytest.mark.asyncio
async def test_existing_ancestry_schema_requires_explicit_operator_action(engine):
    from sqlalchemy import text

    async with engine.begin() as connection:
        await connection.execute(
            text(
                "CREATE TABLE v2_checkpoint_thread_owner (thread_id TEXT PRIMARY KEY, user_id TEXT, team_id TEXT, binding_json JSON, created_at TIMESTAMP, last_activity_at TIMESTAMP)"
            )
        )
    checkpointer = FredSqlCheckpointer(engine, prefix="v2_")
    with pytest.raises(RuntimeError, match="requires space_id"):
        await checkpointer.aget_tuple(_config("existing"))


@pytest.mark.asyncio
@pytest.mark.parametrize("user_context", [None, "ADMITTED PROFILE"])
async def test_retry_keeps_the_admitted_text_in_checkpoint_metadata(
    checkpointer, user_context
):
    from uuid import UUID

    from fred_runtime.app.agent_app import _restore_prompt_context
    from fred_sdk.contracts.weaver import SpaceContextSection
    from weaver_fixtures import active_turn

    checkpoint = empty_checkpoint()
    contexts = (
        SpaceContextSection(
            space_id=UUID(int=501),
            kind="organization",
            name="Acme",
            text="ADMITTED CONTEXT",
        ),
    )
    with active_turn("template", session="thread-A") as authority:
        authority.binding = authority.binding.model_copy(
            update={
                "platform_prompt": "ADMITTED TEXT",
                "space_contexts": contexts,
                "user_context": user_context,
            }
        )
        for candidate in ["different value", None]:
            await checkpointer.aput(
                _config("thread-A"), checkpoint, {"platform_prompt": candidate}, {}
            )
    restored = await checkpointer.aget_tuple(_config("thread-A"))
    assert restored is not None
    assert restored.metadata["user_context"] == user_context
    assert restored.metadata["platform_prompt"] == "ADMITTED TEXT"
    assert restored.metadata["space_contexts"] == [
        level.model_dump(mode="json") for level in contexts
    ]
    authority.binding = authority.binding.model_copy(
        update={
            "platform_prompt": "NEW TEXT",
            "space_contexts": (),
            "user_context": "NEW PROFILE",
        }
    )
    _restore_prompt_context(authority, restored.metadata)
    assert authority.binding.platform_prompt == "ADMITTED TEXT"
    assert authority.binding.space_contexts == contexts
    assert authority.binding.user_context == user_context


@pytest.mark.parametrize("contexts", [None, "invalid", [{"kind": "team"}]])
@pytest.mark.asyncio
async def test_resume_refuses_an_unusable_business_context_snapshot(contexts):
    from fastapi import HTTPException
    from fred_runtime.app.agent_app import _restore_prompt_context
    from weaver_fixtures import active_turn

    with active_turn("template", session="thread-A") as authority:
        with pytest.raises(HTTPException) as error:
            _restore_prompt_context(
                authority,
                {
                    "platform_prompt": "",
                    "space_contexts": contexts,
                    "user_context": None,
                },
            )
        assert error.value.status_code == 409


@pytest.mark.parametrize(
    "profile",
    [{}, {"user_context": ""}, {"user_context": 123}, {"user_context": "x" * 1501}],
)
@pytest.mark.asyncio
async def test_resume_refuses_an_unusable_user_context_snapshot(profile):
    from fastapi import HTTPException
    from fred_runtime.app.agent_app import _restore_prompt_context
    from weaver_fixtures import active_turn

    with active_turn("template", session="thread-A") as authority:
        with pytest.raises(HTTPException) as error:
            _restore_prompt_context(
                authority, {"platform_prompt": "", "space_contexts": [], **profile}
            )
        assert error.value.status_code == 409
