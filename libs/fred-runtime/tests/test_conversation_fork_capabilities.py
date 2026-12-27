"""Private editor states remain exact across retries, rollback and recursive forks."""

from typing import Any
from uuid import uuid4

import pytest
from _tracer_capability import TracerEchoCapability
from fred_core.filesystem.local_filesystem import LocalFilesystem
from fred_core.history.history_models import SessionHistoryRow
from fred_runtime.capabilities import CapabilityRegistry
from fred_runtime.capabilities.objects import ScopedCapabilityObjects
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.runtime_support.active_turn import ActiveTurnStore
from fred_runtime.runtime_support.conversation_fork import (
    copy_runtime_fork,
    plan_runtime_fork,
)
from fred_runtime.runtime_support.conversation_fork_capabilities import (
    prepare_capability_fork,
)
from fred_runtime.runtime_support.conversation_fork_resources import ForkResourcePlan
from fred_sdk.contracts.capability.fork import CapabilityForkState, write_fork_object
from fred_sdk.contracts.runtime import ConversationScratchpadStorageError
from sqlalchemy import delete, text, update
from test_conversation_fork import ASSOCIATION, OTHER, SESSION, seed, target_count

pytest_plugins = ["test_conversation_fork"]
pytestmark = pytest.mark.asyncio


class Editor(TracerEchoCapability):
    fail = False

    async def restore_fork_state(
        self, session, session_id, user_id, agent_instance_id, snapshot, object_bytes
    ):
        assert user_id == ASSOCIATION["subject_id"]
        assert agent_instance_id == ASSOCIATION["instance_id"]
        digest, value = snapshot.state["document"], snapshot.state["text"]
        assert isinstance(digest, str) and isinstance(value, str)
        assert object_bytes[digest] == value.encode()
        await session.execute(
            text("INSERT INTO editor_state VALUES (:id, :value)"),
            {"id": session_id, "value": snapshot.state["text"]},
        )
        if self.fail:
            raise ValueError("editor restore failed")


async def setup(engine, tmp_path):
    cp, history, lease, _, _ = await seed(engine)
    editor = Editor()
    registry = CapabilityRegistry()
    registry.register(editor)
    filesystem = LocalFilesystem(root=str(tmp_path))
    objects = ScopedCapabilityObjects(filesystem, "tracer_echo")
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "CREATE TABLE editor_state (session_id text primary key, value text not null)"
            )
        )
        for rank, value in enumerate((b"first", b"second", b"future")):
            digest = await write_fork_object(objects, SESSION, value)
            snapshot = CapabilityForkState(
                state={"text": value.decode(), "document": digest},
                objects={digest: len(value)},
            )
            await conn.execute(
                update(SessionHistoryRow)
                .where(
                    SessionHistoryRow.session_id == SESSION,
                    SessionHistoryRow.rank == rank,
                )
                .values(
                    fork_capabilities_json={
                        "tracer_echo": snapshot.model_dump(mode="json")
                    }
                )
            )
    return cp, history, lease, editor, registry, filesystem


def args(lease, source=SESSION, target=OTHER, exchange="exchange-1") -> dict[str, Any]:
    return dict(
        source=source,
        target=target,
        exchange_id=exchange,
        association=ASSOCIATION,
        active_turn=lease,
    )


async def test_exact_private_prefix_replay_and_recursive_copy(sqlite, tmp_path):
    await exact_copy(sqlite, tmp_path)


@pytest.mark.integration_postgres
async def test_exact_private_prefix_postgres(database, tmp_path):
    control, engine = database
    await exact_copy(engine, tmp_path, control)


async def exact_copy(engine, tmp_path, control=None):
    cp, history, lease, editor, registry, filesystem = await setup(engine, tmp_path)
    plan = await plan_runtime_fork(cp, history, **args(lease))
    assert set(plan.capabilities) == {"0", "1"}
    prepared = await prepare_capability_fork(
        registry, filesystem, source=SESSION, target=OTHER, plan=plan
    )
    receipt = await copy_runtime_fork(
        cp,
        history,
        **args(lease),
        resource_plan=plan,
        file_mappings=(),
        capability_registry=registry,
        prepared_capabilities=prepared,
    )
    assert receipt.resources_hash == plan.digest(())
    async with engine.connect() as conn:
        assert (
            await conn.scalar(
                text("SELECT value FROM editor_state WHERE session_id=:id"),
                {"id": OTHER},
            )
            == "second"
        )
    # The private payload never becomes user-visible chat metadata or parts.
    assert "capabilities" not in str(
        [row.model_dump() for row in await history.get(OTHER, "alice")]
    )
    await ConversationFilesystemService(filesystem, SESSION).purge()
    async with engine.begin() as conn:
        await conn.execute(
            delete(SessionHistoryRow).where(SessionHistoryRow.session_id == SESSION)
        )
    # Retry preparation from durable target objects, without the original source.
    replay = await prepare_capability_fork(
        registry, filesystem, source=SESSION, target=OTHER, plan=plan
    )
    assert (
        await copy_runtime_fork(
            cp,
            history,
            **args(lease),
            resource_plan=plan,
            file_mappings=(),
            capability_registry=registry,
            prepared_capabilities=replay,
        )
        == receipt
    )
    await lease.release()
    third = str(uuid4())
    if control is not None:
        async with control.begin() as conn:
            await conn.execute(
                text("INSERT INTO session_metadata VALUES (:id)"), {"id": third}
            )
    next_lease = await ActiveTurnStore(engine).take(third)
    assert next_lease is not None
    kwargs = args(next_lease, OTHER, third, "exchange-0")
    earlier = await plan_runtime_fork(cp, history, **kwargs)
    prepared = await prepare_capability_fork(
        registry, filesystem, source=OTHER, target=third, plan=earlier
    )
    await copy_runtime_fork(
        cp,
        history,
        **kwargs,
        resource_plan=earlier,
        file_mappings=(),
        capability_registry=registry,
        prepared_capabilities=prepared,
    )
    async with engine.connect() as conn:
        assert (
            await conn.scalar(
                text("SELECT value FROM editor_state WHERE session_id=:id"),
                {"id": third},
            )
            == "first"
        )
    await next_lease.release()


async def test_editor_failure_rolls_back_history_checkpoint_and_editor(
    sqlite, tmp_path
):
    cp, history, lease, editor, registry, filesystem = await setup(sqlite, tmp_path)
    plan = await plan_runtime_fork(cp, history, **args(lease))
    prepared = await prepare_capability_fork(
        registry, filesystem, source=SESSION, target=OTHER, plan=plan
    )
    editor.fail = True
    with pytest.raises(ValueError, match="editor restore failed"):
        await copy_runtime_fork(
            cp,
            history,
            **args(lease),
            resource_plan=plan,
            file_mappings=(),
            capability_registry=registry,
            prepared_capabilities=prepared,
        )
    assert await target_count(sqlite) == 0
    assert await cp.aget_tuple({"configurable": {"thread_id": OTHER}}) is None
    async with sqlite.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM editor_state")) == 0
    editor.fail = False
    await copy_runtime_fork(
        cp,
        history,
        **args(lease),
        resource_plan=plan,
        file_mappings=(),
        capability_registry=registry,
        prepared_capabilities=prepared,
    )
    await lease.release()


async def test_corrupt_object_or_missing_capability_refuses_copy(sqlite, tmp_path):
    cp, history, lease, editor, registry, filesystem = await setup(sqlite, tmp_path)
    plan = await plan_runtime_fork(cp, history, **args(lease))
    with pytest.raises(ValueError, match="capability_unavailable"):
        await prepare_capability_fork(
            CapabilityRegistry(), filesystem, source=SESSION, target=OTHER, plan=plan
        )
    digest = next(iter(plan.capabilities["0"]["tracer_echo"]["objects"]))
    await (
        ScopedCapabilityObjects(filesystem, "tracer_echo")
        .conversation(SESSION)
        .write_bytes(digest, b"corrupt")
    )
    with pytest.raises(ValueError, match="object_mismatch"):
        await prepare_capability_fork(
            registry, filesystem, source=SESSION, target=OTHER, plan=plan
        )
    assert await target_count(sqlite) == 0
    await lease.release()


async def test_preparation_refuses_equal_sessions_before_io(tmp_path):
    with pytest.raises(ValueError, match="invalid_sessions"):
        await prepare_capability_fork(
            CapabilityRegistry(),
            LocalFilesystem(root=str(tmp_path)),
            source=SESSION,
            target=SESSION,
            plan=ForkResourcePlan(),
        )


@pytest.mark.integration_postgres
async def test_private_objects_use_existing_erasure_fence(database, tmp_path):
    from fred_runtime.runtime_support.session_fence import SessionFence

    control, engine = database
    fence = SessionFence(engine)
    filesystem = LocalFilesystem(root=str(tmp_path))
    objects = ScopedCapabilityObjects(filesystem, "tracer_echo", fence)
    digest = await write_fork_object(objects, SESSION, b"private editor state")
    async with engine.connect() as conn:
        assert (
            await conn.scalar(
                text(
                    "SELECT count(*) FROM runtime_session_file_write WHERE session_id=:id"
                ),
                {"id": SESSION},
            )
            == 1
        )
    await fence.close(SESSION)
    await ConversationFilesystemService(filesystem, SESSION).purge()
    await fence.acknowledge_purge(SESSION)
    assert not await objects.conversation(SESSION).exists(digest)
    with pytest.raises(ConversationScratchpadStorageError, match="storage failed"):
        await write_fork_object(objects, SESSION, b"late private editor state")
    async with engine.connect() as conn:
        assert (
            await conn.scalar(
                text(
                    "SELECT count(*) FROM runtime_session_file_write WHERE session_id=:id"
                ),
                {"id": SESSION},
            )
            == 0
        )
    async with control.begin() as conn:
        await conn.execute(
            text("DELETE FROM session_metadata WHERE session_id=:id"), {"id": SESSION}
        )


async def test_empty_selected_state_cannot_skip_retained_private_objects(
    sqlite, tmp_path
):
    cp, history, lease, _, _, _ = await setup(sqlite, tmp_path)
    async with sqlite.begin() as conn:
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION, SessionHistoryRow.rank == 1)
            .values(fork_capabilities_json={})
        )
    with pytest.raises(ValueError, match="capability_plan_required"):
        await copy_runtime_fork(cp, history, **args(lease))
    assert await target_count(sqlite) == 0
    await lease.release()


@pytest.mark.integration_postgres
async def test_family_erasure_and_failed_copy_cleanup_are_target_owned(
    database, tmp_path
):
    """Real runtime FK deletion plus local object erasure across a four-node family."""
    from fred_runtime.runtime_support.session_fence import SessionFence
    from sqlalchemy.exc import IntegrityError

    control, engine = database
    cp, history, first_lease, editor, registry, filesystem = await setup(
        engine, tmp_path
    )
    await first_lease.release()
    sibling, grandchild, failed = (str(uuid4()) for _ in range(3))
    async with control.begin() as conn:
        for target in (sibling, grandchild, failed):
            await conn.execute(
                text("INSERT INTO session_metadata VALUES (:id)"), {"id": target}
            )
    fence = SessionFence(engine)

    async def copy(source, target, *, fail=False):
        lease = await ActiveTurnStore(engine).take(target)
        assert lease is not None
        try:
            inputs = args(lease, source, target)
            plan = await plan_runtime_fork(cp, history, **inputs)
            prepared = await prepare_capability_fork(
                registry,
                filesystem,
                source=source,
                target=target,
                plan=plan,
                fence=fence,
            )
            editor.fail = fail
            await copy_runtime_fork(
                cp,
                history,
                **inputs,
                resource_plan=plan,
                file_mappings=(),
                capability_registry=registry,
                prepared_capabilities=prepared,
            )
        finally:
            editor.fail = False
            await lease.release()

    async def erase(target):
        # Same order as the canonical HTTP contract and CP's final root removal.
        await fence.close(target)
        await ConversationFilesystemService(filesystem, target).purge()
        await fence.acknowledge_purge(target)
        async with control.begin() as conn:
            await conn.execute(
                text("DELETE FROM session_metadata WHERE session_id=:id"),
                {"id": target},
            )
        assert await filesystem.list(f"conversations/{target}") == []
        assert await history.get(target, "alice") == []
        assert await cp.aget_tuple({"configurable": {"thread_id": target}}) is None

    async def assert_live(target):
        assert await history.get(target, "alice")
        assert await filesystem.list(f"conversations/{target}")

    await copy(SESSION, OTHER)
    await copy(SESSION, sibling)
    await copy(OTHER, grandchild)
    with pytest.raises(ValueError, match="editor restore failed"):
        await copy(SESSION, failed, fail=True)
    assert await history.get(failed, "alice") == []
    assert await filesystem.list(
        f"conversations/{failed}"
    )  # Retained, not silently deleted.
    with pytest.raises(IntegrityError):
        async with control.begin() as conn:
            await conn.execute(
                text("DELETE FROM session_metadata WHERE session_id=:id"),
                {"id": failed},
            )
    await erase(failed)
    for retained in (SESSION, OTHER, sibling, grandchild):
        await assert_live(retained)
    await erase(OTHER)
    for retained in (SESSION, sibling, grandchild):
        await assert_live(retained)
    await erase(SESSION)
    for retained in (sibling, grandchild):
        await assert_live(retained)
    await erase(grandchild)
    await assert_live(sibling)
    await erase(sibling)
    await erase(OTHER)  # Repeated cleanup after the root disappeared remains safe.
