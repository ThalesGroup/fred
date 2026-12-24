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

"""`TeamWikiAdapter` — the wire boundary a stale-write fix has to cross intact.

The bug this guards against lived exactly here: a revision read from
control-plane has to reach `propose_edit` byte-for-byte, with nothing in
between recomputing it from "whatever is current now".
"""

from __future__ import annotations

import json
from typing import Any, cast

import httpx
import pytest
from fred_runtime.integrations.v2_runtime.adapters import TeamWikiAdapter
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.runtime import TeamWikiPortError, WikiFileUnreadableError

pytestmark = pytest.mark.asyncio


class _FakeResponse:
    def __init__(self, payload: Any) -> None:
        self._payload = payload
        self.content = b"1"
        self.status_code = 200

    def raise_for_status(self) -> None:
        return None

    def json(self) -> Any:
        return self._payload


class _RecordingClient:
    def __init__(self, response_payload: Any) -> None:
        self._response_payload = response_payload
        self.last_call: dict[str, Any] | None = None
        self.call_count = 0

    async def request(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str],
        json: Any = None,
        params: dict[str, str] | None = None,
        auth: httpx.Auth | object = httpx.USE_CLIENT_DEFAULT,
        follow_redirects: bool = False,
    ) -> _FakeResponse:
        self.call_count += 1
        self.last_call = {
            "method": method,
            "url": url,
            "headers": headers,
            "json": json,
            "params": params,
            "auth": auth,
        }
        return _FakeResponse(self._response_payload)


class _ScriptedClient:
    """Returns one queued payload per call, in order — for a test that needs
    control-plane state to change between two calls on the same adapter.

    A queued `httpx.Response` is returned as-is rather than wrapped, so its
    own `raise_for_status()` raises a real `httpx.HTTPStatusError` — for a
    test that needs a genuine server error (e.g. a 409) partway through a
    scripted sequence.
    """

    def __init__(self, payloads: list[Any]) -> None:
        self._payloads = list(payloads)

    async def request(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str],
        json: Any = None,
        params: dict[str, str] | None = None,
        auth: httpx.Auth | object = httpx.USE_CLIENT_DEFAULT,
    ) -> Any:
        item = self._payloads.pop(0)
        if isinstance(item, httpx.Response):
            return item
        return _FakeResponse(item)


def _conflict_response(
    *, current_revision_id: str, current_content_md: str
) -> httpx.Response:
    return httpx.Response(
        409,
        json={
            "detail": "the page changed since you read it",
            "current_revision_id": current_revision_id,
            "current_content_md": current_content_md,
        },
        request=httpx.Request("POST", "https://control-plane.internal/x"),
    )


def _binding() -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=RuntimeContext(
            session_id="s-1", team_id="team-1", space_id="space-1", access_token="tok"
        ),
        portable_context=PortableContext(
            request_id="request-1",
            correlation_id="correlation-1",
            actor="u-1",
            tenant="team-1",
            environment=PortableEnvironment.DEV,
        ),
    )


def _adapter(client: Any) -> TeamWikiAdapter:
    return TeamWikiAdapter(
        binding=_binding(),
        control_plane_url="https://control-plane.internal",
        http_client=client,
    )


async def test_person_token_401_is_forwarded_without_service_auth() -> None:
    binding = _binding()
    binding.runtime_context.access_token_expires_at = 0
    binding.runtime_context.refresh_token = "refresh-value"
    seen: list[str] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["Authorization"])
        return httpx.Response(401, request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(refuse)) as client:
        adapter = TeamWikiAdapter(
            binding=binding,
            control_plane_url="https://control-plane.internal",
            http_client=client,
        )
        with pytest.raises(TeamWikiPortError):
            await adapter.list_pages()

    assert seen == ["Bearer tok"]


async def test_read_page_preserves_the_revision_id_exactly() -> None:
    """The one field this correction added to the read side. It must survive
    the JSON round-trip unchanged — a stray strip/cast here would silently
    reintroduce the bug one layer up."""

    client = _RecordingClient(
        {
            "page": {"slug": "p", "title": "P"},
            "content_md": "body",
            "revision_id": "rev-abc123",
            "format": {"page_type": "procedure"},
        }
    )
    adapter = _adapter(client)

    page = await adapter.read_page("p")

    assert page.revision_id == "rev-abc123"
    assert page.page_type == "procedure"


@pytest.mark.parametrize("space_id", ["team-1", "project-1"])
async def test_read_page_citation_uses_canonical_space_and_returned_slug(
    space_id: str,
) -> None:
    client = _RecordingClient(
        {
            "page": {"slug": "règle / #1?", "title": "Never build a URL from me"},
            "content_md": "abcdef",
        }
    )
    binding = _binding()
    binding.runtime_context.space_id = space_id
    adapter = TeamWikiAdapter(
        binding=binding,
        control_plane_url="https://control-plane.internal",
        http_client=client,
    )

    first = await adapter.read_page("old-slug", max_chars=3)
    second = await adapter.read_page("old-slug", max_chars=3, offset=3)

    assert first.href == f"/team/{space_id}/wiki/r%C3%A8gle%20%2F%20%231%3F"
    assert second.href == first.href
    assert client.call_count == 1


async def test_read_page_slices_the_requested_window() -> None:
    """The control-plane GET has no window parameters — it always returns the
    page whole — so the adapter is the one place the `[offset:offset+max_chars]`
    contract has to hold, same as `DocumentMarkdownPort`'s adapters."""

    client = _RecordingClient(
        {
            "page": {"slug": "p", "title": "P"},
            "content_md": "0123456789",
            "revision_id": "rev-1",
        }
    )
    adapter = _adapter(client)

    page = await adapter.read_page("p", max_chars=4, offset=3)

    assert page.content_md == "3456"
    assert page.offset == 3
    assert page.next_offset == 7
    assert page.total_chars == 10
    assert page.truncated is True


async def test_read_page_reports_no_continuation_at_the_end() -> None:
    client = _RecordingClient(
        {
            "page": {"slug": "p", "title": "P"},
            "content_md": "0123456789",
            "revision_id": "rev-1",
        }
    )
    adapter = _adapter(client)

    page = await adapter.read_page("p", max_chars=4, offset=8)

    assert page.content_md == "89"
    assert page.next_offset is None
    assert page.truncated is False


async def test_read_page_fetches_a_slug_once_per_turn() -> None:
    """A long page read across several continuation calls must not re-fetch
    and re-parse the whole page on every one of them — the same doctrine as
    `DocumentMarkdownAdapter` (DOCREAD-01): one control-plane round trip per
    slug per turn, not one per segment."""

    client = _RecordingClient(
        {
            "page": {"slug": "p", "title": "P"},
            "content_md": "0123456789",
            "revision_id": "rev-1",
        }
    )
    adapter = _adapter(client)

    first = await adapter.read_page("p", max_chars=4, offset=0)
    second = await adapter.read_page("p", max_chars=4, offset=4)

    assert client.call_count == 1
    assert first.content_md == "0123"
    assert second.content_md == "4567"
    assert second.revision_id == first.revision_id


async def test_read_page_cache_is_cleared_on_rebind() -> None:
    """A new turn must never see a page pinned by a previous one."""

    client = _RecordingClient(
        {
            "page": {"slug": "p", "title": "P"},
            "content_md": "0123456789",
            "revision_id": "rev-1",
        }
    )
    adapter = _adapter(client)
    await adapter.read_page("p")

    adapter.rebind(_binding())
    await adapter.read_page("p")

    assert client.call_count == 2


async def test_a_published_status_invalidates_the_page_cache() -> None:
    """A same-turn re-read after a proposal was accepted must see what was
    just written, not the snapshot `read_page` cached before it."""

    client = _ScriptedClient(
        [
            {
                "page": {"slug": "p", "title": "P"},
                "content_md": "old",
                "revision_id": "rev-1",
            },
            {"status": "published", "slug": "p"},
            {
                "page": {"slug": "p", "title": "P"},
                "content_md": "new",
                "revision_id": "rev-2",
            },
        ]
    )
    adapter = _adapter(client)

    before = await adapter.read_page("p")
    outcome = await adapter.proposal_status("prop-1")
    after = await adapter.read_page("p")

    assert before.content_md == "old"
    assert (outcome.status, outcome.slug) == ("published", "p")
    assert after.content_md == "new"
    assert after.revision_id == "rev-2"


async def test_propose_edit_sends_the_base_revision_id_verbatim() -> None:
    """What the capability read must be exactly what reaches control-plane —
    no re-derivation, no default, no silent substitution of "current"."""

    client = _RecordingClient({"proposal_id": "prop-1", "title": "P", "slug": "p"})
    adapter = _adapter(client)

    await adapter.propose_edit(
        slug="p", content_md="new text", base_revision_id="rev-abc123"
    )

    assert client.last_call is not None
    assert client.last_call["json"]["base_revision_id"] == "rev-abc123"
    assert client.last_call["url"].endswith("/proposals/edit")


async def test_a_conflict_on_propose_edit_evicts_the_cache_so_the_next_read_renews_it() -> (
    None
):
    """A1: GET A, propose against A, server 409s (B landed meanwhile). A
    caller told to "read again from the start" must reach the server, not
    replay the pinned snapshot the rejected proposal was anchored to."""

    client = _ScriptedClient(
        [
            {
                "page": {"slug": "p", "title": "P"},
                "content_md": "A",
                "revision_id": "rev-A",
            },
            _conflict_response(current_revision_id="rev-B", current_content_md="B"),
            {
                "page": {"slug": "p", "title": "P"},
                "content_md": "B",
                "revision_id": "rev-B",
            },
        ]
    )
    adapter = _adapter(client)

    first = await adapter.read_page("p")
    assert first.revision_id == "rev-A"

    with pytest.raises(TeamWikiPortError) as excinfo:
        await adapter.propose_edit(
            slug="p", content_md="based on A", base_revision_id="rev-A"
        )
    assert excinfo.value.status_code == 409

    second = await adapter.read_page("p")
    assert second.revision_id == "rev-B"
    assert second.content_md == "B"


async def test_a_conflict_on_a_different_slug_leaves_this_ones_cache_alone() -> None:
    """Eviction on 409 is scoped to the slug that conflicted — a sibling
    page's already-cached snapshot must survive it untouched. Only two
    responses are queued: a third real fetch (were "other" wrongly evicted
    too) would raise on the empty queue rather than silently pass."""

    client = _ScriptedClient(
        [
            {
                "page": {"slug": "other", "title": "Other"},
                "content_md": "unrelated",
                "revision_id": "rev-1",
            },
            _conflict_response(current_revision_id="rev-2", current_content_md="p2"),
        ]
    )
    adapter = _adapter(client)

    cached = await adapter.read_page("other")
    with pytest.raises(TeamWikiPortError):
        await adapter.propose_edit(slug="p", content_md="new", base_revision_id="rev-1")

    again = await adapter.read_page("other")
    assert again.content_md == cached.content_md


def _wiki_server(routes: dict[str, httpx.Response], seen: list[httpx.Request]) -> Any:
    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return routes.get(request.url.path) or httpx.Response(404, request=request)

    return httpx.MockTransport(handle)


async def test_read_file_streams_a_text_file_into_a_bounded_window() -> None:
    seen: list[httpx.Request] = []
    routes = {
        "/spaces/space-1/wiki/pages/f": httpx.Response(
            200, json={"page": {"slug": "f", "title": "Data.CSV"}, "revision_id": "r-1"}
        ),
        "/spaces/space-1/wiki/revisions/r-1/content": httpx.Response(
            200, content="a,b\né,ü".encode()
        ),
    }
    async with httpx.AsyncClient(transport=_wiki_server(routes, seen)) as client:
        window = await _adapter(client).read_file("f", max_chars=4, offset=2)

    assert (window.content_md, window.next_offset, window.total_chars) == (
        "b\né,",
        6,
        7,
    )
    assert window.revision_id == "r-1"


async def test_read_file_refuses_a_non_text_format_before_downloading() -> None:
    seen: list[httpx.Request] = []
    routes = {
        "/spaces/space-1/wiki/pages/f": httpx.Response(
            200, json={"page": {"slug": "f", "title": "Charte.pdf"}, "revision_id": "r"}
        ),
    }
    async with httpx.AsyncClient(transport=_wiki_server(routes, seen)) as client:
        with pytest.raises(WikiFileUnreadableError) as raised:
            await _adapter(client).read_file("f")

    assert raised.value.status_code == 415
    assert len(seen) == 1


@pytest.mark.parametrize(
    ("args", "body"),
    [
        (
            {"title": "t.csv", "parent_slug": "root"},
            {"document_id": "d-1", "title": "t.csv", "parent_slug": "root"},
        ),
        ({"slug": "f"}, {"document_id": "d-1", "slug": "f", "base_revision_id": "r-3"}),
    ],
    ids=["new-file", "new-version"],
)
async def test_propose_file_sends_only_the_contract_fields(
    args: dict[str, Any], body: dict[str, str]
) -> None:
    seen: list[httpx.Request] = []
    routes = {
        "/spaces/space-1/wiki/pages/f": httpx.Response(
            200, json={"page": {"slug": "f", "title": "f.csv"}, "revision_id": "r-3"}
        ),
        "/spaces/space-1/wiki/proposals/file": httpx.Response(
            201, json={"proposal_id": "p-1", "title": "t.csv", "status": "draft"}
        ),
    }
    async with httpx.AsyncClient(transport=_wiki_server(routes, seen)) as client:
        proposal = await _adapter(client).propose_file(document_id="d-1", **args)

    post = seen[-1]
    assert proposal.proposal_id == "p-1"
    assert post.headers["Idempotency-Key"]
    assert post.url.params["session_id"] == "s-1"
    assert json.loads(post.content) == body


async def test_a_vanished_proposal_reads_as_no_longer_pending() -> None:
    async with httpx.AsyncClient(transport=_wiki_server({}, [])) as client:
        outcome = await _adapter(client).proposal_status("p-1")

    assert outcome.status == "closed"


async def test_native_format_view_does_not_change_raw_source_pagination() -> None:
    prefix = "---\r\ntype: topic\r\nx-extra: 123456789012345678901234567890\r\n---\r\n"
    source = prefix + "Body with é and trailing newline\n"
    client = _RecordingClient(
        {
            "page": {"slug": "p", "title": "P"},
            "content_md": source,
            "revision_id": "native-revision",
            "format": {"frontmatter_prefix": prefix, "body_md": source[len(prefix) :]},
        }
    )
    adapter = _adapter(client)
    parts = []
    offset = 0
    while True:
        page = await adapter.read_page("p", max_chars=17, offset=offset)
        assert page.revision_id == "native-revision"
        assert page.total_chars == len(source)
        parts.append(page.content_md)
        if page.next_offset is None:
            break
        offset = page.next_offset
    assert "".join(parts) == source
    assert client.call_count == 1


@pytest.mark.parametrize(
    "filters",
    [
        {},
        {"page_type": "", "tag": ""},
        {"page_type": "procedure", "tag": "équipe support"},
    ],
)
async def test_search_preserves_the_wire_contract_and_is_not_cached(
    filters: dict[str, Any],
) -> None:
    payload = {
        "hits": [
            {
                "page_id": "p-1",
                "slug": "secret",
                "title": "Support",
                "page_type": "procedure",
                "description": None,
                "excerpt": "é" * 300,
            }
        ],
        "next_offset": 37,
        "truncated": True,
    }
    client = _RecordingClient(payload)
    adapter = _adapter(client)
    for _ in range(2):
        result = await adapter.search("on-call & support", offset=12, **filters)
        assert result.model_dump(mode="json") == payload
    assert client.call_count == 2
    assert client.last_call is not None
    assert client.last_call["method"] == "GET"
    assert (
        client.last_call["url"]
        == "https://control-plane.internal/spaces/space-1/wiki/search"
    )
    expected = {
        "q": "on-call & support",
        "offset": "12",
        "limit": "10",
        "session_id": "s-1",
    }
    if filters.get("page_type"):
        expected["type"] = filters["page_type"]
    if filters.get("tag"):
        expected["tag"] = filters["tag"]
    assert client.last_call["params"] == expected
    assert client.last_call["headers"]["Authorization"] == "Bearer tok"


@pytest.mark.parametrize("status", [404, 422])
async def test_search_keeps_server_refusal_reason(status: int) -> None:
    response = httpx.Response(
        status,
        json={"detail": "q: expected nonempty query"},
        request=httpx.Request("GET", "https://control-plane.internal/x"),
    )
    with pytest.raises(TeamWikiPortError) as raised:
        await _adapter(_ScriptedClient([response])).search("")
    assert raised.value.status_code == status
    assert "q: expected nonempty query" in str(raised.value)
    assert isinstance(raised.value.__cause__, httpx.HTTPStatusError)


@pytest.mark.parametrize("body", ["", " \n", "Body\n"])
async def test_prepare_page_exposes_canonical_body_without_interpreting_it(
    body: str,
) -> None:
    prefix = "---\r\ntype: procedure\r\nx-extra: preserved\r\n---\r\n"
    client = _RecordingClient({"frontmatter_prefix": prefix, "body_md": body})
    prepared = await _adapter(client).prepare_page(
        content_md=body, page_type="procedure"
    )
    assert prepared.frontmatter_prefix == prefix
    assert prepared.body_md == body
    assert client.last_call is not None
    assert client.last_call["json"] == {
        "content_md": body,
        "properties": {"page_type": "procedure"},
    }


async def test_file_listing_keeps_the_published_copy_identity_and_hash() -> None:
    digest = "a" * 64
    client = _RecordingClient(
        {
            "pages": [
                {"page_id": "page", "slug": "guide", "title": "Guide", "kind": "page"},
                {
                    "page_id": "file",
                    "slug": "handbook",
                    "title": "Handbook.pdf",
                    "kind": "file",
                    "parent_page_id": "page",
                    "document_id": "published-copy",
                    "sha256": digest,
                },
            ]
        }
    )
    pages = await _adapter(client).list_pages()
    by_id = {page.page_id: page for page in pages}
    assert by_id["page"].document_id is None
    assert by_id["page"].sha256 is None
    assert by_id["file"].document_id == "published-copy"
    assert by_id["file"].sha256 == digest
    assert by_id["file"].parent_slug == "guide"


def _two_wiki_adapter(client: Any) -> TeamWikiAdapter:
    return TeamWikiAdapter(
        binding=_binding().model_copy(update={"agent_space_id": "team-9"}),
        control_plane_url="https://control-plane.internal",
        http_client=client,
    )


async def test_a_team_agent_in_a_project_reads_the_wiki_each_call_names() -> None:
    """The conversation's wiki by default, the agent's own space's when a call
    names it, for calls and citations alike, with nothing cached across the two
    and nothing remembered from one call to the next."""

    client = _RecordingClient(
        {"page": {"slug": "p", "title": "P"}, "content_md": "x", "revision_id": "r"}
    )
    adapter = _two_wiki_adapter(client)
    assert adapter.wikis() == ("conversation", "agent")

    page = await adapter.read_page("p")
    assert client.last_call is not None
    assert client.last_call["url"].startswith(
        "https://control-plane.internal/spaces/space-1/wiki"
    )
    assert page.href == "/team/space-1/wiki/p"

    page = await adapter.read_page("p", wiki="agent")
    assert client.call_count == 2
    assert client.last_call["url"].startswith(
        "https://control-plane.internal/spaces/team-9/wiki"
    )
    assert page.href == "/team/space-1/wiki/p?source=team-9"

    # Both snapshots stay cached under their own wiki.
    assert (await adapter.read_page("p")).href == "/team/space-1/wiki/p"
    assert client.call_count == 2


async def test_a_resumed_turn_finds_a_proposal_in_the_agent_wiki() -> None:
    """After the person's decision the turn only has the proposal id: a 404 in
    the conversation's wiki is not "closed" while the team's wiki holds it."""

    missing = httpx.Response(
        404,
        json={"detail": "not found"},
        request=httpx.Request("GET", "https://control-plane.internal/x"),
    )
    client = _ScriptedClient([missing, {"status": "pending", "slug": "p"}])
    outcome = await _two_wiki_adapter(client).proposal_status("prop-1")
    assert (outcome.status, outcome.wiki) == ("pending", "agent")

    client = _ScriptedClient([missing, missing])
    outcome = await _two_wiki_adapter(client).proposal_status("prop-1")
    assert outcome.status == "closed"


async def test_an_agent_of_the_conversation_space_has_one_wiki() -> None:
    adapter = _adapter(_RecordingClient({}))
    assert adapter.wikis() == ("conversation",)
    with pytest.raises(TeamWikiPortError):
        await adapter.read_page("p", wiki="agent")


async def test_each_wiki_is_named_after_its_space_in_the_admitted_chain() -> None:
    """Names come from the space chain fixed at admission, not from a call."""

    from types import SimpleNamespace

    from fred_runtime.runtime_support.run_scope import RunScope
    from fred_sdk.contracts.runtime import WikiSpace

    client = _RecordingClient({})
    adapter = _two_wiki_adapter(client)
    # Outside a managed turn nothing is known; nothing is fetched either.
    assert adapter.wiki_space("agent") is None
    # No level has a business context (the common case): the chain still names them.
    chain = tuple(
        SimpleNamespace(space_id=space_id, kind=kind, name=name, text=None)
        for space_id, kind, name in (
            ("org-1", "organization", "Numeria"),
            ("team-9", "team", "Tech Board"),
            ("space-1", "project", "Portal"),
        )
    )
    with RunScope.open() as run:
        run.turn_authority = cast(
            Any,
            SimpleNamespace(
                binding=SimpleNamespace(
                    space_contexts=chain,
                    authorized_space_ids=("org-1", "team-9", "space-1"),
                ),
                close=lambda: None,
            ),
        )
        assert adapter.wiki_space() == WikiSpace(
            space_id="space-1", kind="project", name="Portal"
        )
        assert adapter.wiki_space("agent") == WikiSpace(
            space_id="team-9", kind="team", name="Tech Board"
        )
        assert _adapter(client).wiki_space("agent") is None
    assert client.call_count == 0


async def test_inherited_wikis_use_only_admitted_sources_and_keep_working_context() -> (
    None
):
    from types import SimpleNamespace

    from conftest import StaticWorkloadTokens, admitted_provider
    from fred_runtime.runtime_support.run_scope import RunScope

    client = _RecordingClient(
        {"page": {"slug": "p", "title": "Policy"}, "content_md": "Published"}
    )
    adapter = TeamWikiAdapter(
        binding=_binding(),
        control_plane_url="https://control-plane.internal",
        http_client=client,
        credentials=admitted_provider(StaticWorkloadTokens()),
    )
    chain = tuple(
        SimpleNamespace(space_id=id, kind=kind, name=kind)
        for id, kind in (
            ("org-1", "organization"),
            ("team-9", "team"),
            ("space-1", "project"),
        )
    )
    with RunScope.open() as run:
        run.turn_authority = cast(
            Any,
            SimpleNamespace(
                binding=SimpleNamespace(
                    space_contexts=chain, authorized_space_ids=("org-1", "space-1")
                ),
                check=lambda: None,
                close=lambda: None,
            ),
        )
        assert adapter.wikis() == ("conversation", "organization")
        with pytest.raises(TeamWikiPortError):
            await adapter.read_page("p", wiki="team")
        page = await adapter.read_page("p", wiki="organization")
        assert page.href == "/team/space-1/wiki/p?source=org-1"
        assert client.last_call is not None
        assert client.last_call["params"]["authorized_space_ids"] == "org-1,space-1"
        assert "/spaces/org-1/wiki/pages/p" in client.last_call["url"]
        calls = client.call_count
        with pytest.raises(TeamWikiPortError, match="read-only"):
            await adapter.propose_page(title="No", content_md="No", wiki="organization")
        assert client.call_count == calls


@pytest.mark.parametrize(
    ("owner", "expected"),
    [
        (None, ("conversation", "team", "organization")),
        ("team-9", ("conversation", "agent", "organization")),
        ("org-1", ("conversation", "team", "agent")),
    ],
)
async def test_wiki_sources_follow_nearest_ancestor_order(owner, expected) -> None:
    from types import SimpleNamespace

    from fred_runtime.runtime_support.run_scope import RunScope

    adapter = TeamWikiAdapter(
        binding=_binding().model_copy(update={"agent_space_id": owner}),
        control_plane_url="https://control-plane.internal",
        http_client=_RecordingClient({}),
    )
    chain = tuple(
        SimpleNamespace(space_id=id, kind=kind)
        for id, kind in (
            ("org-1", "organization"),
            ("team-9", "team"),
            ("space-1", "project"),
        )
    )
    with RunScope.open() as run:
        run.turn_authority = cast(
            Any,
            SimpleNamespace(
                binding=SimpleNamespace(
                    space_contexts=chain,
                    authorized_space_ids=("org-1", "team-9", "space-1"),
                ),
                close=lambda: None,
            ),
        )
        assert adapter.wikis() == expected
