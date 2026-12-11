# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Reply inputs survive later edits, preparation retirement and source deletion."""

import json
from dataclasses import replace
from typing import Any, cast

import pytest
from analysis_db import preparation_context
from deck_builders import png_bytes
from fred_capability_ppt_filler.builder import (
    analysis_job,
    deck_plans,
    preparation,
    tools,
)
from fred_capability_ppt_filler.builder.analysis import analyze_template
from fred_capability_ppt_filler.builder.capability import PptBuilderCapability
from fred_capability_ppt_filler.builder.deck_plans import DeckPlanRow, SqlDeckPlanStore
from fred_capability_ppt_filler.builder.editing import EditingState
from fred_sdk.contracts.capability import fork
from fred_sdk.contracts.capability.fork import read_fork_object, write_fork_object
from langgraph.prebuilt.tool_node import ToolCallRequest
from port_fakes import FakeDocs, FakeWorkspace
from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError
from test_build_tool import COVER, TEMPLATE, _configured, _ctx, _tools


@pytest.mark.asyncio
async def test_selected_reply_restores_exact_inputs_after_source_purge(
    analysis_db, objects, monkeypatch
):
    store = SqlDeckPlanStore(analysis_db)
    deck_plans.set_deck_plan_store_provider(lambda: store)
    capability = PptBuilderCapability()
    photo = png_bytes()
    docs = FakeDocs({"image-a": (photo, "image/png")})

    async def analyse(content, port, key):
        return analyze_template(content).inventory, None

    monkeypatch.setattr(analysis_job, "_analyse", analyse)
    prepared = preparation_context(analysis_db, TEMPLATE)
    await preparation.prepare(prepared)
    prepared_bytes = await analysis_job.SqlAnalysisStore(analysis_db).template(
        preparation.analysis_identity(prepared)
    )
    config, assets = _configured(variety="off")
    config = config.model_copy(
        update={
            "analysis_id": preparation.analysis_identity(prepared),
            "template_sha256": prepared.work.sha256,
        }
    )
    source_ctx = _ctx(config, assets=assets, docs=docs)
    identity = source_ctx.identity
    assert identity.session_id is not None and identity.agent_instance_id is not None
    build = _tools(source_ctx)[tools.BUILD_TOOL_NAME].coroutine
    text, result = await build(
        slides=[COVER, {"title": "A", "image": "image-a", "bullets": ["Lyon"]}]
    )
    assert not result.is_error, text
    selected = await capability.capture_fork_state(
        identity.session_id, identity.user_id, identity.agent_instance_id
    )
    assert selected is not None
    state_a = EditingState.read(selected)
    assert state_a.plan.delivered
    assert (
        await read_fork_object(
            objects,
            identity.session_id,
            state_a.template,
            selected.objects[state_a.template],
        )
        == TEMPLATE
    )
    assert (
        await read_fork_object(
            objects, identity.session_id, state_a.images["image-a"], len(photo)
        )
        == photo
    )

    text, result = await build(
        changes=[{"op": "edit", "slide": 2, "field": "title", "value": "B"}]
    )
    assert not result.is_error, text
    current_state = await store.snapshot(
        identity.session_id, identity.agent_instance_id
    )
    assert current_state is not None
    assert EditingState.read(current_state).plan.slides[1].title == "B"
    assert state_a.plan.slides[1].title == "A"

    copied = {
        digest: await read_fork_object(objects, identity.session_id, digest, size)
        for digest, size in selected.objects.items()
    }
    for content in copied.values():
        await write_fork_object(objects, "target", content)
    async with analysis_db() as sql, sql.begin():
        await capability.restore_fork_state(
            sql,
            "target",
            identity.user_id,
            identity.agent_instance_id,
            selected,
            copied,
        )
        await sql.execute(
            delete(DeckPlanRow).where(DeckPlanRow.session_id == identity.session_id)
        )
    await objects.delete(f"conversations/{identity.session_id}")
    # Retirement removes preparation files/cache; fresh config names a different template.
    await preparation.retire(prepared)
    assert not any(
        key.startswith(str(prepared.work.preparation_id)) for key in objects.files
    )
    analysis_job.clear_caches()
    docs.docs.clear()
    assets.blobs.clear()
    target_workspace = FakeWorkspace()
    current = replace(
        _ctx(
            config.model_copy(
                update={"analysis_id": "prep:replaced", "template_sha256": "different"}
            ),
            docs=docs,
            workspace=target_workspace,
        ),
        identity=identity.model_copy(update={"session_id": "target"}),
    )
    (middleware,) = capability.middleware(current)
    resolved = await cast(Any, middleware)._resolve()
    seen = []
    render = tools.render_deck

    def record(template, inventory, plan, *args, **kwargs):
        seen.append((template, inventory, plan))
        return render(template, inventory, plan, *args, **kwargs)

    monkeypatch.setattr(tools, "render_deck", record)
    docs.fetch_uids.clear()
    assert resolved is not None
    call = {
        "id": "edit-a",
        "name": tools.BUILD_TOOL_NAME,
        "args": {
            "changes": [
                {"op": "edit", "slide": 2, "field": "title", "value": "A edited"}
            ]
        },
    }

    async def execute(request):
        return await request.tool.coroutine(**request.tool_call["args"])

    text, result = await cast(Any, middleware).awrap_tool_call(
        ToolCallRequest(
            tool_call=cast(Any, call),
            tool=middleware.tools[0],
            state={"messages": []},
            runtime=cast(Any, None),
        ),
        execute,
    )
    assert not result.is_error, text
    assert seen[0][0] == prepared_bytes and seen[0][1] == state_a.inventory
    assert seen[0][2].slides[1].title == "A edited"
    assert docs.fetch_uids == []
    recursive = await capability.capture_fork_state(
        "target", identity.user_id, identity.agent_instance_id
    )
    assert recursive is not None
    recursive_state = EditingState.read(recursive)
    assert recursive_state.restored and recursive_state.images == state_a.images
    assert recursive_state.template == state_a.template

    # Saturating snapshot storage must not discard a restored editor's template.
    async def full(*args):
        raise OSError("snapshot quota exhausted")

    monkeypatch.setattr(tools, "retain", full)
    docs.docs["image-b"] = (png_bytes(color="blue"), "image/png")
    text, result = await resolved[0].coroutine(
        changes=[{"op": "edit", "slide": 2, "field": "image", "value": "image-b"}]
    )
    assert not result.is_error, text
    with pytest.raises(ValueError, match="editing_images_unavailable"):
        await capability.capture_fork_state(
            "target", identity.user_id, identity.agent_instance_id
        )
    (next_middleware,) = capability.middleware(current)
    next_tools = await cast(Any, next_middleware)._resolve()
    text, result = await next_tools[0].coroutine(
        changes=[{"op": "edit", "slide": 2, "field": "title", "value": "Continued"}]
    )
    assert not result.is_error, text
    assert seen[-1][0] == prepared_bytes and docs.fetch_uids == ["image-b", "image-b"]
    live = await store.snapshot("target", identity.agent_instance_id)
    assert (
        live is not None and EditingState.read(live).plan.slides[1].title == "Continued"
    )
    with pytest.raises(ValueError, match="editing_images_unavailable"):
        await capability.capture_fork_state(
            "target", identity.user_id, identity.agent_instance_id
        )


@pytest.mark.asyncio
async def test_restore_rolls_back_with_callers_transaction(analysis_db, objects):
    store = SqlDeckPlanStore(analysis_db)
    deck_plans.set_deck_plan_store_provider(lambda: store)
    config, assets = _configured(variety="off")
    ctx = _ctx(config, assets=assets)
    assert (
        ctx.identity.session_id is not None
        and ctx.identity.agent_instance_id is not None
    )
    text, result = await _tools(ctx)[tools.BUILD_TOOL_NAME].coroutine(slides=[COVER])
    assert not result.is_error, text
    capability = PptBuilderCapability()
    snapshot = await capability.capture_fork_state(
        ctx.identity.session_id, "u-1", ctx.identity.agent_instance_id
    )
    assert snapshot is not None
    copied = {
        digest: await read_fork_object(objects, ctx.identity.session_id, digest, size)
        for digest, size in snapshot.objects.items()
    }
    with pytest.raises(RuntimeError, match="rollback"):
        async with analysis_db() as sql, sql.begin():
            await capability.restore_fork_state(
                sql, "target", "u-1", ctx.identity.agent_instance_id, snapshot, copied
            )
            raise RuntimeError("rollback")
    assert await store.get("target", ctx.identity.agent_instance_id) is None
    async with analysis_db() as sql, sql.begin():
        await capability.restore_fork_state(
            sql, "target", "u-1", ctx.identity.agent_instance_id, snapshot, copied
        )
    with pytest.raises(IntegrityError):
        async with analysis_db() as sql, sql.begin():
            await capability.restore_fork_state(
                sql, "target", "u-1", ctx.identity.agent_instance_id, snapshot, copied
            )


@pytest.mark.asyncio
async def test_proposed_plan_is_retained_and_write_failure_is_not_approval(
    monkeypatch, deck_plan_store
):
    config, assets = _configured(variety="off")
    ctx = _ctx(config.model_copy(update={"validate_plan": True}), assets=assets)
    assert (
        ctx.identity.session_id is not None
        and ctx.identity.agent_instance_id is not None
    )
    text, result = await _tools(ctx)[tools.BUILD_TOOL_NAME].coroutine(slides=[COVER])
    assert not result.is_error and text.startswith(tools._PROPOSED)
    snapshot = await PptBuilderCapability().capture_fork_state(
        ctx.identity.session_id, "u-1", ctx.identity.agent_instance_id
    )
    assert snapshot is not None
    assert EditingState.read(snapshot).plan.proposed

    async def fail(*args):
        raise ConnectionError("unavailable")

    monkeypatch.setattr(deck_plan_store, "put", fail)
    text, result = await _tools(ctx)[tools.BUILD_TOOL_NAME].coroutine(
        slides=[{**COVER, "title": "New"}]
    )
    assert result.is_error and "plan could not be saved" in text


@pytest.mark.asyncio
async def test_snapshot_failure_keeps_new_plan_and_next_turn_editable(
    monkeypatch, deck_plan_store
):
    config, assets = _configured(variety="off")
    ctx = _ctx(config, assets=assets)
    assert (
        ctx.identity.session_id is not None
        and ctx.identity.agent_instance_id is not None
    )

    async def full(*args):
        raise OSError("snapshot quota exhausted")

    monkeypatch.setattr(tools, "retain", full)
    text, result = await _tools(ctx)[tools.BUILD_TOOL_NAME].coroutine(slides=[COVER])
    assert not result.is_error, text
    capability = PptBuilderCapability()
    with pytest.raises(ValueError, match="editing_state_unavailable"):
        await capability.capture_fork_state(
            ctx.identity.session_id, "u-1", ctx.identity.agent_instance_id
        )
    (middleware,) = capability.middleware(ctx)
    resolved = await cast(Any, middleware)._resolve()
    text, result = await resolved[0].coroutine(
        changes=[{"op": "edit", "slide": 1, "field": "title", "value": "New title"}]
    )
    assert not result.is_error, text
    from fred_capability_ppt_filler.builder.plan import DeckPlan

    assert (
        DeckPlan.model_validate_json(
            await deck_plan_store.get(
                ctx.identity.session_id, ctx.identity.agent_instance_id
            )
        )
        .slides[0]
        .title
        == "New title"
    )
    with pytest.raises(ValueError, match="editing_state_unavailable"):
        await capability.capture_fork_state(
            ctx.identity.session_id, "u-1", ctx.identity.agent_instance_id
        )


@pytest.mark.asyncio
async def test_recombined_plan_and_manifest_obey_snapshot_size_bound(
    monkeypatch, deck_plan_store
):
    monkeypatch.setattr(fork, "FORK_MAX_STATE_BYTES", 64)
    manifest = fork.CapabilityForkState(state={"inventory": "a" * 24}, objects={})
    plan = json.dumps({"title": "b" * 24})
    assert len(plan.encode()) < fork.FORK_MAX_STATE_BYTES
    await deck_plan_store.put("session", "agent", plan, manifest)
    with pytest.raises(ValueError, match="fork_capability_state_limit"):
        await deck_plan_store.snapshot("session", "agent")
