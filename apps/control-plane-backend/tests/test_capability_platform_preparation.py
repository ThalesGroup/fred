"""Platform candidates never replace the active result until success."""

# pyright: reportArgumentType=false

from __future__ import annotations

import io
import os
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Literal
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from control_plane_backend.capability_preparations import api as preparation_api
from control_plane_backend.capability_preparations.admission import StagedAsset
from control_plane_backend.capability_preparations.platform import (
    StalePlatformSelectionError,
    refresh_platform_candidate,
    reset_platform_selection,
    retry_platform_candidate,
    set_platform_selection_settings,
    start_platform_candidate,
)
from control_plane_backend.capability_preparations.schemas import (
    WorkerPreparationResult,
)
from control_plane_backend.capability_preparations.service import (
    current_platform_results,
    publish_worker_result,
)
from control_plane_backend.models.capability_preparation_models import (
    CapabilityAssetRow,
    CapabilityPlatformSelectionRow,
    CapabilityPreparationAssetRow,
    CapabilityPreparationRow,
)
from control_plane_backend.product import service as product_service
from fastapi import HTTPException, UploadFile
from fred_sdk.contracts.capability.preparation import (
    PLATFORM_SETTINGS_SLOT,
    PLATFORM_SETTINGS_UPDATED_AT,
    PreparationResult,
    PreparationSpec,
)
from fred_sdk.contracts.models import FieldSpec
from sqlalchemy import create_engine, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@pytest.mark.asyncio
async def test_platform_candidate_rejects_a_mismatched_asset_hash() -> None:
    asset_id = str(uuid4())
    with pytest.raises(ValueError, match="hash does not match"):
        await start_platform_candidate(
            object(),  # type: ignore[arg-type]
            runtime_id="r",
            capability_id="word_template",
            slot_key="word_template_library",
            spec=PreparationSpec(
                asset_slots=("word_template_library",),
                asset_sha256_field="preparation_hashes",
                config_fields=("preparation_hashes",),
                rules_version="1",
            ),
            config={"preparation_hashes": ["b" * 64]},
            staged=[
                StagedAsset(
                    id=asset_id,
                    capability_id="word_template",
                    slot_key="word_template_library",
                    filename="template.docx",
                    content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    sha256="a" * 64,
                    size=1,
                    object_key=f"capability-assets/{asset_id}",
                )
            ],
        )


@pytest.mark.asyncio
async def test_platform_candidate_upload_checks_manager_before_storage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    deny = AsyncMock(side_effect=HTTPException(status_code=403))
    declaration = AsyncMock()
    monkeypatch.setattr(preparation_api, "require_manage_capabilities", deny)
    monkeypatch.setattr(preparation_api, "_platform_declaration", declaration)
    deps = SimpleNamespace(
        team_dependencies=SimpleNamespace(rebac=object()),
        get_content_store=Mock(),
    )
    with pytest.raises(HTTPException) as error:
        await preparation_api.put_platform_capability_candidate(
            runtime_id="r",
            capability_id="ppt_builder",
            slot_key="template",
            deps=deps,
            file=[UploadFile(filename="template.pptx", file=io.BytesIO(b"content"))],
            config_json="{}",
            user=object(),  # type: ignore[arg-type]
        )
    assert error.value.status_code == 403
    declaration.assert_not_awaited()
    deps.get_content_store.assert_not_called()


@pytest.mark.asyncio
async def test_platform_candidate_rejects_more_than_declared_slot_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(preparation_api, "require_manage_capabilities", AsyncMock())
    monkeypatch.setattr(
        preparation_api,
        "_platform_declaration",
        AsyncMock(
            return_value=SimpleNamespace(
                preparation=PreparationSpec(
                    asset_slots=("word_template_library",), rules_version="1"
                ),
                assets=[SimpleNamespace(key="word_template_library", max_count=8)],
            )
        ),
    )
    store = Mock()
    deps = SimpleNamespace(
        team_dependencies=SimpleNamespace(rebac=object()),
        get_content_store=store,
    )
    files = [
        UploadFile(filename=f"template-{index}.docx", file=io.BytesIO(b"docx"))
        for index in range(9)
    ]
    with pytest.raises(HTTPException) as error:
        await preparation_api.put_platform_capability_candidate(
            runtime_id="r",
            capability_id="word_template",
            slot_key="word_template_library",
            deps=deps,
            file=files,
            config_json="{}",
            retained_asset_ids_json="[]",
            expected_active_preparation_id=None,
            user=object(),
        )
    assert error.value.status_code == 422
    store.assert_not_called()


@pytest.mark.asyncio
async def test_platform_settings_validate_catalog_bounds_without_preparation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = SimpleNamespace(
        runtime_id="r", enabled=True, preparation_enabled=False, base_url="http://r"
    )
    deps = SimpleNamespace(
        configuration=SimpleNamespace(
            platform=SimpleNamespace(runtime_catalog_sources=[source])
        ),
    )
    entry = SimpleNamespace(
        id="example",
        platform_settings_fields=[
            FieldSpec(key="budget_ms", type="integer", min=1, max=500, title="Budget")
        ],
    )
    monkeypatch.setattr(
        product_service,
        "_available_capabilities_for_source",
        AsyncMock(return_value=[entry]),
    )
    assert await preparation_api._validate_platform_settings(
        deps, "r", "example", {"budget_ms": 125}
    ) == {"budget_ms": 125}
    for rejected in (
        {"budget_ms": 0},
        {"budget_ms": 501},
        {"budget_ms": True},
        {"extra": 1},
    ):
        with pytest.raises(HTTPException) as error:
            await preparation_api._validate_platform_settings(
                deps, "r", "example", rejected
            )
        assert error.value.status_code == 422


@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.integration_postgres
async def test_platform_candidate_promotion_and_reset_are_fenced(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    url = os.environ.get("FRED_CAP_PREP_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set FRED_CAP_PREP_TEST_POSTGRES_URL for PostgreSQL verification")
    schema = f"cap_prep_platform_{uuid4().hex}"
    sync_engine = create_engine(url)
    with sync_engine.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(
        url, connect_args={"options": f"-c search_path={schema}"}
    )
    try:
        async with engine.begin() as connection:
            for table in (
                CapabilityAssetRow.__table__,
                CapabilityPreparationRow.__table__,
                CapabilityPreparationAssetRow.__table__,
                CapabilityPlatformSelectionRow.__table__,
            ):
                await connection.run_sync(lambda sync, table=table: table.create(sync))
        sessions = async_sessionmaker(engine, expire_on_commit=False)

        async def start(sha: str = "a" * 64) -> CapabilityPreparationRow:
            asset_id = str(uuid4())
            async with sessions() as session:
                async with session.begin():
                    return await start_platform_candidate(
                        session,
                        runtime_id="r",
                        capability_id="example",
                        slot_key="source",
                        spec=PreparationSpec(
                            asset_slots=("source",), rules_version="v1"
                        ),
                        config={"use_vision": False},
                        staged=[
                            StagedAsset(
                                id=asset_id,
                                capability_id="example",
                                slot_key="source",
                                filename="source.txt",
                                content_type="text/plain",
                                sha256=sha,
                                size=1,
                                object_key=f"capability-assets/{asset_id}",
                            )
                        ],
                    )

        async def complete(
            row: CapabilityPreparationRow,
            *,
            state: Literal["succeeded", "failed"],
        ) -> bool:
            async with sessions() as session:
                async with session.begin():
                    current = await session.get(CapabilityPreparationRow, row.id)
                    assert current is not None
                    if not current.is_current:
                        return await publish_worker_result(
                            session,
                            preparation_id=row.id,
                            completion=WorkerPreparationResult(
                                input_revision=row.input_revision,
                                attempt=1,
                                state="failed",
                                error_code="late",
                            ),
                        )
                    current.state = "running"
                    current.attempts = 1
                    await session.flush()
                    return await publish_worker_result(
                        session,
                        preparation_id=row.id,
                        completion=WorkerPreparationResult(
                            input_revision=row.input_revision,
                            attempt=1,
                            state=state,
                            result=(
                                PreparationResult(
                                    reference=f"capability-results/{row.id}/1/result.json"
                                )
                                if state == "succeeded"
                                else None
                            ),
                            error_code="invalid" if state == "failed" else None,
                        ),
                    )

        async def selection() -> CapabilityPlatformSelectionRow:
            async with sessions() as session:
                row = await session.get(
                    CapabilityPlatformSelectionRow, ("r", "example", "source")
                )
                assert row is not None
                return row

        first = await start()
        assert await complete(first, state="succeeded")
        assert (await selection()).active_preparation_id == first.id

        failed = await start()
        assert (await selection()).active_preparation_id == first.id
        assert await complete(failed, state="failed")
        assert (await selection()).active_preparation_id == first.id

        async with sessions() as session:
            async with session.begin():
                retried = await retry_platform_candidate(
                    session,
                    runtime_id="r",
                    capability_id="example",
                    slot_key="source",
                )
                assert retried is not None
        assert (await selection()).candidate_preparation_id == retried.id
        assert (await selection()).active_preparation_id == first.id

        replacement = await start()
        assert not await complete(failed, state="failed")
        assert not await complete(retried, state="failed")
        assert await complete(replacement, state="succeeded")
        selected = await selection()
        assert selected.active_preparation_id == replacement.id
        assert selected.candidate_preparation_id is None
        async with sessions() as session:
            old = await session.get(CapabilityPreparationRow, first.id)
            assert old is not None and not old.is_current
            assert old.superseded_at is not None

        async with sessions() as session:
            async with session.begin():
                await set_platform_selection_settings(
                    session,
                    runtime_id="r",
                    capability_id="example",
                    slot_key="source",
                    settings={"overrides": [{"pattern_id": "slide:1"}]},
                )
        assert (await selection()).settings_json["overrides"]
        async with sessions() as session:
            references, settings = await current_platform_results(
                session, runtime_id="r"
            )
            assert references["example:platform:source"].endswith("/result.json")
            assert settings["example:platform:source"]["overrides"]
        async with sessions.begin() as session:
            await set_platform_selection_settings(
                session,
                runtime_id="r",
                capability_id="example",
                slot_key=PLATFORM_SETTINGS_SLOT,
                settings={"budget_ms": 125},
            )
        settings_key = f"example:platform:{PLATFORM_SETTINGS_SLOT}"
        async with sessions.begin() as session:
            references, settings = await current_platform_results(
                session,
                runtime_id="r",
                include_preparations=False,
            )
            assert references == {}
            assert set(settings) == {settings_key}
            assert settings[settings_key]["budget_ms"] == 125
            previous_update = settings[settings_key][PLATFORM_SETTINGS_UPDATED_AT]
            assert isinstance(previous_update, str)
            with monkeypatch.context() as patch:
                patch.setattr(
                    "control_plane_backend.capability_preparations.platform.utcnow",
                    lambda: datetime(2000, 1, 1, tzinfo=UTC),
                )
                await set_platform_selection_settings(
                    session,
                    runtime_id="r",
                    capability_id="example",
                    slot_key=PLATFORM_SETTINGS_SLOT,
                    settings={},
                )
            _, settings = await current_platform_results(
                session, runtime_id="r", include_preparations=False
            )
            updated_at = settings[settings_key][PLATFORM_SETTINGS_UPDATED_AT]
            assert isinstance(updated_at, str) and updated_at > previous_update
        async with sessions() as session:
            async with session.begin():
                refreshed = await refresh_platform_candidate(
                    session,
                    runtime_id="r",
                    capability_id="example",
                    slot_key="source",
                    spec=PreparationSpec(
                        asset_slots=("source",),
                        config_fields=("use_vision",),
                        public_config_fields=("use_vision",),
                        rules_version="v1",
                    ),
                    config={"use_vision": True},
                )
                assert refreshed is not None
        assert (await selection()).active_preparation_id == replacement.id
        assert await complete(refreshed, state="succeeded")
        assert (await selection()).settings_json["overrides"]
        changed = await start("b" * 64)
        assert await complete(changed, state="succeeded")
        assert (await selection()).settings_json == {}
        async with sessions() as session:
            async with session.begin():
                await reset_platform_selection(
                    session,
                    runtime_id="r",
                    capability_id="example",
                    slot_key="source",
                )
        assert (await selection()).active_preparation_id is None
        assert (await selection()).settings_json == {}
        async with sessions() as session:
            assert await current_platform_results(session, runtime_id="r") == (
                {},
                {settings_key: {PLATFORM_SETTINGS_UPDATED_AT: updated_at}},
            )
        assert not await complete(changed, state="failed")

        async def start_word(hashes: list[str]) -> CapabilityPreparationRow:
            staged = []
            for index, sha in enumerate(hashes):
                asset_id = str(uuid4())
                staged.append(
                    StagedAsset(
                        id=asset_id,
                        capability_id="word_template",
                        slot_key="word_template_library",
                        filename=f"template-{index}.docx",
                        content_type="application/octet-stream",
                        sha256=sha,
                        size=1,
                        object_key=f"capability-assets/{asset_id}",
                    )
                )
            async with sessions() as session:
                async with session.begin():
                    return await start_platform_candidate(
                        session,
                        runtime_id="r",
                        capability_id="word_template",
                        slot_key="word_template_library",
                        spec=PreparationSpec(
                            asset_slots=("word_template_library",),
                            config_fields=("preparation_hashes", "template_labels"),
                            asset_sha256_field="preparation_hashes",
                            public_config_fields=(
                                "preparation_hashes",
                                "template_labels",
                            ),
                            rules_version="1",
                        ),
                        config={
                            "preparation_hashes": hashes,
                            "template_labels": [
                                f"Template {index}" for index in range(len(hashes))
                            ],
                        },
                        staged=staged,
                    )

        word_first = await start_word(["a" * 64, "b" * 64])
        assert await complete(word_first, state="succeeded")
        async with sessions() as session:
            references, settings = await current_platform_results(
                session, runtime_id="r"
            )
            key = "word_template:platform:word_template_library"
            assert references[key].endswith("/result.json")
            assert settings[key]["preparation_hashes"] == ["a" * 64, "b" * 64]
            assert settings[key]["template_labels"] == ["Template 0", "Template 1"]
        word_replacement = await start_word(["c" * 64])
        async with sessions() as session:
            word_selection = await session.get(
                CapabilityPlatformSelectionRow,
                ("r", "word_template", "word_template_library"),
            )
            assert (
                word_selection is not None
                and word_selection.active_preparation_id == word_first.id
            )
        assert await complete(word_replacement, state="succeeded")
        async with sessions() as session:
            references, settings = await current_platform_results(
                session, runtime_id="r"
            )
            assert references[key].startswith(
                f"capability-results/{word_replacement.id}/"
            )
            assert settings[key]["preparation_hashes"] == ["c" * 64]
            retained_id = await session.scalar(
                select(CapabilityPreparationAssetRow.asset_id).where(
                    CapabilityPreparationAssetRow.preparation_id == word_replacement.id
                )
            )
            assert retained_id is not None

        new_id = str(uuid4())
        new_asset = StagedAsset(
            id=new_id,
            capability_id="word_template",
            slot_key="word_template_library",
            filename="new.docx",
            content_type="application/octet-stream",
            sha256="d" * 64,
            size=1,
            object_key=f"capability-assets/{new_id}",
        )
        word_spec = PreparationSpec(
            asset_slots=("word_template_library",),
            asset_sha256_field="preparation_hashes",
            rules_version="1",
        )
        async with sessions() as session:
            async with session.begin():
                with pytest.raises(StalePlatformSelectionError):
                    await start_platform_candidate(
                        session,
                        runtime_id="r",
                        capability_id="word_template",
                        slot_key="word_template_library",
                        spec=word_spec,
                        config={"preparation_hashes": ["c" * 64, "d" * 64]},
                        staged=[new_asset],
                        retained_asset_ids=[retained_id],
                        expected_active_preparation_id=word_first.id,
                        max_asset_count=8,
                    )
        async with sessions() as session:
            async with session.begin():
                with pytest.raises(ValueError, match="Too many"):
                    await start_platform_candidate(
                        session,
                        runtime_id="r",
                        capability_id="word_template",
                        slot_key="word_template_library",
                        spec=word_spec,
                        config={"preparation_hashes": ["c" * 64] + ["d" * 64] * 8},
                        staged=[new_asset] * 8,
                        retained_asset_ids=[retained_id],
                        expected_active_preparation_id=word_replacement.id,
                        max_asset_count=8,
                    )
        async with sessions() as session:
            async with session.begin():
                edited = await start_platform_candidate(
                    session,
                    runtime_id="r",
                    capability_id="word_template",
                    slot_key="word_template_library",
                    spec=word_spec,
                    config={"preparation_hashes": ["c" * 64, "d" * 64]},
                    staged=[new_asset],
                    retained_asset_ids=[retained_id],
                    expected_active_preparation_id=word_replacement.id,
                    max_asset_count=8,
                )
        async with sessions() as session:
            linked = (
                (
                    await session.execute(
                        select(CapabilityPreparationAssetRow.asset_id)
                        .where(
                            CapabilityPreparationAssetRow.preparation_id == edited.id
                        )
                        .order_by(CapabilityPreparationAssetRow.position)
                    )
                )
                .scalars()
                .all()
            )
            assert linked == [retained_id, new_id]
    finally:
        await engine.dispose()
        with sync_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        sync_engine.dispose()
