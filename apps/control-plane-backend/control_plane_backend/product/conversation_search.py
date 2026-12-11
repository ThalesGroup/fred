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
from datetime import timezone
from urllib.parse import quote

import httpx
from fred_core.common import TeamId
from fred_core.history.conversation_search import (
    CONVERSATION_SEARCH_BATCH,
    ConversationSearchMatch,
    RuntimeConversationSearch,
)
from pydantic import TypeAdapter, ValidationError

from control_plane_backend.product.dependencies import ProductServiceDependencies
from control_plane_backend.product.schemas import (
    ConversationSearchCursor,
    ConversationSearchRequest,
    ConversationSearchResponse,
    ConversationSearchResult,
)

_MATCHES = TypeAdapter(list[ConversationSearchMatch])


async def search_conversations(
    *,
    team_id: TeamId,
    user_id: str,
    authorization: str | None,
    request: ConversationSearchRequest,
    deps: ProductServiceDependencies,
) -> ConversationSearchResponse:
    """Search one page of this owner's conversations in their recorded runtimes."""
    before = (
        (request.before.created_at.astimezone(timezone.utc), request.before.session_id)
        if request.before is not None
        else None
    )
    candidates = await deps.get_session_metadata_store().conversation_search_page(
        team_id, user_id, limit=CONVERSATION_SEARCH_BATCH + 1, before=before
    )
    page = candidates[:CONVERSATION_SEARCH_BATCH]
    if not page:
        return ConversationSearchResponse(results=[])

    runtime_urls = {
        source.runtime_id: str(source.base_url).rstrip("/")
        for source in deps.configuration.platform.runtime_catalog_sources
        if source.enabled and source.base_url
    }
    by_runtime: dict[str, list[str]] = defaultdict(list)
    unavailable = False
    for candidate in page:
        url = runtime_urls.get(candidate.runtime_id) if candidate.runtime_id else None
        if url is None:
            unavailable = True
        else:
            by_runtime[url].append(candidate.session_id)

    client = deps.get_runtime_http_client()
    slots = asyncio.Semaphore(4)
    scope_path = quote(str(team_id), safe="")

    async def lookup(url: str, ids: list[str]) -> list[ConversationSearchMatch] | None:
        body = RuntimeConversationSearch(query=request.query, session_ids=ids)
        try:
            async with asyncio.timeout(5), slots:
                response = await client.post(
                    f"{url}/agents/internal/teams/{scope_path}/conversation-search",
                    headers={"Authorization": authorization} if authorization else None,
                    json=body.model_dump(mode="json"),
                    follow_redirects=False,
                )
                response.raise_for_status()
                result = _MATCHES.validate_json(response.content)
        except (httpx.HTTPError, TimeoutError, ValidationError):
            return None
        requested = set(ids)
        return [match for match in result if match.session_id in requested]

    matches = {}
    for batch in await asyncio.gather(
        *(lookup(url, ids) for url, ids in by_runtime.items())
    ):
        if batch is None:
            unavailable = True
        else:
            matches.update((match.session_id, match) for match in batch)

    next_page = None
    if len(candidates) > len(page):
        last = page[-1]
        created_at = last.created_at
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=timezone.utc)
        next_page = ConversationSearchCursor(
            created_at=created_at, session_id=last.session_id
        )

    return ConversationSearchResponse(
        results=[
            ConversationSearchResult(
                **matches[candidate.session_id].model_dump(),
                agent_instance_id=candidate.agent_instance_id,
                agent_display_name=candidate.agent_display_name,
                title=candidate.title,
            )
            for candidate in page
            if candidate.session_id in matches
        ],
        next_page=next_page,
        history_unavailable=unavailable,
    )
