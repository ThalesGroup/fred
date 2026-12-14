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
from datetime import timezone
from urllib.parse import quote

import httpx
from fred_core.common import TeamId
from fred_core.history.conversation_search import (
    CONVERSATION_SEARCH_BATCH,
    AuthorizedConversationSearch,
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
from control_plane_backend.sessions.store import ConversationSearchCandidate

_MATCHES = TypeAdapter(list[ConversationSearchMatch])
SEARCH_TIMEOUT_SECONDS = 60


def _cursor(candidate: ConversationSearchCandidate) -> ConversationSearchCursor:
    created_at = candidate.created_at
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=timezone.utc)
    return ConversationSearchCursor(
        created_at=created_at, session_id=candidate.session_id
    )


async def search_conversations(
    *,
    team_id: TeamId,
    user_id: str,
    authorization: str | None,
    request: ConversationSearchRequest,
    deps: ProductServiceDependencies,
    is_disconnected: Callable[[], Awaitable[bool]] | None = None,
    on_progress: Callable[[ConversationSearchResponse], None] | None = None,
) -> ConversationSearchResponse:
    """Fill one result group, or serve a single candidate page for legacy clients."""
    sources = {
        source.runtime_id: source
        for source in deps.configuration.platform.runtime_catalog_sources
        if source.enabled and source.base_url
    }
    runtime_urls = {
        key: str(source.base_url).rstrip("/") for key, source in sources.items()
    }
    # An omitted limit keeps the original response contract during a rolling update.
    can_use_workload = request.limit is not None and (
        deps.fork_workload.loopback_only or deps.configuration.security.m2m.enabled
    )
    trusted_urls = {
        runtime_urls[key]
        for key, source in sources.items()
        if can_use_workload
        and deps.fork_workload.supports_runtime(
            source.preparation_client_id, runtime_urls[key]
        )
    }
    legacy_urls: set[str] = set()
    workload_authorization: str | None = None
    client = deps.get_runtime_http_client()
    store = deps.get_session_metadata_store()
    slots = asyncio.Semaphore(4)
    scope_path = quote(str(team_id), safe="")
    cursor = request.before
    results: list[ConversationSearchResult] = []
    history_unavailable = False

    def snapshot() -> ConversationSearchResponse:
        return ConversationSearchResponse(
            results=results.copy(),
            next_page=cursor,
            history_unavailable=history_unavailable,
        )

    if on_progress is not None:
        on_progress(snapshot())

    async def lookup(
        url: str, ids: list[str], remaining: int | None
    ) -> list[ConversationSearchMatch] | None:
        path = f"{url}/agents/internal/teams/{scope_path}/conversation-search"
        try:
            async with asyncio.timeout(5), slots:
                response = None
                if (
                    remaining is not None
                    and workload_authorization is not None
                    and url in trusted_urls
                    and url not in legacy_urls
                ):
                    body = AuthorizedConversationSearch(
                        query=request.query,
                        session_ids=ids,
                        owner_user_id=user_id,
                        limit=remaining,
                    )
                    response = await client.post(
                        f"{path}/authorized",
                        headers={"Authorization": workload_authorization},
                        json=body.model_dump(mode="json"),
                        follow_redirects=False,
                    )
                    if response.status_code in {401, 403, 404}:
                        legacy_urls.add(url)
                        response = None
                if response is None:
                    response = await client.post(
                        path,
                        headers={"Authorization": authorization}
                        if authorization
                        else None,
                        json=RuntimeConversationSearch(
                            query=request.query, session_ids=ids
                        ).model_dump(mode="json"),
                        follow_redirects=False,
                    )
                response.raise_for_status()
                result = _MATCHES.validate_json(response.content)
        except (httpx.HTTPError, TimeoutError, ValidationError):
            return None
        requested = set(ids)
        return [match for match in result if match.session_id in requested]

    while True:
        if is_disconnected is not None and await is_disconnected():
            break
        before = (
            (cursor.created_at.astimezone(timezone.utc), cursor.session_id)
            if cursor is not None
            else None
        )
        candidates = await store.conversation_search_page(
            team_id, user_id, limit=CONVERSATION_SEARCH_BATCH + 1, before=before
        )
        page = candidates[:CONVERSATION_SEARCH_BATCH]
        if not page:
            cursor = None
            break

        by_runtime: defaultdict[str, list[str]] = defaultdict(list)
        page_unavailable = False
        for candidate in page:
            url = (
                runtime_urls.get(candidate.runtime_id) if candidate.runtime_id else None
            )
            if url is None:
                page_unavailable = True
            else:
                by_runtime[url].append(candidate.session_id)

        if workload_authorization is None:
            target = next((url for url in by_runtime if url in trusted_urls), None)
            if target is not None:
                try:
                    workload_authorization = await deps.fork_workload.bearer(
                        target, deps.get_service_bearer
                    )
                except (httpx.HTTPError, RuntimeError, ValueError):
                    # The compatibility route still verifies each ID with the control plane.
                    trusted_urls.clear()

        remaining = request.limit - len(results) if request.limit is not None else None
        matches: dict[str, ConversationSearchMatch] = {}
        for batch in await asyncio.gather(
            *(lookup(url, ids, remaining) for url, ids in by_runtime.items())
        ):
            if batch is None:
                page_unavailable = True
            else:
                matches.update((match.session_id, match) for match in batch)

        has_older = len(candidates) > len(page)
        history_unavailable |= page_unavailable
        cursor = _cursor(page[-1]) if has_older else None
        for candidate in page:
            match = matches.get(candidate.session_id)
            if match is None:
                continue
            results.append(
                ConversationSearchResult(
                    **match.model_dump(),
                    agent_instance_id=candidate.agent_instance_id,
                    agent_display_name=candidate.agent_display_name,
                    title=candidate.title,
                )
            )
            if len(results) == request.limit:
                # The rest of this lot can contain matches omitted from this group.
                cursor = (
                    _cursor(candidate) if has_older or candidate != page[-1] else None
                )
                break
        if on_progress is not None:
            on_progress(snapshot())
        if request.limit is None or len(results) == request.limit or cursor is None:
            break

    return snapshot()
