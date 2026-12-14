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

import asyncio
from collections import defaultdict
from typing import Annotated
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fred_core import KeycloakUser, require_own_credential
from fred_core.common import TeamId
from fred_core.history.conversation_search import (
    ConversationSearchMatch,
    RuntimeConversationSearch,
)
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.security.fork_workload import loopback_service, uses_loopback_credential
from fred_sdk.contracts.execution import is_managed_fork_session_id
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.exc import DBAPIError

from .context import PodApplicationContext
from .dependencies import get_pod_container

router = APIRouter(include_in_schema=False)
_ALLOWED_IDS = TypeAdapter(list[str])


@router.post("/agents/internal/teams/{team_id}/conversation-search")
async def search_owned_history(
    team_id: TeamId,
    search: RuntimeConversationSearch,
    request: Request,
    response: Response,
    container: Annotated[PodApplicationContext, Depends(get_pod_container)],
    caller: Annotated[KeycloakUser, Depends(require_own_credential)],
) -> list[ConversationSearchMatch]:
    """Authorize candidate IDs in the control plane and search with the caller's identity."""
    response.headers["Cache-Control"] = "no-store"
    history = container.get_history_store()
    config = container.configuration
    base_url = config.platform.control_plane_url
    if not isinstance(history, PostgresHistoryStore) or base_url is None:
        raise HTTPException(503, "conversation_search_unavailable")

    authorization = request.headers.get("Authorization")

    async def lookup() -> list[ConversationSearchMatch]:
        async with asyncio.timeout(2):
            scope_path = quote(str(team_id), safe="")
            permission = await container.get_control_plane_http_client().post(
                f"{str(base_url).rstrip('/')}/internal/teams/{scope_path}/searchable-conversations",
                json=search.session_ids,
                headers={"Authorization": authorization} if authorization else None,
                follow_redirects=False,
            )
            if permission.status_code in {401, 403, 404}:
                raise HTTPException(403, "conversation_search_denied")
            permission.raise_for_status()
            ids = sorted(
                set(search.session_ids).intersection(
                    _ALLOWED_IDS.validate_json(permission.content)
                )
            )
        local_forks = (
            caller.uid == "admin"
            and loopback_service(config.ai.knowledge_flow_url)
            and uses_loopback_credential(
                config.security, config.storage.postgres.sqlite_path
            )
        )
        # Local fork copies belong to the runtime's anonymous history owner.
        by_history_owner: defaultdict[str, list[str]] = defaultdict(list)
        for session_id in ids:
            owner = (
                "unknown"
                if local_forks and is_managed_fork_session_id(session_id)
                else caller.uid
            )
            by_history_owner[owner].append(session_id)

        matches: list[ConversationSearchMatch] = []
        for owner, session_ids in by_history_owner.items():
            matches.extend(
                await history.search_conversations(
                    session_ids, owner, str(team_id), search.query
                )
            )
        return matches

    try:
        return await container.conversation_search_work.run(
            lookup, timeout=4, queue_timeout=0.25
        )
    except (httpx.HTTPError, TimeoutError, ValidationError, DBAPIError) as exc:
        raise HTTPException(503, "conversation_search_unavailable") from exc
