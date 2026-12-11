# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Reply-bound Word editing state; binary objects belong to the conversation."""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Mapping
from datetime import datetime
from typing import Literal

from fred_sdk.contracts.capability.fork import (
    FORK_MAX_BYTES,
    FORK_MAX_OBJECTS,
    FORK_MAX_STATE_BYTES,
    CapabilityForkState,
    write_fork_object,
)
from pydantic import BaseModel, ConfigDict, JsonValue
from sqlalchemy import LargeBinary, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .preparation import objects
from .store import (
    WordTemplateAnalysis,
    WordTemplateBatch,
    WordTemplateImage,
    WordTemplateSession,
    WordTemplateSnapshot,
    _default_sessionmaker,
)


class _Record(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Batch(_Record):
    seq: int
    operations: list[dict[str, JsonValue]]
    author: Literal["model", "collaborator"]
    created_at: datetime


class _Image(_Record):
    image_id: str
    sha256: str
    filename: str
    content_type: str
    size: int
    context_text: str | None
    created_at: datetime


class _State(_Record):
    template_key: str
    base: str
    team_id: str | None
    pinned_at: datetime | None
    updated_at: datetime
    batches: list[_Batch]
    images: list[_Image]
    analysis: str | None
    analysis_created_at: datetime | None


async def capture(
    session_id: str, user_id: str, agent_instance_id: str
) -> CapabilityForkState | None:
    """Freeze materialized rows under their writer lock, then write objects outside SQL."""
    async with _default_sessionmaker()() as sql, sql.begin():
        row = await sql.scalar(
            select(WordTemplateSession)
            .where(WordTemplateSession.session_id == session_id)
            .with_for_update()
        )
        if row is None or row.template_key is None:
            return None
        if row.user_id != user_id or row.agent_instance_id != agent_instance_id:
            raise ValueError("Word fork ownership mismatch")
        # Inspect sizes before loading deferred base bytes or unbounded logs/images.
        base_size = await sql.scalar(
            select(func.length(WordTemplateSession.base_content)).where(
                WordTemplateSession.session_id == session_id
            )
        )
        if base_size is None:
            return None  # No independently editable state was materialized.

        def text_size(column):
            return (
                func.octet_length(column)
                if sql.get_bind().dialect.name == "postgresql"
                else func.length(cast(column, LargeBinary))
            )

        binary_size, state_size, count = int(base_size), 0, 0
        for table, columns in (
            (WordTemplateBatch, [WordTemplateBatch.operations]),
            (
                WordTemplateImage,
                [WordTemplateImage.filename, WordTemplateImage.context_text],
            ),
        ):
            size = sum(func.coalesce(text_size(column), 0) for column in columns)
            rows, length = (
                await sql.execute(
                    select(func.count(), func.coalesce(func.sum(size), 0)).where(
                        table.session_id == session_id
                    )
                )
            ).one()
            count += rows
            state_size += length
        binary_size += int(
            await sql.scalar(
                select(
                    func.coalesce(func.sum(func.length(WordTemplateImage.content)), 0)
                ).where(WordTemplateImage.session_id == session_id)
            )
            or 0
        )
        analysis_size = await sql.scalar(
            select(
                func.coalesce(func.sum(text_size(WordTemplateAnalysis.analysis)), 0)
            ).where(
                WordTemplateAnalysis.template_key.startswith(
                    f"{session_id}:", autoescape=True
                )
            )
        )
        if (
            binary_size > FORK_MAX_BYTES
            or state_size + int(analysis_size or 0) > FORK_MAX_STATE_BYTES
            or count > FORK_MAX_OBJECTS
        ):
            raise ValueError("Word fork state exceeds its bound")
        base = await sql.scalar(
            select(WordTemplateSession.base_content).where(
                WordTemplateSession.session_id == session_id
            )
        )
        assert base is not None
        base_sha = await asyncio.to_thread(lambda: hashlib.sha256(base).hexdigest())
        batches = (
            await sql.scalars(
                select(WordTemplateBatch)
                .where(WordTemplateBatch.session_id == session_id)
                .order_by(WordTemplateBatch.seq)
            )
        ).all()
        images = (
            await sql.scalars(
                select(WordTemplateImage)
                .where(WordTemplateImage.session_id == session_id)
                .order_by(WordTemplateImage.created_at, WordTemplateImage.image_id)
            )
        ).all()
        analysis = await sql.scalar(
            select(WordTemplateAnalysis).where(
                WordTemplateAnalysis.template_key == f"{session_id}:{base_sha}"
            )
        )
        state = _State(
            template_key=row.template_key,
            base=base_sha,
            team_id=row.team_id,
            pinned_at=row.pinned_at,
            updated_at=row.updated_at,
            analysis=analysis.analysis if analysis else None,
            analysis_created_at=analysis.created_at if analysis else None,
            batches=[
                _Batch.model_validate(
                    dict(
                        seq=b.seq,
                        operations=json.loads(b.operations),
                        author=b.author,
                        created_at=b.created_at,
                    )
                )
                for b in batches
            ],
            images=[_Image.model_validate(i, from_attributes=True) for i in images],
        )
        blobs = {base_sha: base}
        for image in images:
            image_sha = await asyncio.to_thread(
                lambda: hashlib.sha256(image.content).hexdigest()
            )
            if image_sha != image.sha256 or len(image.content) != image.size:
                raise ValueError("Word fork image changed")
            blobs[image.sha256] = image.content
    snapshot = CapabilityForkState(
        state=state.model_dump(mode="json"),
        objects={sha: len(data) for sha, data in blobs.items()},
    )
    for data in blobs.values():
        await write_fork_object(objects(), session_id, data)
    return snapshot


async def restore(
    sql: AsyncSession,
    session_id: str,
    user_id: str,
    agent_instance_id: str,
    snapshot: CapabilityForkState,
    object_bytes: Mapping[str, bytes],
) -> None:
    """Restore into an empty target within the runtime's history transaction."""
    state = _State.model_validate(snapshot.state)
    wanted = {state.base, *(image.sha256 for image in state.images)}
    if (
        set(snapshot.objects) != wanted
        or not wanted.issubset(object_bytes)
        or [b.seq for b in state.batches] != list(range(1, len(state.batches) + 1))
        or len({i.image_id for i in state.images}) != len(state.images)
        or (state.analysis is None) != (state.analysis_created_at is None)
    ):
        raise ValueError("Word fork state is inconsistent")
    for sha in wanted:
        content = object_bytes[sha]
        actual_sha = await asyncio.to_thread(
            lambda: hashlib.sha256(content).hexdigest()
        )
        if len(content) != snapshot.objects[sha] or actual_sha != sha:
            raise ValueError("Word fork object changed")
    for image in state.images:
        if image.size != snapshot.objects[image.sha256]:
            raise ValueError("Word fork image size mismatch")
    for table in (
        WordTemplateSession,
        WordTemplateBatch,
        WordTemplateImage,
        WordTemplateSnapshot,
    ):
        if (
            await sql.scalar(
                select(table.session_id).where(table.session_id == session_id).limit(1)
            )
            is not None
        ):
            raise ValueError("Word fork target already exists")
    if (
        await sql.scalar(
            select(WordTemplateAnalysis.template_key)
            .where(
                WordTemplateAnalysis.template_key.startswith(
                    f"{session_id}:", autoescape=True
                )
            )
            .limit(1)
        )
        is not None
    ):
        raise ValueError("Word fork target already exists")
    sql.add(
        WordTemplateSession(
            session_id=session_id,
            user_id=user_id,
            agent_instance_id=agent_instance_id,
            team_id=state.team_id,
            template_key=state.template_key,
            base_content=object_bytes[state.base],
            pinned_at=state.pinned_at,
            updated_at=state.updated_at,
        )
    )
    sql.add_all(
        [
            WordTemplateBatch(
                session_id=session_id,
                seq=b.seq,
                author=b.author,
                created_at=b.created_at,
                operations=json.dumps(b.operations, ensure_ascii=False),
            )
            for b in state.batches
        ]
    )
    sql.add_all(
        [
            WordTemplateImage(
                session_id=session_id,
                **i.model_dump(),
                content=object_bytes[i.sha256],
            )
            for i in state.images
        ]
    )
    if state.analysis is not None:
        sql.add(
            WordTemplateAnalysis(
                template_key=f"{session_id}:{state.base}",
                analysis=state.analysis,
                created_at=state.analysis_created_at,
            )
        )
    await sql.flush()
