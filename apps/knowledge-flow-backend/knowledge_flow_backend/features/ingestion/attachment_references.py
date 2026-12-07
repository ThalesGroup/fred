# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from fred_core.sql import make_session_factory
from sqlalchemy import text

from knowledge_flow_backend.application_context import ApplicationContext


def attachment_sessions():
    return make_session_factory(ApplicationContext.get_instance().get_pg_async_engine())


async def register_attachment_ingestion(document_uid: str, user_id: str, session_id: str) -> None:
    async with attachment_sessions()() as session, session.begin():
        await session.execute(
            text("""
            INSERT INTO session_attachment_ingestions (document_uid, user_id, session_id)
            VALUES (:uid, :user, :session)
        """),
            {"uid": document_uid, "user": user_id, "session": session_id},
        )


async def session_attachment_uids(
    session_id: str, user_id: str, team_id: str | None = None, *, document_uid: str | None = None
) -> set[str]:
    async with attachment_sessions()() as session:
        return set(
            await session.scalars(
                text("""
            SELECT a.document_uid
            FROM session_attachments a JOIN session_metadata s USING (session_id)
            WHERE a.session_id = :session_id AND s.user_id = :user_id
              AND (CAST(:team_id AS text) IS NULL OR s.team_id = :team_id)
              AND (CAST(:document_uid AS text) IS NULL OR a.document_uid = :document_uid)
              AND a.document_uid IS NOT NULL AND a.released_at IS NULL
              AND s.deleted_at IS NULL AND s.trace_erasing = false
            ORDER BY a.attachment_id LIMIT 10000
        """),
                {"session_id": session_id, "user_id": user_id, "team_id": team_id, "document_uid": document_uid},
            )
        )
