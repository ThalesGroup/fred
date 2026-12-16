"""Typed historical resources never rewrite arbitrary model/user payloads."""

from dataclasses import replace
from uuid import uuid4

import pytest
from fred_core.history.history_models import SessionHistoryRow
from fred_runtime.runtime_support.conversation_fork import plan_runtime_fork
from fred_runtime.runtime_support.conversation_fork_resources import (
    ForkFileMapping,
    ForkFileReference,
    ForkResources,
)
from fred_sdk.contracts.context import (
    ImageReference,
    LinkPart,
    PublishedArtifact,
    ToolInvocationResult,
)
from langchain_core.messages import AIMessage, ToolMessage
from sqlalchemy import delete, select, text, update
from test_conversation_fork import (  # noqa: F401
    ASSOCIATION,
    OTHER,
    SESSION,
    copy,
    seed,
    target_count,
)

pytest_plugins = ["test_conversation_fork"]
pytestmark = pytest.mark.asyncio


def url(session, document):
    return f"https://fred.test/api/control/spaces/{ASSOCIATION['space_id']}/sessions/{session}/files/{document}/content"


def arguments(lease):
    return dict(
        source=SESSION,
        target=OTHER,
        exchange_id="exchange-1",
        association=ASSOCIATION,
        active_turn=lease,
    )


async def test_typed_resources_atomic_replay_and_recursion(sqlite):
    await _typed_resources(sqlite)


@pytest.mark.integration_postgres
async def test_typed_resources_postgres(database):
    control, engine = database
    await _typed_resources(engine, control)


async def _typed_resources(sqlite, control=None):
    cp, history, lease, _, thread = await seed(sqlite)
    (
        document,
        version,
        attachment,
        attached_version,
        target_doc,
        target_version,
        attached_target,
        attached_target_version,
    ) = [str(uuid4()) for _ in range(8)]
    literal = f"Do not replace {document} or {url(SESSION, document)}"
    link = LinkPart(
        href=url(SESSION, document), document_uid=document, content_id=version
    )
    image = ImageReference(
        document_id=attachment,
        content_id=attached_version,
        name="photo.png",
        mime="image/png",
    )
    tool = ToolMessage(
        content=literal,
        tool_call_id="call",
        artifact=ToolInvocationResult(
            tool_ref="test", ui_parts=(link,), image_reference=image
        ),
    )
    ai = AIMessage(
        content=literal,
        tool_calls=[
            {
                "name": "test",
                "args": {
                    "href": url(SESSION, document),
                    "type": "link",
                    "document_uid": document,
                },
                "id": "call",
                "type": "tool_call",
            }
        ],
    )
    value_type, value_blob = cp.serde.dumps_typed([ai, tool])
    card = dict(
        type="writable_document",
        document_id="local-document",
        title="Original",
        content_md=literal,
        updated_by="user",
        updated_at="2026-01-01T00:00:00+00:00",
    )
    async with sqlite.begin() as conn:
        await conn.execute(
            update(cp.blobs_table)
            .where(
                cp.blobs_table.c.thread_id == thread,
                cp.blobs_table.c.channel == "messages",
                cp.blobs_table.c.version == "1",
            )
            .values(value_type=value_type, value_blob=value_blob)
        )
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION, SessionHistoryRow.rank < 2)
            .values(
                fork_files_json=[
                    {"document_id": attachment, "content_id": attached_version}
                ]
            )
        )
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION, SessionHistoryRow.rank == 1)
            .values(
                parts_json=[{"type": "text", "text": literal}],
                metadata_json={
                    "extras": {
                        "attachments": [image.model_dump(mode="json")],
                        "image_reference": image.model_dump(mode="json"),
                    },
                    "ui_parts": [
                        link.model_dump(mode="json"),
                        card,
                        {
                            "type": "link",
                            "href": "https://drive.test/unchanged",
                            "document_uid": document,
                        },
                    ],
                    "sources": [
                        {
                            "uid": document,
                            "preview_url": f"/documents/{document}",
                            "content": literal,
                        }
                    ],
                },
            )
        )
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION, SessionHistoryRow.rank == 2)
            .values(
                metadata_json={
                    "ui_parts": [
                        {
                            **card,
                            "content_md": "Future",
                            "updated_at": "2026-02-01T00:00:00+00:00",
                        }
                    ]
                }
            )
        )
    plan = await plan_runtime_fork(cp, history, **arguments(lease))
    assert plan.attachments_complete
    assert plan.files == {
        ForkFileReference(document, version),
        ForkFileReference(attachment, attached_version),
    }
    assert plan.writable_documents["local-document"]["content_md"] == literal
    mappings = (
        ForkFileMapping(
            ForkFileReference(document, version), "copied", target_doc, target_version
        ),
        ForkFileMapping(
            ForkFileReference(attachment, attached_version),
            "copied",
            attached_target,
            attached_target_version,
        ),
    )
    restored = []

    async def restore(session, target, owner, snapshots):
        restored.extend(snapshots)
        assert target == OTHER and owner == "alice"

    receipt = await copy(
        cp,
        history,
        lease,
        resource_plan=plan,
        file_mappings=mappings,
        restore_writable=restore,
    )
    assert receipt.resources_hash == plan.digest(mappings)
    assert restored == [card]
    async with sqlite.connect() as conn:
        row = (
            await conn.execute(
                select(SessionHistoryRow.__table__).where(
                    SessionHistoryRow.session_id == OTHER, SessionHistoryRow.rank == 1
                )
            )
        ).one()
        assert row.parts_json == [{"type": "text", "text": literal}]
        assert row.metadata_json["ui_parts"][0]["document_uid"] == target_doc
        assert (
            row.metadata_json["ui_parts"][2]["href"] == "https://drive.test/unchanged"
        )
        assert row.metadata_json["sources"][0]["uid"] == target_doc
        assert row.metadata_json["sources"][0]["content"] == literal
        expected_image = {
            "document_id": attached_target,
            "content_id": attached_target_version,
            "name": "photo.png",
            "mime": "image/png",
        }
        assert row.metadata_json["extras"]["attachments"] == [expected_image]
        assert row.metadata_json["extras"]["image_reference"] == expected_image
        assert row.fork_files_json == [
            {"document_id": attached_target, "content_id": attached_target_version}
        ]
    checkpoint = await cp.aget_tuple({"configurable": {"thread_id": OTHER}})
    assert checkpoint is not None
    copied_ai, copied_tool = checkpoint.checkpoint["channel_values"]["messages"]
    assert copied_ai == ai and copied_tool.content == literal
    assert copied_tool.artifact["ui_parts"][0]["document_uid"] == target_doc
    assert copied_tool.artifact["image_reference"] == expected_image
    async with sqlite.begin() as conn:
        await conn.execute(
            delete(SessionHistoryRow).where(SessionHistoryRow.session_id == SESSION)
        )
    assert (
        await copy(
            cp,
            history,
            lease,
            resource_plan=plan,
            file_mappings=tuple(reversed(mappings)),
        )
        == receipt
    )
    with pytest.raises(ValueError, match="receipt_mismatch"):
        await copy(
            cp,
            history,
            lease,
            resource_plan=plan,
            file_mappings=(
                replace(mappings[0], target_document_id=str(uuid4())),
                mappings[1],
            ),
        )
    await lease.release()
    from fred_runtime.runtime_support.active_turn import ActiveTurnStore

    third = str(uuid4())
    if control is not None:
        async with control.begin() as conn:
            await conn.execute(
                text("INSERT INTO session_metadata VALUES (:id)"), {"id": third}
            )
    next_lease = await ActiveTurnStore(sqlite).take(third)
    assert next_lease is not None
    next_plan = await plan_runtime_fork(
        cp,
        history,
        source=OTHER,
        target=third,
        exchange_id="exchange-1",
        association=ASSOCIATION,
        active_turn=next_lease,
    )
    assert (
        ForkFileReference(attached_target, attached_target_version) in next_plan.files
    )
    assert ForkFileReference(target_doc, target_version) in next_plan.files
    await next_lease.release()


async def test_resource_failure_rolls_back_whole_copy(sqlite):
    cp, history, lease, _, _ = await seed(sqlite)
    card = dict(
        type="writable_document",
        document_id="local",
        title="T",
        content_md="Old",
        updated_by="agent",
        updated_at="2026-01-01T00:00:00+00:00",
    )
    async with sqlite.begin() as conn:
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION, SessionHistoryRow.rank == 1)
            .values(metadata_json={"ui_parts": [card]})
        )
    plan = await plan_runtime_fork(cp, history, **arguments(lease))
    assert not plan.attachments_complete

    async def fail(*args):
        raise ValueError("restore failed")

    with pytest.raises(ValueError, match="restore failed"):
        await copy(
            cp,
            history,
            lease,
            resource_plan=plan,
            file_mappings=(),
            restore_writable=fail,
        )
    assert await target_count(sqlite) == 0
    assert await cp.aget_tuple({"configurable": {"thread_id": OTHER}}) is None
    await lease.release()


async def test_missing_and_shared_references_are_explicit():
    document, version = str(uuid4()), str(uuid4())
    ref = ForkFileReference(document, version)
    missing = ForkResources(
        SESSION, OTHER, ASSOCIATION["space_id"], (ForkFileMapping(ref, "unavailable"),)
    )
    part = {
        "type": "link",
        "href": url(SESSION, document),
        "document_uid": document,
        "content_id": version,
        "title": "Report",
    }
    mapped = missing.part(part)
    assert mapped["href"] is None and mapped["document_uid"] is None
    assert mapped["title"] == "Report"
    shared = {**part, "href": "https://drive.test/files/" + document}
    assert missing.part(shared) == shared
    assert (
        PublishedArtifact(key="key", file_name="file", size=1, content_id=version)
        .to_link_part()
        .content_id
        == version
    )
    with pytest.raises(ValueError, match="mapping_missing"):
        ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], ()).part(part)


async def test_preview_mapping_proves_legacy_primary_version():
    doc, preview, primary, new_doc, new_preview, new_primary = [
        str(uuid4()) for _ in range(6)
    ]
    refs = (ForkFileReference(doc, None), ForkFileReference(doc, preview, "preview"))
    mappings = (
        ForkFileMapping(refs[0], "copied", new_doc, new_primary, primary),
        ForkFileMapping(refs[1], "copied", new_doc, new_preview, primary, new_primary),
    )
    resources = ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], mappings)
    card = dict(
        type="ppt_preview",
        preview_id=doc,
        version=preview,
        pptx_download_url=url(SESSION, doc),
        pdf_download_url=url(SESSION, doc).removesuffix("content") + "preview",
    )
    mapped = resources.part(card)
    assert mapped["content_id"] == new_primary and mapped["version"] == new_preview
    assert mapped["preview_id"] == new_doc
    with pytest.raises(ValueError, match="version_missing"):
        ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], mappings[:1])


async def test_missing_preview_preserves_download_and_source_text():
    doc, primary, preview, copied_doc, copied_content = [str(uuid4()) for _ in range(5)]
    mappings = (
        ForkFileMapping(
            ForkFileReference(doc, primary), "copied", copied_doc, copied_content
        ),
        ForkFileMapping(ForkFileReference(doc, preview, "preview"), "unavailable"),
    )
    resources = ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], mappings)
    card = dict(
        type="spreadsheet_preview",
        document_id=doc,
        content_id=primary,
        preview_content_id=preview,
        xlsx_download_url=url(SESSION, doc),
        preview_url=url(SESSION, doc).removesuffix("content") + "preview",
        file_name="Workbook.xlsx",
    )
    degraded = resources.part(card)
    assert degraded["type"] == "link" and degraded["document_uid"] == copied_doc
    assert degraded["href"] == url(OTHER, copied_doc)
    missing = ForkResources(
        SESSION,
        OTHER,
        ASSOCIATION["space_id"],
        (ForkFileMapping(ForkFileReference(doc, primary), "unavailable"),),
    )
    source = dict(
        uid=doc,
        content="Historical passage",
        page=12,
        title="Original",
        preview_url=f"/documents/{doc}",
        citation_url=f"/documents/{doc}#chunk=old",
        viewer_fragment="p=12&chunk=old",
    )
    copied_source = resources.sources([source])[0]
    assert copied_source["citation_url"] == f"/documents/{copied_doc}"
    assert copied_source["viewer_fragment"] is None and not copied_source["unavailable"]
    result = missing.sources([source])[0]
    assert (
        result["uid"] == doc
        and result["content"] == source["content"]
        and result["page"] == 12
    )
    assert (
        result["unavailable"]
        and result["preview_url"] is None
        and result["viewer_fragment"] is None
    )
    assert (
        missing.sources([{**source, "uid": str(uuid4())}])[0]["content"]
        == source["content"]
    )


async def test_resource_decode_is_bounded_before_history_materialization(
    sqlite, monkeypatch
):
    from fred_runtime.runtime_support import conversation_fork

    cp, history, lease, _, _ = await seed(sqlite)
    async with sqlite.begin() as conn:
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION, SessionHistoryRow.rank == 0)
            .values(metadata_json={"ui_parts": [], "large": "x" * 5000})
        )
    monkeypatch.setattr(conversation_fork, "_MAX_DECODE_BYTES", 4096)
    with pytest.raises(ValueError, match="decode_limit"):
        await plan_runtime_fork(cp, history, **arguments(lease))
    assert await target_count(sqlite) == 0
    await lease.release()


async def test_attachment_link_preserves_route_and_space():
    doc, version, target_doc, target_version = [str(uuid4()) for _ in range(4)]
    mapping = ForkFileMapping(
        ForkFileReference(doc, version), "copied", target_doc, target_version
    )
    resources = ForkResources(SESSION, OTHER, SESSION, (mapping,))
    part = LinkPart(
        document_uid=doc,
        content_id=version,
        href=f"/control-plane/v1/spaces/{SESSION}/sessions/{SESSION}/attachments/{doc}/content",
    )
    copied = resources.part(part)
    assert (
        copied.href
        == f"/control-plane/v1/spaces/{SESSION}/sessions/{OTHER}/attachments/{target_doc}/content"
    )
    citation = resources.part(
        LinkPart(document_uid=doc, href=f"/documents/{doc}#chunk=old")
    )
    assert citation.href == f"/documents/{target_doc}"


async def test_missing_legacy_preview_keeps_exact_parent_download():
    doc, primary, preview, copied_doc, copied_primary = [str(uuid4()) for _ in range(5)]
    mappings = (
        ForkFileMapping(
            ForkFileReference(doc, None), "copied", copied_doc, copied_primary, primary
        ),
        ForkFileMapping(
            ForkFileReference(doc, preview, "preview"),
            "unavailable",
            source_primary_content_id=primary,
            target_primary_content_id=copied_primary,
            target_primary_document_id=copied_doc,
        ),
    )
    resources = ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], mappings)
    card = dict(
        type="ppt_preview",
        preview_id=doc,
        version=preview,
        title="Original title",
        pptx_download_url=url(SESSION, doc),
        pdf_download_url=url(SESSION, doc).removesuffix("content") + "preview",
    )
    result = resources.part(card)
    assert result["type"] == "link" and result["title"] == "Original title"
    assert result["href"] == url(OTHER, copied_doc)
    assert result["content_id"] == copied_primary


async def test_image_metadata_and_tool_artifacts_share_copy_plan_and_nulls():
    import json

    doc, content, new_doc, new_content = [str(uuid4()) for _ in range(4)]
    reference = ImageReference(
        document_id=doc, content_id=content, name="photo.png", mime="image/png"
    )
    unavailable = reference.model_copy(update={"document_id": None, "content_id": None})
    metadata = {
        "extras": {
            "attachments": [reference.model_dump(), unavailable.model_dump()],
            "image_reference": reference.model_dump(),
        }
    }
    tool = ToolMessage(
        content="Image selected",
        tool_call_id="read",
        artifact=ToolInvocationResult(tool_ref="read_image", image_reference=reference),
    )
    planner = ForkResources(SESSION, OTHER, ASSOCIATION["space_id"])
    assert planner.metadata(metadata) == metadata
    planner.channel("messages", [tool])
    ref = ForkFileReference(doc, content)
    assert planner.plan.files == {ref}
    for mapping in (
        ForkFileMapping(ref, "copied", new_doc, new_content),
        ForkFileMapping(ref, "unavailable"),
    ):
        resources = ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], (mapping,))
        mapped = resources.metadata(metadata)
        copied_messages = resources.channel("messages", [tool])
        assert isinstance(copied_messages, list)
        copied_tool = copied_messages[0]
        assert isinstance(copied_tool, ToolMessage)
        assert isinstance(mapped, dict)
        expected = {
            **reference.model_dump(),
            "document_id": mapping.target_document_id,
            "content_id": mapping.target_content_id,
        }
        assert mapped["extras"]["attachments"] == [expected, unavailable.model_dump()]
        assert mapped["extras"]["image_reference"] == expected
        assert copied_tool.artifact.image_reference.model_dump() == expected
        assert copied_tool.content == tool.content
        assert doc not in json.dumps(mapped) and content not in json.dumps(mapped)
        assert reference.document_id == doc  # Retained source stays immutable.
        repeat = ForkResources(OTHER, str(uuid4()), ASSOCIATION["space_id"])
        repeat.metadata(mapped)
        repeat.channel("messages", [copied_tool])
        assert repeat.plan.files == (
            {ForkFileReference(new_doc, new_content)}
            if mapping.status == "copied"
            else set()
        )
    with pytest.raises(ValueError, match="mapping_missing"):
        ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], ()).metadata(metadata)


async def test_missing_image_fork_remains_unavailable_after_source_erasure(sqlite):
    from fred_runtime.runtime_support.active_turn import ActiveTurnStore

    cp, history, lease, _, _ = await seed(sqlite)
    doc, content = str(uuid4()), str(uuid4())
    metadata = {
        "extras": {
            "attachments": [
                {
                    "document_id": doc,
                    "content_id": content,
                    "name": "missing.png",
                    "mime": "image/png",
                }
            ]
        }
    }
    async with sqlite.begin() as conn:
        await conn.execute(
            update(SessionHistoryRow)
            .where(
                SessionHistoryRow.session_id == SESSION,
                SessionHistoryRow.rank < 2,
            )
            .values(metadata_json=metadata, fork_files_json=[])
        )
    plan = await plan_runtime_fork(cp, history, **arguments(lease))
    ref = ForkFileReference(doc, content)
    assert plan.files == {ref} and plan.attachments_complete
    await copy(
        cp,
        history,
        lease,
        resource_plan=plan,
        file_mappings=(ForkFileMapping(ref, "unavailable"),),
    )
    async with sqlite.begin() as conn:
        await conn.execute(
            delete(SessionHistoryRow).where(SessionHistoryRow.session_id == SESSION)
        )
        row = (
            await conn.execute(
                select(SessionHistoryRow.__table__).where(
                    SessionHistoryRow.session_id == OTHER,
                    SessionHistoryRow.rank == 0,
                )
            )
        ).one()
        assert row.metadata_json["extras"]["attachments"] == [
            {
                "document_id": None,
                "content_id": None,
                "name": "missing.png",
                "mime": "image/png",
            }
        ]
        assert row.fork_files_json == []
    await lease.release()
    third = str(uuid4())
    next_lease = await ActiveTurnStore(sqlite).take(third)
    assert next_lease is not None
    try:
        repeated = await plan_runtime_fork(
            cp,
            history,
            source=OTHER,
            target=third,
            exchange_id="exchange-1",
            association=ASSOCIATION,
            active_turn=next_lease,
        )
        assert repeated.files == set() and repeated.attachments_complete
    finally:
        await next_lease.release()
