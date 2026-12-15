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
from collections.abc import Awaitable, Callable
from typing import Annotated
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fred_core import KeycloakUser, require_own_credential
from fred_core.common import TeamId
from fred_core.history.conversation_search import (
    AuthorizedConversationSearch,
    ConversationSearchMatch,
    RuntimeConversationSearch,
)
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.security.fork_workload import ForkWorkload, loopback_service
from fred_core.security.oidc import require_own_credential_or_service
from fred_sdk.contracts.execution import is_managed_fork_session_id
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.exc import DBAPIError

from .context import PodApplicationContext
from .dependencies import get_pod_container

router = APIRouter(include_in_schema=False)
_ALLOWED_IDS = TypeAdapter(list[str])


def _conversation_workload(container: PodApplicationContext) -> ForkWorkload:
    config = container.configuration
    return ForkWorkload.from_config(
        config.security,
        config.storage.postgres.sqlite_path
        if loopback_service(config.ai.knowledge_flow_url)
        else None,
    )


async def _find_matches(
    container: PodApplicationContext,
    team_id: TeamId,
    owner_user_id: str,
    search: RuntimeConversationSearch,
    session_ids: list[str],
    *,
    limit: int | None = None,
) -> list[ConversationSearchMatch]:
    history = container.get_history_store()
    if not isinstance(history, PostgresHistoryStore):
        raise HTTPException(503, "conversation_search_unavailable")

    local_forks = (
        owner_user_id == "admin" and _conversation_workload(container).loopback_only
    )
    by_history_owner: defaultdict[str, list[str]] = defaultdict(list)
    for session_id in dict.fromkeys(session_ids):
        # Local fork copies belong to the runtime's anonymous history owner.
        owner = (
            "unknown"
            if local_forks and is_managed_fork_session_id(session_id)
            else owner_user_id
        )
        by_history_owner[owner].append(session_id)

    matches: list[ConversationSearchMatch] = []
    for owner, ids in by_history_owner.items():
        matches.extend(
            await history.search_conversations(
                ids, owner, str(team_id), search.query, limit=limit
            )
        )
    if limit is not None and len(by_history_owner) > 1:
        order = {session_id: index for index, session_id in enumerate(session_ids)}
        matches.sort(key=lambda match: order[match.session_id])
        return matches[:limit]
    return matches


async def _run_search(
    container: PodApplicationContext,
    operation: Callable[[], Awaitable[list[ConversationSearchMatch]]],
) -> list[ConversationSearchMatch]:
    try:
        return await container.conversation_search_work.run(
            operation, timeout=4, queue_timeout=0.25
        )
    except (httpx.HTTPError, TimeoutError, ValidationError, DBAPIError) as exc:
        raise HTTPException(503, "conversation_search_unavailable") from exc


@router.post("/agents/internal/teams/{team_id}/conversation-search/authorized")
async def search_authorized_history(
    team_id: TeamId,
    search: AuthorizedConversationSearch,
    request: Request,
    response: Response,
    container: Annotated[PodApplicationContext, Depends(get_pod_container)],
    caller: Annotated[KeycloakUser, Depends(require_own_credential_or_service)],
) -> list[ConversationSearchMatch]:
    """Search the bounded batch authorized by the trusted control-plane workload."""
    if not await _conversation_workload(container).accepts(request, caller):
        raise HTTPException(403, "conversation_search_service_required")
    response.headers["Cache-Control"] = "no-store"

    return await _run_search(
        container,
        lambda: _find_matches(
            container,
            team_id,
            search.owner_user_id,
            search,
            search.session_ids,
            limit=search.limit,
        ),
    )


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
    base_url = container.configuration.platform.control_plane_url
    if base_url is None:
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
            authorized = set(_ALLOWED_IDS.validate_json(permission.content))
        return await _find_matches(
            container,
            team_id,
            caller.uid,
            search,
            [
                session_id
                for session_id in search.session_ids
                if session_id in authorized
            ],
        )

    return await _run_search(container, lookup)
