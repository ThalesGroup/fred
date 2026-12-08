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

from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import cast

from fred_core.documents.session_attachments import lock_attachment_documents
from fred_core.sql import make_session_factory, use_session
from sqlalchemy import Table, delete, func, insert, literal, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from control_plane_backend.models.session_attachment_models import (
    SessionAttachmentIngestionRow,
    SessionAttachmentRow,
)
from control_plane_backend.models.session_metadata_models import SessionMetadataRow


class AttachmentRegistrationError(ValueError):
    pass


@dataclass
class SessionAttachmentRecord:
    """In-memory projection of one persisted session attachment summary."""

    session_id: str
    attachment_id: str
    name: str
    summary_md: str
    document_uid: str | None = None
    storage_key: str | None = None
    mime: str | None = None
    size_bytes: int | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    released_at: datetime | None = None


def _record(row: SessionAttachmentRow) -> SessionAttachmentRecord:
    return SessionAttachmentRecord(
        session_id=row.session_id,
        attachment_id=row.attachment_id,
        name=row.name,
        mime=row.mime,
        size_bytes=row.size_bytes,
        summary_md=row.summary_md,
        document_uid=row.document_uid,
        storage_key=row.storage_key,
        created_at=row.created_at,
        updated_at=row.updated_at,
        released_at=row.released_at,
    )


async def copy_fork_attachments(
    session: AsyncSession,
    source: str,
    target: str,
    attachments: list[SessionAttachmentRecord],
) -> None:
    if not attachments:
        return
    table = cast(Table, SessionAttachmentRow.__table__)
    identity = tuple_(table.c.attachment_id, table.c.created_at).in_(
        [
            (attachment.attachment_id, attachment.created_at)
            for attachment in attachments
        ]
    )
    eligible = (table.c.session_id == source) & identity & table.c.released_at.is_(None)
    await lock_attachment_documents(
        session,
        (
            record.document_uid
            for record in attachments
            if record.document_uid is not None
        ),
    )
    await session.execute(
        insert(table).from_select(
            [column.name for column in table.c],
            select(
                *(
                    literal(target) if column.name == "session_id" else column
                    for column in table.c
                )
            ).where(eligible),
        )
    )


class BaseSessionAttachmentStore(ABC):
    """Persistence contract for session-scoped attachment summaries."""

    @abstractmethod
    async def save(
        self, record: SessionAttachmentRecord, session: AsyncSession | None = None
    ) -> None:  # pragma: no cover - interface
        pass

    @abstractmethod
    async def list_for_session(
        self, session_id: str, session: AsyncSession | None = None
    ) -> list[SessionAttachmentRecord]:  # pragma: no cover - interface
        pass

    @abstractmethod
    async def delete(
        self, session_id: str, attachment_id: str, session: AsyncSession | None = None
    ) -> None:  # pragma: no cover - interface
        pass

    @abstractmethod
    async def delete_for_session(
        self, session_id: str, session: AsyncSession | None = None
    ) -> None:  # pragma: no cover - interface
        pass

    @abstractmethod
    async def count_for_sessions(
        self, session_ids: list[str], session: AsyncSession | None = None
    ) -> int:  # pragma: no cover - interface
        pass


class SessionAttachmentStore(BaseSessionAttachmentStore):
    """
    PostgreSQL-backed storage for session attachments.

    Why this class exists:
    - Swift needs the same persisted attachment summary behavior as `main`
      so chat attachments survive reloads and can be managed later
    - the only Swift-specific schema extension is `storage_key`, used for
      storage cleanup orchestration

    How to use it:
    - call `save()` after a successful upload + fast-ingest cycle
    - call `list_for_session()` to hydrate the drawer/source of truth
    - call `delete()` / `delete_for_session()` during explicit cleanup flows
    """

    def __init__(self, engine: AsyncEngine) -> None:
        self._sessions = make_session_factory(engine)

    async def save(
        self,
        record: SessionAttachmentRecord,
        session: AsyncSession | None = None,
        *,
        owner: tuple[str, str] | None = None,
    ) -> None:
        now = datetime.now(timezone.utc)
        row = SessionAttachmentRow(
            session_id=record.session_id,
            attachment_id=record.attachment_id,
            name=record.name,
            mime=record.mime,
            size_bytes=record.size_bytes,
            summary_md=record.summary_md,
            document_uid=record.document_uid,
            storage_key=record.storage_key,
            created_at=record.created_at or now,
            updated_at=record.updated_at or now,
        )
        async with use_session(self._sessions, session) as s:
            previous = None
            if owner is not None:
                conversation = await s.get(
                    SessionMetadataRow, record.session_id, with_for_update=True
                )
                if (
                    conversation is None
                    or (conversation.user_id, conversation.team_id) != owner
                    or conversation.deleted_at is not None
                    or conversation.trace_erasing
                    or (conversation.conversation_fork or {}).get("status")
                    in {"preparing", "failed"}
                ):
                    raise AttachmentRegistrationError(
                        "Conversation cannot receive attachments."
                    )
                previous = await s.get(
                    SessionAttachmentRow, (record.session_id, record.attachment_id)
                )
                if previous is not None and (
                    previous.document_uid != record.document_uid
                    or previous.released_at is not None
                ):
                    raise AttachmentRegistrationError(
                        "Attachment identifier already belongs to a different upload."
                    )
                if previous is not None:
                    row.created_at = previous.created_at
            if record.document_uid is not None:
                await lock_attachment_documents(s, [record.document_uid])
                if owner is not None and previous is None:
                    ingestion = await s.get(
                        SessionAttachmentIngestionRow, record.document_uid
                    )
                    if (
                        ingestion is None
                        or ingestion.deleting
                        or ingestion.user_id != owner[0]
                        or ingestion.session_id != record.session_id
                    ):
                        raise AttachmentRegistrationError(
                            "Attachment upload is unavailable for this conversation."
                        )
                if (
                    await s.scalar(
                        select(SessionAttachmentRow.attachment_id)
                        .where(
                            SessionAttachmentRow.document_uid == record.document_uid,
                            SessionAttachmentRow.released_at.is_not(None),
                        )
                        .limit(1)
                    )
                    is not None
                ):
                    raise AttachmentRegistrationError(
                        "An attachment pending cleanup cannot be registered."
                    )
            await s.merge(row)

    async def list_for_session(
        self,
        session_id: str,
        session: AsyncSession | None = None,
        *,
        include_released: bool = False,
    ) -> list[SessionAttachmentRecord]:
        async with use_session(self._sessions, session) as s:
            query = select(SessionAttachmentRow).where(
                SessionAttachmentRow.session_id == session_id
            )
            if not include_released:
                query = query.where(SessionAttachmentRow.released_at.is_(None))
            return [
                _record(row)
                for row in await s.scalars(
                    query.order_by(SessionAttachmentRow.created_at)
                )
            ]

    async def release(
        self, session_id: str, attachment_id: str
    ) -> tuple[bool, SessionAttachmentRecord | None]:
        async with self._sessions() as session, session.begin():
            key = (session_id, attachment_id)
            row = await session.get(SessionAttachmentRow, key)
            if row is None:
                return False, None
            if row.document_uid is None:
                await session.delete(row)
                return True, None
            await lock_attachment_documents(session, [row.document_uid])
            row = await session.get(
                SessionAttachmentRow, key, populate_existing=True, with_for_update=True
            )
            if row is None:
                return False, None
            if row.released_at is not None:
                return True, _record(row)
            if (
                await session.scalar(
                    select(SessionAttachmentRow.attachment_id)
                    .where(
                        SessionAttachmentRow.document_uid == row.document_uid,
                        SessionAttachmentRow.released_at.is_(None),
                        (SessionAttachmentRow.session_id != session_id)
                        | (SessionAttachmentRow.attachment_id != attachment_id),
                    )
                    .limit(1)
                )
                is not None
            ):
                await session.delete(row)
                return True, None
            row.released_at = datetime.now(timezone.utc)
            return True, _record(row)

    async def pending_releases(self) -> list[SessionAttachmentRecord]:
        async with self._sessions() as session:
            query = select(SessionAttachmentRow).where(
                SessionAttachmentRow.released_at <= datetime.now(timezone.utc)
            )
            rows = await session.scalars(
                query.order_by(SessionAttachmentRow.released_at).limit(10)
            )
            return [_record(row) for row in rows]

    async def finish_release(self, record: SessionAttachmentRecord) -> None:
        async with self._sessions() as session, session.begin():
            if record.document_uid is not None:
                await lock_attachment_documents(session, [record.document_uid])
                await session.execute(
                    delete(SessionAttachmentIngestionRow).where(
                        SessionAttachmentIngestionRow.document_uid
                        == record.document_uid,
                        SessionAttachmentIngestionRow.deleting.is_(True),
                    )
                )
            await session.execute(
                delete(SessionAttachmentRow).where(
                    SessionAttachmentRow.session_id == record.session_id,
                    SessionAttachmentRow.attachment_id == record.attachment_id,
                    SessionAttachmentRow.released_at.is_not(None),
                )
            )

    async def defer_release(self, record: SessionAttachmentRecord) -> None:
        async with self._sessions() as session, session.begin():
            await session.execute(
                update(SessionAttachmentRow)
                .where(
                    SessionAttachmentRow.session_id == record.session_id,
                    SessionAttachmentRow.attachment_id == record.attachment_id,
                    SessionAttachmentRow.released_at.is_not(None),
                )
                .values(released_at=datetime.now(timezone.utc) + timedelta(minutes=1))
            )

    async def delete(
        self, session_id: str, attachment_id: str, session: AsyncSession | None = None
    ) -> None:
        async with use_session(self._sessions, session) as s:
            await s.execute(
                delete(SessionAttachmentRow).where(
                    SessionAttachmentRow.session_id == session_id,
                    SessionAttachmentRow.attachment_id == attachment_id,
                )
            )

    async def delete_for_session(
        self, session_id: str, session: AsyncSession | None = None
    ) -> None:
        async with use_session(self._sessions, session) as s:
            await s.execute(
                delete(SessionAttachmentRow).where(
                    SessionAttachmentRow.session_id == session_id
                )
            )

    async def count_for_sessions(
        self, session_ids: list[str], session: AsyncSession | None = None
    ) -> int:
        if not session_ids:
            return 0
        async with use_session(self._sessions, session) as s:
            result = await s.execute(
                select(func.count())
                .select_from(SessionAttachmentRow)
                .where(SessionAttachmentRow.session_id.in_(session_ids))
                .where(SessionAttachmentRow.released_at.is_(None))
            )
            return result.scalar() or 0
