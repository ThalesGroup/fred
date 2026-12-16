# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Search private conversation text under fresh history authorization."""

import asyncio
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fred_core import KeycloakUser
from fred_core.history.conversation_search import (
    ConversationSearchMatch,
    RuntimeConversationSearch,
)
from fred_core.history.postgres_history_store import PostgresHistoryStore
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError

from fred_runtime.app.history_access import (
    readable_history_sessions,
    require_history_person,
)
from fred_runtime.app.security import current_user
from fred_runtime.runtime_context import get_runtime_context

router = APIRouter(tags=["ConversationHistory"])


@router.post("/agents/spaces/{space_id}/sessions/search")
async def search_owned_history(
    space_id: UUID,
    search: RuntimeConversationSearch,
    request: Request,
    response: Response,
    caller: Annotated[KeycloakUser, Depends(current_user)],
) -> list[ConversationSearchMatch]:
    response.headers["Cache-Control"] = "no-store"
    try:
        authorization = request.headers.get("Authorization")
        person = require_history_person(caller, authorization)
        history = get_runtime_context().config.history_store
        if not isinstance(history, PostgresHistoryStore):
            raise HTTPException(503, "conversation_search_unavailable")
        async with asyncio.timeout(4):
            readable = await readable_history_sessions(
                list(dict.fromkeys(search.session_ids)),
                person,
                authorization,
            )
        return await history.search_conversations(
            readable, person.uid, str(space_id), search.query, limit=search.limit
        )
    except HTTPException as exc:
        exc.headers = {**(exc.headers or {}), "Cache-Control": "no-store"}
        raise
    except (TimeoutError, ValidationError, SQLAlchemyError):
        raise HTTPException(
            503,
            "conversation_search_unavailable",
            headers={"Cache-Control": "no-store"},
        ) from None
