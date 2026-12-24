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

"""The `team_wiki` capability's runtime half, against a stubbed port.

Every interesting case here is a failure case: what the model is told when the
wiki refuses, when a slug is wrong, when a page is longer than the budget, and
what the prompt says when the wiki cannot be read at all. A tool that raises
takes the turn down; a tool that lies about an empty wiki is worse.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Awaitable, Callable
from typing import Any, cast

import httpx
import pytest
from fred_capability_team_wiki.wiki import capability as cap_module
from fred_capability_team_wiki.wiki.capability import (
    PAGE_READ_MAX_CHARS,
    TeamWikiCapability,
    TeamWikiConfig,
    WikiPageEdit,
    _EditRefused,
    _format_page_batch,
    _TeamWikiPromptMiddleware,
    apply_page_edits,
)
from fred_core.security.backend_to_backend_auth import M2MAuthConfig, M2MTokenProvider
from fred_core.security.delegation import DelegationConfig
from fred_runtime.common.outbound_credentials import DelegationRuntime, RunRecord
from fred_runtime.integrations.v2_runtime.adapters import TeamWikiAdapter
from fred_runtime.runtime_support.authority import (
    AuthorityLostError,
    DelegationUnavailableError,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
    HitlGateRequest,
)
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
    ToolFailure,
    ToolFailureCode,
)
from fred_sdk.contracts.runtime import (
    RunStopError,
    RuntimeServices,
    TeamWikiPort,
    TeamWikiPortError,
    WikiFileUnreadableError,
    WikiPageContent,
    WikiPageRef,
    WikiPreparedPage,
    WikiProposalRef,
    WikiProposalStatus,
    WikiSearchHit,
    WikiSearchResult,
    WikiSpace,
)
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel


class _FakePort(TeamWikiPort):
    def __init__(
        self,
        *,
        pages: tuple[WikiPageRef, ...] = (),
        content: str = "",
        page_type: str = "",
        rules: str = "",
        revision_id: str = "rev-1",
        raises: Exception | None = None,
    ) -> None:
        self._pages = pages
        self._content = content
        self._page_type = page_type
        self._rules = rules
        self._revision_id = revision_id
        self._raises = raises
        self.search_result = WikiSearchResult(
            hits=(), next_offset=None, truncated=False
        )
        self.search_calls: list[tuple[Any, ...]] = []
        # (method, wiki) of every call naming a wiki.
        self.wiki_calls: list[tuple[str, str]] = []
        self.list_calls = 0
        self.rules_calls = 0
        self.proposed: list[tuple[str, str]] = []
        self.propose_bases: list[str] = []
        self.prepare_types: list[str] = []
        self.prepared_content: str | None = None
        self.prepared_body: str | None = None
        self.published: list[str] = []
        self.proposed_files: list[tuple[Any, ...]] = []
        # What the next status read reports, and where a published proposal
        # lands (an existing page for an edit, a new one for a creation).
        self.status: Any = "published"
        self.publish_slug = "some-slug"
        self.publish_title = "Some Page"
        # Fails only `list_pages`, so a test can break the tree read back
        # AFTER a write has already landed.
        self.raise_on_list: Exception | None = None
        # Fails only the next `propose_edit`, so a test can simulate the
        # server's 409 (base_revision_id went stale) without also breaking
        # the reads that lead up to it.
        self.raise_on_propose_edit: Exception | None = None

    async def search(
        self,
        query: str,
        *,
        page_type: str | None = None,
        tag: str | None = None,
        offset: int = 0,
        wiki: str = "conversation",
    ) -> WikiSearchResult:
        if self._raises is not None:
            raise self._raises
        self.wiki_calls.append(("search", wiki))
        self.search_calls.append((query, page_type, tag, offset))
        return self.search_result

    async def list_pages(
        self, *, wiki: str = "conversation"
    ) -> tuple[WikiPageRef, ...]:
        self.list_calls += 1
        self.wiki_calls.append(("list_pages", wiki))
        if self.raise_on_list is not None:
            raise self.raise_on_list
        if self._raises is not None:
            raise self._raises
        return self._pages

    def set_pages(self, pages: tuple[WikiPageRef, ...]) -> None:
        """A change landing between two calls in one turn."""

        self._pages = pages

    def set_content(self, content: str, *, revision_id: str) -> None:
        """A page edited — by a human, or another turn — between two
        continuation reads of the same slug in this turn."""

        self._content = content
        self._revision_id = revision_id

    async def read_page(
        self,
        slug: str,
        *,
        max_chars: int = 8_000,
        offset: int = 0,
        wiki: str = "conversation",
    ) -> WikiPageContent:
        if self._raises is not None:
            raise self._raises
        self.wiki_calls.append(("read_page", wiki))
        total = len(self._content)
        start = max(offset, 0)
        end = min(start + max_chars, total)
        next_offset = end if end < total else None
        return WikiPageContent(
            slug=slug,
            title=slug.title(),
            href=f"/team/space-1/wiki/{slug}",
            content_md=self._content[start:end],
            page_type=self._page_type,
            truncated=next_offset is not None,
            revision_id=self._revision_id,
            offset=start,
            next_offset=next_offset,
            total_chars=total,
        )

    async def read_rules(self, *, wiki: str = "conversation") -> str:
        self.rules_calls += 1
        self.wiki_calls.append(("read_rules", wiki))
        if self._raises is not None:
            raise self._raises
        return self._rules

    async def propose_page(
        self,
        *,
        title: str,
        content_md: str,
        parent_slug: str | None = None,
        wiki: str = "conversation",
    ) -> WikiProposalRef:
        if self._raises is not None:
            raise self._raises
        self.wiki_calls.append(("propose_page", wiki))
        self.proposed.append((title, content_md))
        return WikiProposalRef(
            proposal_id="prop-1", title=title, summary=f"create “{title}”"
        )

    async def prepare_page(
        self, *, content_md: str, page_type: str, wiki: str = "conversation"
    ) -> WikiPreparedPage:
        self.prepare_types.append(page_type)
        content = content_md if self.prepared_content is None else self.prepared_content
        body = content if self.prepared_body is None else self.prepared_body
        return WikiPreparedPage(
            frontmatter_prefix=content[: len(content) - len(body)], body_md=body
        )

    async def propose_edit(
        self,
        *,
        slug: str,
        content_md: str,
        base_revision_id: str,
        wiki: str = "conversation",
    ) -> WikiProposalRef:
        if self._raises is not None:
            raise self._raises
        self.wiki_calls.append(("propose_edit", wiki))
        if self.raise_on_propose_edit is not None:
            exc, self.raise_on_propose_edit = self.raise_on_propose_edit, None
            raise exc
        self.proposed.append((slug, content_md))
        self.propose_bases.append(base_revision_id)
        return WikiProposalRef(
            proposal_id="prop-2", title=slug, slug=slug, summary=f"rewrite “{slug}”"
        )

    async def read_file(
        self,
        slug: str,
        *,
        max_chars: int = 8_000,
        offset: int = 0,
        wiki: str = "conversation",
    ) -> WikiPageContent:
        if not slug.endswith(".csv"):
            raise WikiFileUnreadableError("not text")
        return await self.read_page(slug, max_chars=max_chars, offset=offset, wiki=wiki)

    async def propose_file(
        self,
        *,
        document_id: str,
        title: str | None = None,
        parent_slug: str | None = None,
        slug: str | None = None,
        wiki: str = "conversation",
    ) -> WikiProposalRef:
        self.wiki_calls.append(("propose_file", wiki))
        self.proposed_files.append((document_id, title, parent_slug, slug))
        return WikiProposalRef(
            proposal_id="prop-3", title=title or "f.csv", summary="add the file"
        )

    async def proposal_status(self, proposal_id: str) -> WikiProposalStatus:
        if self._raises is not None:
            raise self._raises
        self.published.append(proposal_id)
        # An accepted proposal changes the tree, and the tool re-reads it to
        # name where the entry is. A fake that published into nothing would let
        # the "it is in the wiki at <path>" wording pass untested.
        if self.status == "published" and all(
            page.slug != self.publish_slug for page in self._pages
        ):
            self._pages = (
                *self._pages,
                _page(self.publish_slug, self.publish_title),
            )
        return WikiProposalStatus(
            proposal_id=proposal_id, status=self.status, slug=self.publish_slug
        )


def _ctx(port: TeamWikiPort | None, mode: str = "read") -> Any:
    return CapabilityContext(
        identity=CapabilityIdentity(user_id="u", session_id="s"),
        config=TeamWikiConfig(mode=mode),
        turn_options=EmptyModel(),
        services=RuntimeServices(team_wiki=port),
    )


def _tools(port: TeamWikiPort | None, mode: str = "read") -> dict[str, Any]:
    return {t.name: t for t in TeamWikiCapability().tools(_ctx(port, mode))}


def _call(
    port: TeamWikiPort | None,
    name: str,
    args: dict[str, Any],
    tools: dict[str, Any] | None = None,
    mode: str = "read_write",
) -> Any:
    """Invoke through a ToolCall, so a `content_and_artifact` tool hands back
    the ToolMessage the runtime actually sees (content + artifact), not the
    raw tuple. Pass `tools` to make several calls against ONE binding, the way
    a single turn does — a fresh binding has a fresh per-turn state."""

    the_tool = (tools or _tools(port, mode))[name]
    return asyncio.run(
        the_tool.ainvoke({"type": "tool_call", "name": name, "args": args, "id": "c1"})
    )


def _page(slug: str, title: str, parent: str | None = None) -> WikiPageRef:
    kind = "file" if "." in title else "page"
    return WikiPageRef(
        page_id=slug, slug=slug, title=title, parent_slug=parent, kind=kind
    )


# A whole-page replacement as the docstring asks: a header with a native type.
_TOPIC = "---\ntype: topic\n---\n"
_NEW_PAGE = _TOPIC + "new"


def test_listing_shows_full_paths_and_no_identifier() -> None:
    """`wiki_list_pages` renders full paths, not indentation (WIKI-05): a
    paginated slice does not always start at the root, so a page's ancestors
    are not necessarily in the same slice to lean on for hierarchy — the
    path carries that on every line regardless of where a boundary falls."""

    port = _FakePort(
        pages=(
            _page("6adb844e", "Onboarding"),
            _page("21b89ad9", "Tooling", parent="6adb844e"),
        )
    )
    text = _call(port, "wiki_list_pages", {}).content

    assert "- Onboarding" in text
    assert "- Onboarding / Tooling" in text
    assert "6adb844e" not in text
    assert "21b89ad9" not in text


def test_the_index_never_shows_a_slug() -> None:
    """A model that can see an opaque id prints it to a user who has no use for
    it, and asking it not to does not hold — anything in the context can come
    back out. So the id stays out of the context."""

    port = _FakePort(pages=(_page("2dc58e80", "Les Shinigamis"),))
    text = _call(port, "wiki_list_pages", {}).content

    assert "Les Shinigamis" in text
    assert "2dc58e80" not in text


def test_an_empty_wiki_says_so_rather_than_returning_nothing() -> None:
    text = _call(_FakePort(), "wiki_list_pages", {}).content

    assert "no pages yet" in text


# ── pagination (WIKI-05): the index's own truncation used to send the model to
# wiki_list_pages for "the rest", and that tool returned the identical
# truncated prefix — the omitted pages were unreachable by any tool. ─────────


def test_finite_calls_discover_every_page_with_no_skip_or_repeat() -> None:
    """Follow the offset the tool hands back, call after call, until it says
    there is nothing more. Every page must be seen, none twice."""

    pages = tuple(_page(f"s{i}", f"Page {i}") for i in range(1_000))
    port = _FakePort(pages=pages)
    turn = _tools(port)

    seen: list[str] = []
    offset = 0
    calls = 0
    while True:
        calls += 1
        assert calls <= len(pages) + 2, "pagination did not terminate"
        text = _call(port, "wiki_list_pages", {"offset": offset}, turn).content
        body_lines = text.splitlines()[1:]
        seen.extend(
            line.removeprefix("- ") for line in body_lines if line.startswith("- ")
        )
        match = re.search(r"offset=(\d+) to continue", text)
        if match is None:
            break
        offset = int(match.group(1))

    assert seen == [p.title for p in pages]
    assert calls > 1, "the fixture should not fit in a single call"


def test_an_out_of_range_offset_says_there_is_nothing_more() -> None:
    port = _FakePort(pages=(_page("a", "A"),))
    text = _call(port, "wiki_list_pages", {"offset": 50}).content

    assert "no more pages" in text
    assert "total=1" in text


def test_a_negative_offset_is_treated_as_the_start() -> None:
    port = _FakePort(pages=(_page("a", "A"), _page("b", "B")))
    text = _call(port, "wiki_list_pages", {"offset": -5}).content

    assert "- A" in text
    assert "offset=0" in text


def test_every_call_refreshes_the_tree() -> None:
    """A continuation call re-fetches too, not only offset 0: caching a slice
    across calls once meant a same-turn publish (which always refreshes)
    could reorder the list underneath an old offset, silently skipping or
    duplicating pages — see the regression test below."""

    pages = tuple(_page(f"s{i}", f"Page {i}") for i in range(200))
    port = _FakePort(pages=pages)
    turn = _tools(port)

    _call(port, "wiki_list_pages", {"offset": 0}, turn)
    assert port.list_calls == 1
    _call(port, "wiki_list_pages", {"offset": 50}, turn)
    assert port.list_calls == 2


def test_a_publish_between_pagination_calls_does_not_hide_the_new_page() -> None:
    """List page 1, publish a new page, then continue with the offset page 1
    handed back. The new page must still turn up somewhere in the rest of
    the listing, not fall into a gap the stale offset skips over."""

    pages = tuple(_page(f"s{i}", f"Page {i}") for i in range(1_000))
    port = _FakePort(pages=pages)
    port.publish_title = "New Page"
    turn = _tools(port, "read_write")

    first = _call(port, "wiki_list_pages", {"offset": 0}, turn)
    match = re.search(r"offset=(\d+) to continue", first.content)
    assert match is not None, "the fixture should not fit in a single call"
    next_offset = int(match.group(1))

    _call(port, "wiki_create_page", {"title": "New Page", "content_md": "x"}, turn)
    _call(port, "wiki_submit_proposal", {"proposal_id": "prop-1"}, turn)

    seen: list[str] = []
    offset = next_offset
    while True:
        text = _call(port, "wiki_list_pages", {"offset": offset}, turn).content
        body_lines = text.splitlines()[1:]
        seen.extend(
            line.removeprefix("- ") for line in body_lines if line.startswith("- ")
        )
        match = re.search(r"offset=(\d+) to continue", text)
        if match is None:
            break
        offset = int(match.group(1))

    assert "New Page" in seen


def test_a_single_pathologically_long_title_still_advances() -> None:
    """A page whose own path alone exceeds the per-call budget must still be
    returned, and the offset must still move past it — otherwise pagination
    stalls forever on that one page."""

    huge_title = "X" * 20_000
    pages = (_page("a", huge_title), _page("b", "Short"))
    body, next_offset = _format_page_batch(pages, offset=0)

    assert huge_title in body
    assert next_offset == 1
    # And the second call reaches the end cleanly.
    body2, next_offset2 = _format_page_batch(pages, offset=next_offset)
    assert "Short" in body2
    assert next_offset2 is None


def test_pagination_boundary_is_exact_when_pages_fit_precisely() -> None:
    """When the last page in a slice lands exactly on the budget, there must
    be no phantom continuation offered, and no page dropped either."""

    pages = (_page("a", "A"), _page("b", "B"))
    line_len = len(f"- {pages[1].title}") + 1
    budget = len(f"- {pages[0].title}") + 1 + line_len

    original = cap_module.LIST_PAGES_MAX_CHARS
    cap_module.LIST_PAGES_MAX_CHARS = budget
    try:
        body, next_offset = _format_page_batch(pages, offset=0)
    finally:
        cap_module.LIST_PAGES_MAX_CHARS = original

    assert "- A" in body and "- B" in body
    assert next_offset is None


def test_a_page_whose_parent_was_shown_in_an_earlier_call_stays_addressable() -> None:
    """A later slice must not lose the hierarchy just because the parent was
    only shown in an earlier call: the full path carries it on every line."""

    pages = (_page("a", "Parent"), _page("b", "Child", parent="a"))
    body, _ = _format_page_batch(pages, offset=1)

    assert body == "- Parent / Child"


def test_a_refusal_carries_the_server_own_reason() -> None:
    """403 covers two very different refusals — the capability being off, and
    the rules page being out of reach — so the message the server sent is what
    reaches the model, not a guess made from the status."""

    port = _FakePort(
        pages=(_page("s1", "X"),),
        raises=TeamWikiPortError(
            "The rules page cannot be changed by an agent.", status_code=403
        ),
    )
    message = _call(port, "wiki_read_page", {"path": "X"})

    assert message.artifact.failure == ToolFailure(
        code=ToolFailureCode.resource_unavailable, status=403
    )
    assert "not allowed" in message.content
    assert "rules page cannot be changed by an agent" in message.content


def test_an_unknown_path_is_an_error_not_an_empty_page() -> None:
    """Handing back an empty page would have the model report the topic as
    undocumented — a confident answer built on a page that does not exist."""

    port = _FakePort(pages=(_page("s1", "Onboarding"),))
    message = _call(port, "wiki_read_page", {"path": "Ghost"})

    assert message.artifact.failure == ToolFailure(
        code=ToolFailureCode.resource_unavailable
    )
    assert "no wiki page at 'Ghost'" in message.content
    # Says how to address one, since that is the mistake being made.
    assert "Parent page / Child page" in message.content


def test_an_ambiguous_path_lists_the_candidates_instead_of_guessing() -> None:
    """Sibling titles are refused, so a FULL path is unique — but a bare title
    can still match two pages in different branches. Picking one silently would
    have the model answer about a page the user did not mean."""

    port = _FakePort(
        pages=(
            _page("a", "Ventes"),
            _page("b", "Achats"),
            _page("c", "Espagne", parent="a"),
            _page("d", "Espagne", parent="b"),
        )
    )
    message = _call(port, "wiki_read_page", {"path": "Espagne"})

    assert message.artifact.failure == ToolFailure(
        code=ToolFailureCode.invalid_arguments
    )
    assert "Ventes / Espagne" in message.content
    assert "Achats / Espagne" in message.content


def test_a_full_path_resolves_where_a_bare_title_is_ambiguous() -> None:
    port = _FakePort(
        pages=(
            _page("a", "Ventes"),
            _page("b", "Achats"),
            _page("c", "Espagne", parent="a"),
            _page("d", "Espagne", parent="b"),
        ),
        content="body",
    )
    message = _call(port, "wiki_read_page", {"path": "Ventes / Espagne"})

    assert message.artifact.is_error is False
    assert "body" in message.content


@pytest.mark.parametrize("tool_name", ["wiki_read_page", "wiki_read_file"])
def test_reads_return_platform_citation_to_model_and_ui(tool_name: str) -> None:
    slug, title = (
        ("rule-id", "Support rule")
        if tool_name == "wiki_read_page"
        else ("a.csv", "a.csv")
    )
    port = _FakePort(pages=(_page(slug, title),), content="published rule")

    message = _call(port, tool_name, {"path": title})

    href = f"/team/space-1/wiki/{slug}"
    assert f"Canonical citation URL: {href}" in message.content
    assert "Use this exact URL" in message.content
    assert message.artifact.blocks[0].text == message.content
    assert len(message.artifact.ui_parts) == 1
    citation = message.artifact.ui_parts[0]
    assert citation.type == "link"
    assert citation.kind == "citation"
    assert citation.href == href
    assert citation.title == slug.title()


def test_a_long_page_comes_back_cut_and_says_more_remains() -> None:
    port = _FakePort(
        pages=(_page("s1", "Big"),), content="x" * (PAGE_READ_MAX_CHARS + 500)
    )
    message = _call(port, "wiki_read_page", {"path": "Big"})

    assert message.artifact.is_error is False
    assert "MORE TEXT REMAINS" in message.content
    assert f"offset={PAGE_READ_MAX_CHARS}" in message.content


def test_continuation_reaches_the_end_and_says_so() -> None:
    port = _FakePort(
        pages=(_page("s1", "Big"),), content="a" * PAGE_READ_MAX_CHARS + "TAIL"
    )
    turn = _tools(port)

    first = _call(port, "wiki_read_page", {"path": "Big"}, turn)
    assert "TAIL" not in first.content
    assert len(first.artifact.ui_parts) == 1

    second = _call(
        port, "wiki_read_page", {"path": "Big", "offset": PAGE_READ_MAX_CHARS}, turn
    )

    assert "TAIL" in second.content
    assert "End reached" in second.content
    assert "Canonical citation URL: /team/space-1/wiki/s1" in second.content
    assert second.artifact.ui_parts == ()


def test_replaying_the_last_completed_offset_is_not_refused() -> None:
    """A retry of the exact call that just finished the read (e.g. after a
    dropped tool result) must succeed, not be treated as skipping ahead."""

    port = _FakePort(
        pages=(_page("s1", "Big"),), content="a" * PAGE_READ_MAX_CHARS + "TAIL"
    )
    turn = _tools(port)
    _call(port, "wiki_read_page", {"path": "Big"}, turn)
    _call(port, "wiki_read_page", {"path": "Big", "offset": PAGE_READ_MAX_CHARS}, turn)

    replay = _call(
        port, "wiki_read_page", {"path": "Big", "offset": PAGE_READ_MAX_CHARS}, turn
    )

    assert replay.artifact.is_error is False
    assert "TAIL" in replay.content


def test_an_overlapping_offset_within_covered_range_is_not_refused() -> None:
    """An offset that re-reads ground already covered — not a skip-ahead — is
    allowed; only skipping past the covered frontier is refused."""

    port = _FakePort(
        pages=(_page("s1", "Big"),), content="a" * PAGE_READ_MAX_CHARS + "TAIL"
    )
    turn = _tools(port)
    _call(port, "wiki_read_page", {"path": "Big"}, turn)

    overlap = _call(
        port,
        "wiki_read_page",
        {"path": "Big", "offset": PAGE_READ_MAX_CHARS - 10},
        turn,
    )

    assert overlap.artifact.is_error is False


def test_a_continuation_offset_that_does_not_match_is_refused() -> None:
    """A model guessing at an offset it never earned — too far, or on a page
    it never started reading — must not be handed an arbitrary slice."""

    port = _FakePort(
        pages=(_page("s1", "Big"),), content="x" * (PAGE_READ_MAX_CHARS + 500)
    )
    message = _call(port, "wiki_read_page", {"path": "Big", "offset": 500})

    assert message.artifact.is_error is True
    assert "was not read up to offset 500" in message.content


def test_a_revision_change_mid_read_is_detected_and_refused() -> None:
    """The tail of a page changed under the model between two continuation
    calls. Handing over the new tail as if it continued the old head would
    silently splice two different revisions into one document."""

    port = _FakePort(
        pages=(_page("s1", "Big"),),
        content="a" * PAGE_READ_MAX_CHARS + "OLD-TAIL",
        revision_id="rev-1",
    )
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "Big"}, turn)

    port.set_content("b" * PAGE_READ_MAX_CHARS + "NEW-TAIL", revision_id="rev-2")
    second = _call(
        port, "wiki_read_page", {"path": "Big", "offset": PAGE_READ_MAX_CHARS}, turn
    )

    assert second.artifact.is_error is True
    assert "changed while you were reading it" in second.content

    # The half-read session is discarded — proposing must still be refused.
    refusal = _call(
        port,
        "wiki_edit_page",
        {"path": "Big", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )
    assert refusal.artifact.is_error is True
    assert port.proposed == []


def test_a_restart_on_a_new_revision_does_not_inherit_stale_coverage() -> None:
    """A2: A (16 000 chars = two 8 000-char segments) is read whole, then B
    (24 000 chars) replaces it before a restart read at offset 0. The restart
    landing on B must not let A's leftover coverage (16 000) let a later call
    skip straight past the [8 000, 16 000) segment of B that was never read."""

    port = _FakePort(
        pages=(_page("s1", "Big"),),
        content="a" * (2 * PAGE_READ_MAX_CHARS),
        revision_id="rev-A",
    )
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "Big"}, turn)
    _call(port, "wiki_read_page", {"path": "Big", "offset": PAGE_READ_MAX_CHARS}, turn)

    port.set_content("b" * (3 * PAGE_READ_MAX_CHARS), revision_id="rev-B")
    _call(port, "wiki_read_page", {"path": "Big"}, turn)  # offset=0 restart, lands on B

    jump = _call(
        port,
        "wiki_read_page",
        {"path": "Big", "offset": 2 * PAGE_READ_MAX_CHARS},
        turn,
    )
    assert jump.artifact.is_error is True

    # Only after actually reading the missing middle segment of B does
    # completion — and therefore a propose — become legitimate.
    _call(port, "wiki_read_page", {"path": "Big", "offset": PAGE_READ_MAX_CHARS}, turn)
    _call(
        port,
        "wiki_read_page",
        {"path": "Big", "offset": 2 * PAGE_READ_MAX_CHARS},
        turn,
    )
    ok = _call(
        port,
        "wiki_edit_page",
        {"path": "Big", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )
    assert ok.artifact.is_error is False
    assert port.propose_bases == ["rev-B"]


def test_a_missing_port_fails_loud() -> None:
    """A bare harness must not look like an empty wiki."""

    with pytest.raises(RuntimeError):
        _call(None, "wiki_list_pages", {})


def test_the_prompt_block_carries_the_rules_and_the_index() -> None:
    port = _FakePort(pages=(_page("onboarding", "Onboarding"),), rules="Never guess.")
    block, rules = asyncio.run(
        _TeamWikiPromptMiddleware(port, can_write=False)._compose()
    )

    assert "Never guess." in rules
    assert "- Onboarding" in block
    assert "never act against them" in rules
    assert "the agent's instructions prevail" in rules
    # The block used to tell the model the index carried titles only, which
    # stopped being true when slugs went into it — and a model that believes
    # it has no slug builds one out of the title.
    assert "titles only" not in block
    assert "path in the index" in block


def test_the_rules_follow_the_agent_text_and_the_index_stays_in_tools() -> None:
    """The team's rules are instructions below the agent's own text; the wiki's
    page index is tool knowledge."""

    from langchain_core.messages import AIMessage, SystemMessage

    port = _FakePort(pages=(_page("onboarding", "Onboarding"),), rules="R")
    middleware = _TeamWikiPromptMiddleware(port, can_write=False)
    prompt = (
        "<platform_instructions>\nP\n</platform_instructions>\n\n"
        "<platform_prompt>\nO\n</platform_prompt>\n\n"
        "<tools>\nTOOL-LIST\n</tools>\n\n"
        "<agent_instructions>\nAGENT-TEXT\n</agent_instructions>"
    )
    request = ModelRequest(
        model=FakeMessagesListChatModel(responses=[]),
        messages=[],
        system_message=SystemMessage(content=prompt),
    )
    seen: list[str] = []

    async def _model(sent: ModelRequest) -> ModelResponse:
        seen.append(sent.system_prompt or "")
        return ModelResponse(result=[AIMessage(content="ok")])

    asyncio.run(middleware.awrap_model_call(request, _model))

    (sent,) = seen
    tools = sent[sent.index("<tools>") : sent.index("</tools>")]
    agent = sent[
        sent.index("<agent_instructions>") : sent.index("</agent_instructions>")
    ]
    assert "- Onboarding" in tools
    assert "## Wiki rules" not in tools
    assert agent.index("AGENT-TEXT") < agent.index("## Wiki rules")
    assert agent.endswith("\n\nR\n")


def test_the_prompt_block_is_fetched_once_per_turn() -> None:
    """A ReAct turn calls the model once per tool round. Re-reading the wiki on
    each would put two control-plane round-trips on the latency path of every
    round, to fetch text that cannot have changed."""

    port = _FakePort(pages=(_page("a", "A"),), rules="r")
    middleware = _TeamWikiPromptMiddleware(port, can_write=False)

    async def three_calls() -> None:
        await asyncio.gather(
            middleware._wiki_block(),
            middleware._wiki_block(),
            middleware._wiki_block(),
        )

    asyncio.run(three_calls())

    assert port.list_calls == 1
    assert port.rules_calls == 1


def test_an_unreachable_wiki_does_not_take_the_turn_down() -> None:
    """But it must not read as "this team has no rules" either — the block says
    the wiki could not be read, and the tools report the same failure."""

    port = _FakePort(raises=TeamWikiPortError("boom", status_code=503))
    block, _ = asyncio.run(_TeamWikiPromptMiddleware(port, can_write=False)._compose())

    assert "could not be read this turn" in block
    assert "Do not state or imply what it contains" in block


# ---------------------------------------------------------------------------
# Field evidence, session bbd9ebc3 (2026-09-07)
#
# Asked to add a fact to a page, an agent read the page, found no way to write,
# re-read it five more times, then answered "Mise à jour appliquée" with the new
# Markdown. Nothing was written. The user had every reason to believe the wiki
# had changed — the worst failure a knowledge base can have.
# ---------------------------------------------------------------------------


def test_the_prompt_block_says_the_wiki_cannot_be_written() -> None:
    """Told only that it "has access to the wiki", a model asked to edit one
    will narrate the edit as done. The block has to close that off."""

    port = _FakePort(pages=(_page("a", "A"),))
    block, _ = asyncio.run(_TeamWikiPromptMiddleware(port, can_write=False)._compose())

    assert "You cannot change it" in block
    assert "Never say a page has been updated" in block


def test_reading_the_same_page_twice_in_a_turn_says_to_stop() -> None:
    """The content still comes back — a trimmed history can legitimately cost
    the model a page it read — but the second answer says re-reading changes
    nothing, which is what the loop was waiting to hear."""

    port = _FakePort(pages=(_page("s1", "Shinigami"),), content="Some content.")
    turn = _tools(port)

    first = _call(port, "wiki_read_page", {"path": "Shinigami"}, turn).content
    assert "already read this page" not in first

    second = _call(port, "wiki_read_page", {"path": "Shinigami"}, turn).content
    assert "Some content." in second
    assert "already read this page" in second
    assert "reading it again will not change it" in second


# ---------------------------------------------------------------------------
# The write half (WIKI-04)
# ---------------------------------------------------------------------------


def test_read_mode_exposes_no_way_to_change_the_wiki() -> None:
    """The mode is the whole gate on the tool surface. An agent left on the
    default must not be one config read away from writing into the team's
    shared memory."""

    assert set(_tools(_FakePort())) == {
        "wiki_list_pages",
        "wiki_search",
        "wiki_read_page",
        "wiki_read_file",
    }


def test_read_write_mode_adds_proposing_and_publishing_only() -> None:
    """And nothing else, ever: no delete, rename or move tool exists here. The
    RFC's §5.4 invariant is an absence, not a check that could be bypassed."""

    names = set(_tools(_FakePort(), "read_write"))

    assert names == {
        "wiki_list_pages",
        "wiki_search",
        "wiki_read_page",
        "wiki_read_file",
        "wiki_edit_page",
        "wiki_create_page",
        "wiki_propose_file",
        "wiki_submit_proposal",
    }
    assert not any("delete" in n or "rename" in n or "move" in n for n in names)


def test_only_publishing_is_gated_for_approval() -> None:
    """Gating the propose tools would ask the user to approve a draft they
    cannot see yet: the gate runs before the tool and carries only a truncated
    argument preview. The proposal is stored first so the modal has something
    to diff."""

    specs = TeamWikiCapability().hitl_specs()

    assert [s.tool for s in specs] == ["wiki_submit_proposal"]
    assert specs[0].require is True


def test_a_published_proposal_is_reported_at_its_actual_path() -> None:
    """Field evidence, 2026-09-07: asked to MOVE two pages, an agent re-proposed
    each page's existing text, published both, and reported the move done — a
    bare "Published" was all it had to go on. The result names the path."""

    port = _FakePort(pages=(_page("s1", "S"),))
    port.publish_slug = "s1"
    message = _call(port, "wiki_submit_proposal", {"proposal_id": "prop-2"})

    assert port.published == ["prop-2"]
    assert "in the wiki at 'S'" in message.content
    assert "never moves" in message.content


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        ("pending", "waits for an editor"),
        ("draft", "has not confirmed"),
        ("closed", "no longer pending"),
    ],
)
def test_submitting_only_reports_what_the_person_decided(
    status: str, expected: str
) -> None:
    """The person confirms or declines in the card, with their own token; the
    tool only reads the outcome back, and never claims a publication."""

    port = _FakePort()
    port.status = status
    message = _call(port, "wiki_submit_proposal", {"proposal_id": "prop-2"})

    assert message.artifact.is_error is False
    assert expected in message.content
    assert "Published" not in message.content


def test_a_path_naming_a_parent_never_falls_back_to_another_branch() -> None:
    """ "Archive / Onboarding" answered with "HR / Onboarding" — a different
    page, whose whole text a write would then have replaced."""

    port = _FakePort(
        pages=(
            _page("a", "HR"),
            _page("b", "Archive"),
            _page("c", "Onboarding", parent="a"),
        )
    )
    message = _call(port, "wiki_read_page", {"path": "Archive / Onboarding"})

    assert message.artifact.is_error is True
    assert "no wiki page at" in message.content


def test_a_title_containing_a_separator_is_still_addressable() -> None:
    """Titles are free text. Folding the separator on only one side left a
    page no tool could reach."""

    port = _FakePort(pages=(_page("a", "Q1/Q2"),), content="body")
    message = _call(port, "wiki_read_page", {"path": "Q1/Q2"})

    assert message.artifact.is_error is False
    assert "body" in message.content


def test_a_failed_read_back_after_publishing_is_not_reported_as_a_failure() -> None:
    """The write has landed by then. Reporting failure invites the model to
    publish the same id again, which the tool tells it never to do."""

    port = _FakePort(pages=(_page("s1", "S"),))
    port.publish_slug = "s1"
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )
    port.raise_on_list = TeamWikiPortError("down", status_code=503)
    message = _call(port, "wiki_submit_proposal", {"proposal_id": "prop-2"}, turn)

    assert message.artifact.is_error is False
    assert "Published" in message.content


def test_listing_the_pages_refreshes_what_a_path_resolves_against() -> None:
    """The docstring tells the model to list after a change; a refresh that did
    not reach the resolver answered "no such page" for a page just listed."""

    port = _FakePort(pages=(_page("a", "Old"),), content="body")
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "Old"}, turn)

    port.set_pages((_page("a", "Old"), _page("b", "Fresh")))
    _call(port, "wiki_list_pages", {}, turn)
    message = _call(port, "wiki_read_page", {"path": "Fresh"}, turn)

    assert message.artifact.is_error is False


def test_missing_parent_invalidates_stale_tree_without_retrying_creation() -> None:
    port = _FakePort(pages=(_page("a", "Old"),))
    turn = _tools(port, "read_write")
    _call(port, "wiki_list_pages", {}, turn)
    # A human publishes the parent while this turn's path snapshot is cached.
    port.set_pages((_page("a", "Old"), _page("b", "New parent")))
    args = {"title": "Child", "content_md": "body", "parent_path": "New parent"}
    missing = _call(port, "wiki_create_page", args, turn)
    assert missing.artifact.is_error
    assert "wiki_list_pages" in missing.content
    assert "omit parent_path" in missing.content
    assert port.list_calls == 1
    assert not port.proposed

    result = _call(port, "wiki_create_page", args, turn)
    assert not result.artifact.is_error
    assert port.list_calls == 2
    assert port.proposed == [("Child", "body")]


@pytest.mark.parametrize(
    "edit,field",
    [
        ({"kind": "replace_passage", "anchor": "old", "new_text": "new"}, "new_text"),
        ({"kind": "replace_passage", "anchor": "old"}, "text"),
        ({"kind": "replace", "anchor": "old", "text": "new"}, "kind"),
    ],
)
def test_invalid_edits_report_fields_without_proposing_or_echoing_source(
    edit: dict[str, str], field: str
) -> None:
    port = _FakePort(pages=(_page("a", "Page"),), content="old\nkept")
    edit["anchor"] = "confidential source passage"
    result = _call(port, "wiki_edit_page", {"path": "Page", "edits": [edit]})
    assert result.status == "error"
    assert field in result.content
    assert "Nothing was executed" in result.content
    assert "confidential source passage" not in result.content
    assert port.list_calls == 0
    assert not port.proposed


def test_explicit_empty_replacement_remains_a_supported_passage_deletion() -> None:
    port = _FakePort(pages=(_page("a", "Page"),), content="old\nkept")
    result = _call(
        port,
        "wiki_edit_page",
        {
            "path": "Page",
            "edits": [{"kind": "replace_passage", "anchor": "old", "text": ""}],
        },
    )
    assert not result.artifact.is_error
    assert "old" not in port.proposed[0][1]
    assert "kept" in port.proposed[0][1]


@pytest.mark.parametrize("status", ["draft", "pending", "closed", "published"])
def test_proposal_states_reach_model_and_artifact_without_a_new_submit(
    status: str,
) -> None:
    port = _FakePort()
    turn = _tools(port, "read_write")
    prepared = _call(
        port, "wiki_create_page", {"title": "New", "content_md": "body"}, turn
    )
    state = json.loads(prepared.content.splitlines()[0])
    assert state == prepared.artifact.blocks[0].data
    assert state == {
        "proposal_id": "prop-1",
        "status": "draft",
        "next_tool_call": {
            "name": "wiki_submit_proposal",
            "args": {"proposal_id": "prop-1"},
        },
    }
    assert not port.published
    port.status = status
    outcome = _call(port, "wiki_submit_proposal", {"proposal_id": "prop-1"}, turn)
    state = json.loads(outcome.content.splitlines()[0])
    assert state == outcome.artifact.blocks[0].data
    assert state == {"proposal_id": "prop-1", "status": status}
    if status == "published":
        assert "no further approval is pending" in outcome.content


def test_the_text_tool_is_named_for_its_scope() -> None:
    """The tool name is read on every call decision, which makes it a stronger
    channel than the prompt. `wiki_propose_edit` read as covering a
    reorganisation, and in the field an agent used it for one."""

    names = set(_tools(_FakePort(), "read_write"))

    assert "wiki_edit_page" in names
    assert "wiki_propose_edit" not in names
    # One tool per verb: two near-synonyms for changing a page left models
    # and people unsure which did what (#3767).
    assert "wiki_propose_page_text" not in names


def test_the_write_prompt_refuses_moving_and_orders_parent_before_child() -> None:
    """Both failures the field trace showed: an agent that thought editing a
    page would move it, and one that named a parent it had not published."""

    port = _FakePort(pages=(_page("s1", "S"),), rules="r")
    block, _ = asyncio.run(_TeamWikiPromptMiddleware(port, can_write=True)._compose())

    assert "editing its text will not move it" in block
    assert "parent published first" in block


def test_proposing_says_plainly_that_nothing_is_written_yet() -> None:
    """The model has to know its work is not done, or it reports the change as
    made — which is exactly what happened before the write path existed."""

    port = _FakePort(pages=(_page("s1", "S"),))
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )

    # Addressed by path; the port still receives the slug it has always taken.
    assert port.proposed == [("s1", _NEW_PAGE)]
    assert port.published == []
    assert "Nothing is written yet" in message.content
    assert "wiki_submit_proposal" in message.content


def test_proposing_anchors_to_the_revision_just_read() -> None:
    """The base sent to the port must be what this turn's read actually
    returned, never guessed or omitted — the fix this correction makes."""

    port = _FakePort(pages=(_page("s1", "S"),), revision_id="rev-42")
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )

    assert port.propose_bases == ["rev-42"]


def test_proposing_after_only_a_partial_read_is_refused() -> None:
    """A truncated read must never be mistaken for the whole page — the exact
    mismatch this correction closes: content_md replaces a page whole, and a
    model that only saw the first segment has not seen what it would delete."""

    port = _FakePort(
        pages=(_page("s1", "Big"),), content="x" * (PAGE_READ_MAX_CHARS + 500)
    )
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "Big"}, turn)

    message = _call(
        port,
        "wiki_edit_page",
        {"path": "Big", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )

    assert message.artifact.is_error is True
    assert "have not read all of" in message.content
    assert port.proposed == []


def test_proposing_after_reading_to_the_end_across_segments_succeeds() -> None:
    port = _FakePort(
        pages=(_page("s1", "Big"),),
        content="a" * PAGE_READ_MAX_CHARS + "TAIL",
        revision_id="rev-9",
    )
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "Big"}, turn)
    _call(port, "wiki_read_page", {"path": "Big", "offset": PAGE_READ_MAX_CHARS}, turn)

    message = _call(
        port,
        "wiki_edit_page",
        {"path": "Big", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )

    assert message.artifact.is_error is False
    assert port.proposed == [("s1", _NEW_PAGE)]
    assert port.propose_bases == ["rev-9"]


def test_a_conflict_on_propose_forces_a_fresh_read_before_a_retry() -> None:
    """A1: the server 409s a propose because the page moved since this turn's
    read. That stale "read to the end" state must not survive the conflict —
    an unread retry has to be refused too, not just the one that 409'd."""

    port = _FakePort(pages=(_page("s1", "S"),), content="old", revision_id="rev-1")
    port.raise_on_propose_edit = TeamWikiPortError("stale", status_code=409)
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)

    conflict = _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )
    assert conflict.artifact.is_error is True
    assert port.proposed == []

    # No re-read yet: retrying on the same (now-invalidated) session must be
    # refused locally, not sent to the port a second time.
    retry = _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )
    assert retry.artifact.is_error is True
    assert port.proposed == []

    # Only a fresh read of the new revision can authorize a proposal again.
    port.set_content("new-base", revision_id="rev-2")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    ok = _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )
    assert ok.artifact.is_error is False
    assert port.propose_bases == ["rev-2"]


def test_proposing_without_reading_first_is_refused_locally() -> None:
    """A model that never read the page this turn has no revision to anchor
    on. Refusing here — before the port is even called — is what stops a
    proposal being silently created against "whatever is current"."""

    port = _FakePort(pages=(_page("s1", "S"),))
    message = _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
    )

    assert message.artifact.is_error is True
    assert "wiki_read_page" in message.content
    assert port.proposed == []


def test_a_text_file_is_read_and_another_format_is_reported_unreadable() -> None:
    port = _FakePort(
        pages=(_page("a.csv", "a.csv"), _page("b.pdf", "b.pdf")), content="x,y"
    )
    turn = _tools(port)

    text = _call(port, "wiki_read_file", {"path": "a.csv"}, turn)
    pdf = _call(port, "wiki_read_file", {"path": "b.pdf"}, turn)

    assert "x,y" in text.content and "End reached" in text.content
    assert pdf.artifact.is_error is True
    assert "md, csv, txt and json" in pdf.content


def test_a_file_is_not_read_as_a_page_nor_used_as_a_parent() -> None:
    port = _FakePort(pages=(_page("a.csv", "a.csv"),))

    page = _call(port, "wiki_read_page", {"path": "a.csv"})
    parent = _call(
        port, "wiki_propose_file", {"document_id": "d-1", "parent_path": "a.csv"}
    )

    assert "wiki_read_file" in page.content
    assert parent.artifact.is_error is True
    assert port.proposed_files == []


def test_proposing_a_file_names_the_conversation_file_and_its_parent() -> None:
    port = _FakePort(pages=(_page("s1", "S"),))
    message = _call(
        port,
        "wiki_propose_file",
        {"document_id": "d-1", "title": "t.csv", "parent_path": "S"},
    )

    assert port.proposed_files == [("d-1", "t.csv", "s1", None)]
    assert "Nothing is written yet" in message.content
    assert "wiki_submit_proposal" in message.content


def test_a_new_version_names_the_wiki_file_it_replaces() -> None:
    port = _FakePort(pages=(_page("s1", "S"), _page("f", "f.csv", parent="s1")))
    message = _call(
        port, "wiki_propose_file", {"document_id": "d-1", "new_version_of": "S / f.csv"}
    )

    assert message.artifact.is_error is False
    assert port.proposed_files == [("d-1", None, None, "f")]


def test_the_write_mode_prompt_describes_the_two_steps() -> None:
    port = _FakePort(pages=(_page("a", "A"),))
    block, _ = asyncio.run(_TeamWikiPromptMiddleware(port, can_write=True)._compose())

    assert "wiki_submit_proposal" in block
    assert "wiki_edit_page" in block
    assert "a draft that changes nothing" in block
    # Field evidence (#3767): asked to change the rules, a small model said
    # no rules page existed and offered to create one.
    assert "no agent can change" in block
    assert '"Wiki rules" section' in block
    assert "replace_page_content is the last resort" in block
    # The read-only wording must NOT survive into write mode: it would tell an
    # agent that can write that it cannot.
    assert "You cannot change it" not in block


# ---------------------------------------------------------------------------
# A run stop is not a wiki failure: it ends the run instead of becoming text
# ---------------------------------------------------------------------------

UPSTREAM_MARKER = "upstream-detail-marker"
WORKLOAD_SECRET_ENV = "FRED_TEST_WORKLOAD_SECRET"  # pragma: allowlist secret


def _chained(stop: RunStopError) -> TeamWikiPortError:
    """The runtime adapter's shape: its port error, raised from the stop."""

    try:
        raise TeamWikiPortError(str(stop)) from stop
    except TeamWikiPortError as wrapper:
        return wrapper


def _failing(error: Exception) -> Callable[..., Awaitable[Any]]:
    async def _raise(*_args: Any, **_kwargs: Any) -> Any:
        raise error

    return _raise


Scenario = Callable[[_FakePort, Exception, pytest.MonkeyPatch], Any]


def _listing(port: _FakePort, error: Exception, _mp: pytest.MonkeyPatch) -> Any:
    port.raise_on_list = error
    return _call(port, "wiki_list_pages", {})


def _resolving(port: _FakePort, error: Exception, _mp: pytest.MonkeyPatch) -> Any:
    port.raise_on_list = error
    return _call(port, "wiki_read_page", {"path": "S"})


def _reading(port: _FakePort, error: Exception, mp: pytest.MonkeyPatch) -> Any:
    mp.setattr(port, "read_page", _failing(error))
    return _call(port, "wiki_read_page", {"path": "S"})


def _proposing_text(port: _FakePort, error: Exception, _mp: pytest.MonkeyPatch) -> Any:
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    port.raise_on_propose_edit = error
    return _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}]},
        turn,
    )


def _proposing_page(port: _FakePort, error: Exception, mp: pytest.MonkeyPatch) -> Any:
    mp.setattr(port, "propose_page", _failing(error))
    return _call(port, "wiki_create_page", {"title": "T", "content_md": "x"})


def _reading_status(port: _FakePort, error: Exception, mp: pytest.MonkeyPatch) -> Any:
    mp.setattr(port, "proposal_status", _failing(error))
    return _call(port, "wiki_submit_proposal", {"proposal_id": "prop-2"})


def _reading_back(port: _FakePort, error: Exception, _mp: pytest.MonkeyPatch) -> Any:
    # The read caches the tree, so only the read-back after the status lists.
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    port.raise_on_list = error
    return _call(port, "wiki_submit_proposal", {"proposal_id": "prop-2"}, turn)


def _searching(port: _FakePort, error: Exception, mp: pytest.MonkeyPatch) -> Any:
    mp.setattr(port, "search", _failing(error))
    return _call(port, "wiki_search", {"query": "support"})


def _search_refresh(port: _FakePort, error: Exception, _mp: pytest.MonkeyPatch) -> Any:
    turn = _tools(port)
    _call(port, "wiki_list_pages", {}, turn)
    port.raise_on_list = error
    return _call(port, "wiki_search", {"query": "support"}, turn)


STOP_SCENARIOS: dict[str, Scenario] = {
    "searching": _searching,
    "search-refresh": _search_refresh,
    "listing": _listing,
    "resolving": _resolving,
    "reading": _reading,
    "proposing-text": _proposing_text,
    "proposing-page": _proposing_page,
    "reading-status": _reading_status,
    "reading-back": _reading_back,
}


@pytest.mark.parametrize("chained", [False, True], ids=["direct", "chained"])
@pytest.mark.parametrize(
    "stop_type",
    [AuthorityLostError, DelegationUnavailableError],
    ids=["authority_lost", "delegation_unavailable"],
)
@pytest.mark.parametrize("scenario", STOP_SCENARIOS)
def test_a_run_stop_escapes_every_tool_path(
    monkeypatch: pytest.MonkeyPatch,
    scenario: str,
    stop_type: type[RunStopError],
    chained: bool,
) -> None:
    """Text would let the model carry on for a run that lost its authority."""

    port = _FakePort(pages=(_page("s1", "S"),), content="body")
    port.publish_slug = "s1"
    stop = stop_type()

    with pytest.raises(stop_type) as raised:
        STOP_SCENARIOS[scenario](port, _chained(stop) if chained else stop, monkeypatch)

    assert raised.value is stop


@pytest.mark.parametrize("chained", [False, True], ids=["direct", "chained"])
@pytest.mark.parametrize(
    "stop_type",
    [AuthorityLostError, DelegationUnavailableError],
    ids=["authority_lost", "delegation_unavailable"],
)
def test_a_run_stop_escapes_the_prompt_composition(
    stop_type: type[RunStopError], chained: bool
) -> None:
    stop = stop_type()
    port = _FakePort(raises=_chained(stop) if chained else stop)
    middleware = _TeamWikiPromptMiddleware(port, can_write=False)
    request = ModelRequest(model=FakeMessagesListChatModel(responses=[]), messages=[])

    async def _model(_request: ModelRequest) -> ModelResponse:
        raise AssertionError("the model must not be called")

    with pytest.raises(stop_type) as raised:
        asyncio.run(middleware.awrap_model_call(request, _model))

    assert raised.value is stop


def test_a_run_stop_in_prompt_composition_cancels_the_other_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stop = AuthorityLostError()
    port = _FakePort()
    listing = {"cancelled": False, "finished": False}

    async def read_rules() -> str:
        await asyncio.sleep(0)
        raise stop

    async def list_pages() -> tuple[WikiPageRef, ...]:
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            listing["cancelled"] = True
            raise
        listing["finished"] = True
        return ()

    monkeypatch.setattr(port, "read_rules", read_rules)
    monkeypatch.setattr(port, "list_pages", list_pages)

    async def compose() -> list[asyncio.Task[Any]]:
        with pytest.raises(AuthorityLostError):
            await _TeamWikiPromptMiddleware(port, can_write=False)._compose()
        return [
            task for task in asyncio.all_tasks() if task is not asyncio.current_task()
        ]

    assert asyncio.run(compose()) == []
    assert listing == {"cancelled": True, "finished": False}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("token_status", "wiki_status", "stop_type"),
    [
        (200, 401, AuthorityLostError),
        (503, 200, DelegationUnavailableError),
        (200, 403, None),
    ],
    ids=["refused-credentials", "acquisition-failed", "refused-operation"],
)
async def test_the_runtime_adapter_stop_ends_the_tool_call(
    monkeypatch: pytest.MonkeyPatch,
    token_status: int,
    wiki_status: int,
    stop_type: type[RunStopError] | None,
) -> None:
    """The runtime's own adapter over a real delegated provider; only the
    identity provider and the control plane answer locally."""

    monkeypatch.setenv(WORKLOAD_SECRET_ENV, "synthetic")
    tokens = M2MTokenProvider(
        M2MAuthConfig(
            keycloak_realm_url="https://iam.invalid/realms/test",
            client_id="test-workload",
            secret_env=WORKLOAD_SECRET_ENV,
        ),
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(
                token_status, json={"access_token": "workload", "expires_in": 300}
            )
        ),
    )
    runtime = DelegationRuntime(
        config=DelegationConfig(act_for_people=True), token_provider=tokens
    )
    runtime.records.admit(RunRecord(run_id="run-1", person_id="p-1", agent_id="a-1"))
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(
            session_id="s", user_id="p-1", team_id="t-1", space_id="s-1"
        ),
        portable_context=PortableContext(
            request_id="r",
            correlation_id="c",
            actor="p-1",
            tenant="default",
            environment=PortableEnvironment.DEV,
        ),
    )
    received: list[httpx.Request] = []

    def _control_plane(request: httpx.Request) -> httpx.Response:
        received.append(request)
        if wiki_status == 403 and len(received) > 1:
            return httpx.Response(200, json={"pages": []})
        return httpx.Response(wiki_status, text=UPSTREAM_MARKER)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_control_plane)
    ) as client:
        adapter = TeamWikiAdapter(
            binding=binding,
            control_plane_url="http://control-plane.invalid/v1",
            http_client=client,
            credentials=runtime.provider_for(run_id="run-1", agent_id="a-1"),
        )
        tool = _tools(adapter)["wiki_list_pages"]
        call = {"type": "tool_call", "name": tool.name, "args": {}, "id": "c1"}
        if stop_type is not None:
            with pytest.raises(stop_type) as raised:
                await tool.ainvoke(call)
            assert UPSTREAM_MARKER not in str(raised.value)
        else:
            result = await tool.ainvoke(call)
            assert result.artifact.is_error
            assert result.artifact.failure.status == 403
            assert UPSTREAM_MARKER not in str(result)
            successful = await tool.ainvoke({**call, "id": "c2"})
            assert not successful.artifact.is_error
            assert (
                received[0].headers["authorization"]
                == received[1].headers["authorization"]
            )

    assert len(received) == (0 if token_status == 503 else 2)


def test_proposal_tools_describe_the_native_format_without_parsing_it() -> None:
    tools = _tools(_FakePort(), "read_write")
    for name in ("wiki_create_page", "wiki_edit_page"):
        description = " ".join(tools[name].description.split())
        assert "explicit native type" in description
        assert (
            "topic, procedure, decision, reference, source, hub or untyped"
            in description
        )
        assert "Preserve existing unknown header fields" in description
        assert "title, generated, verified, status or superseded_by" in description


@pytest.mark.parametrize("mode", ["read", "read_write"])
@pytest.mark.parametrize("filters", [{}, {"type": "procedure", "tag": "support"}])
def test_search_filters_and_server_continuation(
    mode: str, filters: dict[str, str]
) -> None:
    port = _FakePort(pages=(_page("internal-slug", "Help"),))
    port.search_result = WikiSearchResult(
        hits=(
            WikiSearchHit(
                page_id="internal-slug",
                slug="internal-slug",
                title="Help",
                page_type="procedure",
                description="How to help",
                excerpt="A plain excerpt",
            ),
        ),
        next_offset=37,
        truncated=True,
    )
    turn = _tools(port, mode)
    text = _call(
        port, "wiki_search", {"query": "support", "offset": 12, **filters}, turn
    ).content
    assert port.search_calls == [
        ("support", filters.get("type"), filters.get("tag"), 12)
    ]
    assert "- Help | type=procedure | How to help | A plain excerpt" in text
    # A small model answered from one excerpt and missed the page's other
    # section: the result itself says to read the page before relying on it.
    assert "read a page with wiki_read_page before answering" in text
    assert "internal-slug" not in text
    assert "next_offset=37 truncated=true" in text
    assert "refine the query" in text
    assert "limit" not in turn["wiki_search"].args


@pytest.mark.parametrize("change", ["creation", "rename", "move"])
def test_search_refreshes_paths_and_shares_the_tree_with_reads(change: str) -> None:
    port = _FakePort(
        pages=(_page("parent", "Parent"), _page("child", "Old")), content="Answer"
    )
    turn = _tools(port)
    _call(port, "wiki_list_pages", {}, turn)
    target = _page(
        "new" if change == "creation" else "child",
        "New",
        "parent" if change == "move" else None,
    )
    port.set_pages((_page("parent", "Parent"), target))
    port.search_result = WikiSearchResult(
        hits=(
            WikiSearchHit(
                page_id=target.page_id,
                slug=target.slug,
                title="Old search title",
                page_type="topic",
                description=None,
                excerpt="Answer",
            ),
        ),
        next_offset=None,
        truncated=False,
    )
    result = _call(port, "wiki_search", {"query": "answer"}, turn)
    path = "Parent / New" if change == "move" else "New"
    assert f"- {path} | type=topic | Answer" in result.content
    assert "Old search title" not in result.content
    assert port.list_calls == 2
    read = _call(port, "wiki_read_page", {"path": path}, turn)
    assert "Answer" in read.content
    assert port.list_calls == 2


@pytest.mark.parametrize(
    "case",
    ["missing", "recreated", "file", "ambiguous", "parent-missing", "cycle", "depth"],
)
def test_search_omits_unaddressable_hits_without_losing_continuation(case: str) -> None:
    target = _page("target-secret", "Target")
    pages: tuple[WikiPageRef, ...] = ()
    if case == "recreated":
        pages = (
            WikiPageRef(page_id="different-id", slug=target.slug, title=target.title),
        )
    elif case == "file":
        pages = (target.model_copy(update={"kind": "file"}),)
    elif case == "ambiguous":
        target = _page("target-secret", "Parent / Child")
        pages = (target, _page("p", "Parent"), _page("c", "Child", "p"))
    elif case == "parent-missing":
        target = _page("target-secret", "Target", "missing")
        pages = (target,)
    elif case == "cycle":
        target = _page("target-secret", "Target", "other")
        pages = (target, _page("other", "Other", target.slug))
    elif case == "depth":
        ancestors = tuple(
            _page(f"p{i}", f"Level {i}", f"p{i - 1}" if i else None) for i in range(16)
        )
        target = _page("target-secret", "Target", "p15")
        pages = (*ancestors, target)
    port = _FakePort(pages=pages)
    port.search_result = WikiSearchResult(
        hits=(
            WikiSearchHit(
                page_id=target.page_id,
                slug=target.slug,
                title=target.title,
                page_type="topic",
                description=None,
                excerpt="hidden excerpt",
            ),
        ),
        next_offset=19,
        truncated=True,
    )
    text = _call(port, "wiki_search", {"query": "query"}).content
    assert "1 search hit(s) omitted" in text
    assert "next_offset=19 truncated=true" in text
    assert "target-secret" not in text
    assert "hidden excerpt" not in text
    assert not any(line.startswith("- ") for line in text.splitlines())
    assert port.list_calls == 1


def test_search_preserves_authored_identifiers_and_one_line_per_hit() -> None:
    page = _page("slug-secret", "Authored id 123e4567-e89b-12d3-a456-426614174000")
    port = _FakePort(pages=(page,))
    authored = "slug-secret and 123e4567-e89b-12d3-a456-426614174000"
    port.search_result = WikiSearchResult(
        hits=(
            WikiSearchHit(
                page_id=page.page_id,
                slug=page.slug,
                title=page.title,
                page_type="reference",
                description=authored,
                excerpt="é" * 200 + "\n" + authored,
            ),
        ),
        next_offset=None,
        truncated=False,
    )
    text = _call(port, "wiki_search", {"query": "query"}).content
    assert authored in text
    assert "é" * 200 in text
    assert len([line for line in text.splitlines() if line.startswith("- ")]) == 1
    assert "page_id=" not in text and "slug=" not in text


@pytest.mark.parametrize(
    "next_offset, truncated", [(None, False), (20, False), (None, True), (20, True)]
)
def test_empty_search_and_empty_filters(
    next_offset: int | None, truncated: bool
) -> None:
    port = _FakePort()
    port.search_result = WikiSearchResult(
        hits=(), next_offset=next_offset, truncated=truncated
    )
    text = _call(
        port, "wiki_search", {"query": "absent", "type": "", "tag": ""}
    ).content
    assert "No results in this search batch" in text
    assert "short excerpts" not in text
    assert f"next_offset={next_offset} truncated={str(truncated).lower()}" in text
    assert port.search_calls == [("absent", None, None, 0)]
    assert port.list_calls == 1


@pytest.mark.parametrize("status", [404, 422])
def test_search_refusals_remain_actionable(status: int) -> None:
    result = _call(
        _FakePort(
            raises=TeamWikiPortError("query must not be empty", status_code=status)
        ),
        "wiki_search",
        {"query": ""},
    )
    assert result.artifact.is_error
    assert "query must not be empty" in result.content


def test_search_and_direct_confirmation_guidance() -> None:
    port = _FakePort()
    for can_write in (False, True):
        block, _ = asyncio.run(
            _TeamWikiPromptMiddleware(port, can_write=can_write)._wiki_block()
        )
        assert "Search before you read" in block
        assert "wiki_list_pages browses all pages and files" in block
        if can_write:
            assert "without a prior prose confirmation question" in block
            assert "existing page first, read it completely" in block
            assert "no relevant page exists" in block
            assert "Pending means awaiting an editor" in block
            # Pin the guidance given to the model, not a claim of deterministic compliance.
            assert "Do not invent an owner, responsible team, effective date" in block
            assert "no empty template sections or speculative details" in block
            assert "Preserve legitimate existing content" in block
            assert "this proposal was not submitted or published" in block
            assert "Do not recreate it, resubmit it or ask again" in block
            assert "unless the user makes a new explicit request" in block
    tools = _tools(port, "read_write")
    for name in (
        "wiki_create_page",
        "wiki_edit_page",
        "wiki_propose_file",
        "wiki_submit_proposal",
    ):
        assert "without a prior prose confirmation" in " ".join(
            tools[name].description.split()
        )
    submit_description = " ".join(tools["wiki_submit_proposal"].description.split())
    assert "BEFORE this tool body can run" in submit_description
    assert "only reads the outcome; it does not publish" in submit_description
    assert "their refusal, not a failure to display the card" in submit_description
    for name in ("wiki_create_page", "wiki_edit_page"):
        assert "tags: [onboarding, support]" in tools[name].description
    prepared = _call(
        port, "wiki_create_page", {"title": "Help", "content_md": "body"}, tools
    )
    assert "call wiki_submit_proposal directly" in prepared.content


# --- targeted changes (#3767) ------------------------------------------------

_LIST_PAGE = (
    "---\ntype: topic\n---\n"
    "# AI FIRST\n\n"
    "* AI SHIFT : use cases\n"
    " * Référent : Maxime DARAGON\n"
    "* AI PULSE : change management\n"
    " * Marine MOINARD\n"
)


def _change(kind: str, anchor: str, text: str) -> WikiPageEdit:
    return WikiPageEdit(kind=kind, anchor=anchor, text=text)  # type: ignore[arg-type]


def test_an_insert_adds_lines_after_the_anchor_line_and_keeps_every_other() -> None:
    """The field case: adding one line must not touch the others — a whole-page
    rewrite turned "* Marine MOINARD" into "* Référent : Marine MOINARD"."""

    result = apply_page_edits(
        _LIST_PAGE,
        [
            _change(
                "insert_passage", "Référent : Maxime", " * Prochaine action : séminaire"
            )
        ],
    )

    assert result == _LIST_PAGE.replace(
        " * Référent : Maxime DARAGON\n",
        " * Référent : Maxime DARAGON\n * Prochaine action : séminaire\n",
    )


def test_an_insert_with_no_anchor_appends_at_the_end() -> None:
    assert (
        apply_page_edits("a\nb\n\n", [_change("insert_passage", "", "c")])
        == "a\nb\nc\n"
    )
    assert apply_page_edits("", [_change("insert_passage", "", "c")]) == "c\n"


_FAQ = (
    "---\ntype: hub\ndescription: Questions fréquentes\n---\n\n"
    "## Assistants d'IA\n\nOui.\n"
)


def test_page_text_anchored_in_the_header_opens_the_body() -> None:
    """The field case: anchored on the header's first lines, a FAQ section
    went before the closing ---, where the published page hid it."""

    section = "## Badge\n\n### Où récupérer mon badge ?\nÀ l'accueil (Source : Guide)"
    for anchor in ("---\ntype: hub\ndescription: Questions fréquentes", "type: hub"):
        result = apply_page_edits(_FAQ, [_change("insert_passage", anchor, section)])
        assert result == _FAQ.replace("---\n\n", f"---\n{section}\n\n", 1)
    closed_at_end = "---\ntype: hub\n---"
    assert (
        apply_page_edits(closed_at_end, [_change("insert_passage", "type", "Texte")])
        == "---\ntype: hub\n---\nTexte\n"
    )


def test_header_fields_inserted_in_the_header_stay_there() -> None:
    fields = "tags:\n  - onboarding\nx-fred-read-when: Premier jour"
    result = apply_page_edits(_FAQ, [_change("insert_passage", "type: hub", fields)])
    assert result == _FAQ.replace("type: hub\n", f"type: hub\n{fields}\n", 1)


def test_a_replace_changes_only_its_passage_and_can_remove_it() -> None:
    replaced = apply_page_edits(
        _LIST_PAGE, [_change("replace_passage", "use cases", "IA")]
    )
    removed = apply_page_edits(
        _LIST_PAGE, [_change("replace_passage", " * Marine MOINARD\n", "")]
    )

    assert replaced == _LIST_PAGE.replace("use cases", "IA")
    assert removed == _LIST_PAGE.replace(" * Marine MOINARD\n", "")


def test_changes_apply_in_order_on_the_text_the_previous_one_left() -> None:
    result = apply_page_edits(
        "x\n",
        [_change("insert_passage", "x", "y"), _change("replace_passage", "y", "z")],
    )

    assert result == "x\nz\n"


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (("replace_passage", "absent", "z"), "is not in the page"),
        (("replace_passage", "* AI", "z"), "appears 2 times"),
        (("replace_passage", "", "z"), "needs the exact passage"),
        (("insert_passage", "AI SHIFT", "\n"), "needs text to add"),
    ],
)
def test_a_change_that_cannot_be_applied_is_refused_with_its_reason(
    change: tuple[str, str, str], reason: str
) -> None:
    with pytest.raises(_EditRefused, match=reason):
        apply_page_edits(_LIST_PAGE, [_change(*change)])


def test_the_targeted_tool_proposes_the_page_with_only_the_change() -> None:
    port = _FakePort(pages=(_page("ai-first", "AI FIRST"),), content=_LIST_PAGE)
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "AI FIRST"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "AI FIRST",
            "edits": [
                {
                    "kind": "insert_passage",
                    "anchor": "Maxime DARAGON",
                    "text": " * Next: X",
                }
            ],
        },
        turn,
    )

    assert message.artifact.is_error is False
    assert "Nothing is written yet" in message.content
    assert port.proposed == [
        (
            "ai-first",
            _LIST_PAGE.replace("DARAGON\n", "DARAGON\n * Next: X\n"),
        )
    ]
    assert port.propose_bases == ["rev-1"]


def test_an_insert_or_replace_needs_no_read_this_turn() -> None:
    """The tool reads the page itself and an anchor that no longer matches is
    refused, so a follow-up turn does not pay a re-read first (seen twice in
    live tests: refused, re-read, same call again)."""

    port = _FakePort(
        pages=(_page("ai-first", "AI FIRST"),), content=_LIST_PAGE, revision_id="rev-7"
    )
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "AI FIRST",
            "edits": [
                {"kind": "insert_passage", "anchor": "MOINARD", "text": " * Next: X"}
            ],
        },
    )

    assert message.artifact.is_error is False
    assert port.proposed == [("ai-first", _LIST_PAGE + " * Next: X\n")]
    assert port.propose_bases == ["rev-7"]


def test_replace_page_content_still_needs_a_complete_read_this_turn() -> None:
    port = _FakePort(pages=(_page("ai-first", "AI FIRST"),), content=_LIST_PAGE)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "AI FIRST",
            "edits": [{"kind": "replace_page_content", "text": _NEW_PAGE}],
        },
    )

    assert message.artifact.is_error is True
    assert "You have not read all of 'AI FIRST'" in message.content
    assert port.proposed == []


def test_the_targeted_tool_works_on_a_page_read_only_in_part() -> None:
    """Unlike a whole-page replacement, a targeted change never resends text
    the model has not seen, so the page's first segment is enough; the tool
    rebuilds the rest from the same revision itself."""

    long_page = _TOPIC + "start\n" + ("x" * PAGE_READ_MAX_CHARS) + "\nend\n"
    port = _FakePort(pages=(_page("s1", "S"),), content=long_page)
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "S",
            "edits": [{"kind": "insert_passage", "anchor": "start", "text": "new"}],
        },
        turn,
    )

    assert message.artifact.is_error is False
    assert port.proposed == [("s1", long_page.replace("start\n", "start\nnew\n"))]


def test_replace_page_content_refuses_a_page_changed_since_it_was_read() -> None:
    port = _FakePort(pages=(_page("s1", "S"),), content="a\n")
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    port.set_content("b\n", revision_id="rev-2")
    message = _call(
        port,
        "wiki_edit_page",
        {"path": "S", "edits": [{"kind": "replace_page_content", "text": "c"}]},
        turn,
    )

    assert message.artifact.is_error is True
    assert "changed since you read it" in message.content
    assert port.proposed == []


def test_one_failing_change_proposes_nothing() -> None:
    port = _FakePort(pages=(_page("s1", "S"),), content="a\n")
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "S",
            "edits": [
                {"kind": "insert_passage", "anchor": "a", "text": "b"},
                {"kind": "replace_passage", "anchor": "missing", "text": "c"},
            ],
        },
        turn,
    )

    assert message.artifact.is_error is True
    assert "Edit 2" in message.content
    assert port.proposed == []


def test_changes_that_leave_the_page_as_it_is_are_not_proposed() -> None:
    port = _FakePort(pages=(_page("s1", "S"),), content="a\n")
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "S",
            "edits": [{"kind": "replace_passage", "anchor": "a", "text": "a"}],
        },
        turn,
    )

    assert message.artifact.is_error is True
    assert port.proposed == []


def test_replace_page_content_must_come_alone() -> None:
    """A whole-page replacement mixed with targeted edits would silently drop
    them; the model is told to choose."""

    port = _FakePort(pages=(_page("s1", "S"),), content="a\n")
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "S",
            "edits": [
                {"kind": "insert_passage", "anchor": "a", "text": "b"},
                {"kind": "replace_page_content", "text": "c"},
            ],
        },
        turn,
    )

    assert message.artifact.is_error is True
    assert "send it alone" in message.content
    assert port.proposed == []


def test_a_whole_page_replacement_reports_how_many_lines_it_changes() -> None:
    """A small model reached for replace_page_content to fill two fields and rewrote a
    section nobody asked about; the count shows the scope of what it sent."""

    port = _FakePort(pages=(_page("s1", "S"),), content=_TOPIC + "a\nb\nc\n")
    port.prepared_content = _TOPIC + "a\nB\nc\nd\n"
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "S"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "S",
            "edits": [{"kind": "replace_page_content", "text": "a\nB\nc\nd\n"}],
        },
        turn,
    )

    assert message.artifact.is_error is False
    assert "1 line(s) removed, 2 added" in message.content


def test_the_read_only_prompt_says_where_the_rules_are_changed() -> None:
    port = _FakePort(pages=(_page("a", "A"),))
    block, _ = asyncio.run(_TeamWikiPromptMiddleware(port, can_write=False)._compose())

    assert "no agent can change" in block


def test_a_deleted_line_leaves_no_blank_line() -> None:
    result = apply_page_edits(
        _LIST_PAGE, [_change("delete_passage", " * Marine MOINARD\n", "")]
    )
    by_line = apply_page_edits(
        _LIST_PAGE, [_change("delete_passage", " * Marine MOINARD", "")]
    )

    assert result == by_line == _LIST_PAGE.replace(" * Marine MOINARD\n", "")


def test_a_moved_section_lands_unchanged_after_its_target() -> None:
    page = "# T\n\n## A\n- a\n\n## B\n- b\n"
    moved = WikiPageEdit(kind="move_passage", anchor="## B", after="## A")
    first = WikiPageEdit(kind="move_passage", anchor="## B", after="# T")

    # A section is not split: B lands after the whole A section, and moving it
    # after the page title lands after the title's whole section — the page.
    assert apply_page_edits(page, [moved]) == page
    assert apply_page_edits(page, [first]) == page


def test_a_move_to_an_empty_target_goes_to_the_end() -> None:
    page = "x\ny\nz\n"
    moved = WikiPageEdit(kind="move_passage", anchor="x")

    assert apply_page_edits(page, [moved]) == "y\nz\nx\n"


@pytest.mark.parametrize(
    "edits",
    [
        [WikiPageEdit(kind="delete_passage", anchor="only line")],
        [WikiPageEdit(kind="replace_page_content", text="  ")],
        [WikiPageEdit(kind="replace_passage", anchor="only line", text="")],
    ],
)
def test_no_edit_can_empty_a_page(edits: list[WikiPageEdit]) -> None:
    """Field evidence (#3767): asked to delete a page, a small model tried to
    empty it instead. Pages are deleted by an editor, never by emptying."""

    with pytest.raises(_EditRefused, match="neither delete nor empty"):
        apply_page_edits("only line\n", edits)


def test_passage_edits_say_they_never_act_on_a_page() -> None:
    description = _tools(_FakePort(), "read_write")["wiki_edit_page"].description

    assert "None of them deletes" in description
    assert "insert_passage" in description and "move_passage" in description


_WORKSHOP = (
    "# Atelier\n\n"
    "## Animation\n- Marine : animation\n- Compte-rendu des ateliers\n\n"
    "## Objectifs\n- Priorités\n\n"
    "## Programme\n- Accueil\n\n"
    "## Livrables\n- Synthèse\n"
)


def test_moving_words_moves_their_whole_line_under_a_heading() -> None:
    """Live test (#3767): the model quoted "Compte-rendu…" without its "- ";
    the words moved alone and left an empty bullet behind."""

    moved = WikiPageEdit(
        kind="move_passage", anchor="Compte-rendu des ateliers", after="## Livrables"
    )

    assert apply_page_edits(_WORKSHOP, [moved]) == (
        "# Atelier\n\n"
        "## Animation\n- Marine : animation\n\n"
        "## Objectifs\n- Priorités\n\n"
        "## Programme\n- Accueil\n\n"
        "## Livrables\n- Compte-rendu des ateliers\n- Synthèse\n"
    )


def test_moving_a_heading_moves_its_section_after_the_target_section() -> None:
    """Live test (#3767): asked to move a section after another, the model
    quoted both titles; the title moved alone, into the target section."""

    moved = WikiPageEdit(
        kind="move_passage", anchor="## Livrables", after="## Objectifs"
    )

    assert apply_page_edits(_WORKSHOP, [moved]) == (
        "# Atelier\n\n"
        "## Animation\n- Marine : animation\n- Compte-rendu des ateliers\n\n"
        "## Objectifs\n- Priorités\n\n"
        "## Livrables\n- Synthèse\n\n"
        "## Programme\n- Accueil\n\n"
    )


def test_deleting_a_heading_deletes_its_section() -> None:
    removed = WikiPageEdit(kind="delete_passage", anchor="## Objectifs")

    assert apply_page_edits(_WORKSHOP, [removed]) == _WORKSHOP.replace(
        "## Objectifs\n- Priorités\n\n", ""
    )


def test_deleting_the_words_of_a_bullet_removes_the_bullet() -> None:
    removed = WikiPageEdit(kind="delete_passage", anchor="Compte-rendu des ateliers")

    assert apply_page_edits(_WORKSHOP, [removed]) == _WORKSHOP.replace(
        "- Compte-rendu des ateliers\n", ""
    )


def test_deleting_words_inside_a_sentence_keeps_the_rest_of_it() -> None:
    page = "Thales en Italie et en Espagne, basées sur des documents.\n"
    removed = WikiPageEdit(kind="delete_passage", anchor=", basées sur des documents")

    assert apply_page_edits(page, [removed]) == "Thales en Italie et en Espagne.\n"


def test_an_insert_or_move_reports_where_it_landed() -> None:
    page = (
        _TOPIC
        + "# A\n\n## Objectifs\n- Priorités\n\n## Livrables\n\nCompte-rendu des ateliers\n"
    )
    port = _FakePort(pages=(_page("a", "A"),), content=page)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "A",
            "edits": [
                {
                    "kind": "move_passage",
                    "anchor": "Compte-rendu des ateliers",
                    "after": "- Priorités",
                }
            ],
        },
    )

    assert (
        "'Compte-rendu des ateliers' now sits under '## Objectifs', after "
        "'- Priorités'" in message.content
    )
    assert "prepare a new edit instead of publishing" in message.content


def test_a_replace_reports_no_landing() -> None:
    port = _FakePort(pages=(_page("a", "A"),), content="# A\nold\n")
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "A",
            "edits": [{"kind": "replace_passage", "anchor": "old", "text": "new"}],
        },
    )

    assert "now sits" not in message.content


def test_a_heading_anchor_says_it_took_its_section() -> None:
    """Review of #3767: deleting a duplicate title by its line removed the rest
    of the page, and nothing in the result said so."""

    page = _TOPIC + "# T\n\nIntro.\n\n# Doublon\n\nTexte.\n\n## Sous-partie\n- a\n"
    port = _FakePort(pages=(_page("t", "T"),), content=page)
    message = _call(
        port,
        "wiki_edit_page",
        {"path": "T", "edits": [{"kind": "delete_passage", "anchor": "# Doublon"}]},
    )

    assert "'# Doublon' took its whole section: 4 line(s)" in message.content
    assert "use replace_passage with that line and an empty text" in message.content


def test_a_heading_line_alone_can_be_removed_with_replace() -> None:
    page = "# T\n\nIntro.\n\n# Doublon\n\nTexte.\n"
    removed = WikiPageEdit(kind="replace_passage", anchor="# Doublon\n\n", text="")

    assert apply_page_edits(page, [removed]) == "# T\n\nIntro.\n\nTexte.\n"


# Live test (weaver, 2026-12-03): a page created from the Wiki screen has no
# header, the control plane refuses an agent proposal without a native type,
# and every targeted edit of such a page failed with a bare 422.
_UNTYPED = "# Projets\n\n## Orion\n* Statut : En pause\n"
_ORION_EDIT = [
    {
        "kind": "replace_passage",
        "anchor": "Statut : En pause",
        "text": "Statut : Reprise en février",
    }
]


@pytest.mark.parametrize(
    "page_type",
    ["", "topic", "procedure", "decision", "reference", "source", "hub", "untyped"],
)
@pytest.mark.parametrize("rewrite", [False, True])
def test_edits_preserve_the_read_type_or_use_untyped(
    page_type: str, rewrite: bool
) -> None:
    # The port supplies the format owner's decoded type. The tool must not
    # interpret YAML itself or let replacement text reclassify the page.
    port = _FakePort(
        pages=(_page("projets", "Projets"),), content=_UNTYPED, page_type=page_type
    )
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "Projets"}, turn)
    edits = (
        [{"kind": "replace_page_content", "text": _NEW_PAGE}]
        if rewrite
        else _ORION_EDIT
    )
    message = _call(port, "wiki_edit_page", {"path": "Projets", "edits": edits}, turn)

    assert message.artifact.is_error is False
    assert port.prepare_types == [page_type or "untyped"]
    assert port.propose_bases == ["rev-1"]
    assert port.proposed == [
        (
            "projets",
            _NEW_PAGE
            if rewrite
            else _UNTYPED.replace("En pause", "Reprise en février"),
        )
    ]
    assert "page_type" not in turn["wiki_edit_page"].args


def test_edits_that_change_nothing_are_still_refused_on_an_untyped_page() -> None:
    port = _FakePort(pages=(_page("projets", "Projets"),), content=_UNTYPED)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "Projets",
            "edits": [
                {"kind": "replace_passage", "anchor": "En pause", "text": "En pause"}
            ],
        },
    )

    assert "leave the page as it is" in message.content
    assert port.proposed == []


def test_a_type_only_change_is_not_proposed_after_restoring_the_type() -> None:
    original = "---\ntype: procedure\n---\nBody"
    port = _FakePort(pages=(_page("s1", "S"),), content=original, page_type="procedure")
    port.prepared_content = original
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "S",
            "edits": [
                {
                    "kind": "replace_passage",
                    "anchor": "type: procedure",
                    "text": "type: topic",
                }
            ],
        },
    )
    assert "leave the page as it is" in message.content
    assert port.proposed == []


@pytest.mark.parametrize("fence", ["```python", "~~~python", "````python", "   ~~~"])
def test_section_edits_keep_fenced_code_together(fence: str) -> None:
    close = fence.replace("python", "")
    section = f"## A\n{fence}\n# comment\n## example\nvalue\n{close}\n\n"
    page = "# T\n\n" + section + "## B\nKeep\n"

    assert (
        apply_page_edits(page, [WikiPageEdit(kind="delete_passage", anchor="## A")])
        == "# T\n\n## B\nKeep\n"
    )
    assert (
        apply_page_edits(
            page, [WikiPageEdit(kind="move_passage", anchor="## A", after="## B")]
        )
        == "# T\n\n## B\nKeep\n\n" + section
    )


@pytest.mark.parametrize("fence", ["```", "~~~", "````", "   ~~~"])
def test_a_code_comment_anchor_is_not_a_section(fence: str) -> None:
    page = f"# T\n{fence}\n# comment\nvalue\n{fence}\n## End\nKeep\n"
    assert apply_page_edits(
        page, [WikiPageEdit(kind="delete_passage", anchor="# comment")]
    ) == page.replace("# comment\n", "")
    assert apply_page_edits(
        page, [WikiPageEdit(kind="move_passage", anchor="# comment", after="value")]
    ) == page.replace("# comment\nvalue", "value\n# comment")
    assert (
        cap_module._section_notes(
            page, [WikiPageEdit(kind="delete_passage", anchor="# comment")]
        )
        == ""
    )


def test_section_boundaries_follow_markdown_fence_closing_rules() -> None:
    page = "# T\n## A\n````python\n```\n# comment\n~~~~\n## B\nKeep\n"
    assert (
        apply_page_edits(page, [WikiPageEdit(kind="delete_passage", anchor="## A")])
        == "# T\n"
    )


def test_landing_notes_ignore_code_comments() -> None:
    page = "# T\n## A\n~~~python\n# comment\nvalue\n~~~\nadded\n"
    notes = cap_module._landing_notes(
        page, [WikiPageEdit(kind="insert_passage", text="added")]
    )
    assert "under '## A'" in notes
    assert "under '# comment'" not in notes


@pytest.mark.parametrize("remaining_body", ["", " \n\t\r\n"])
@pytest.mark.parametrize(
    "kind", ["delete_passage", "replace_passage", "replace_page_content"]
)
def test_the_tool_refuses_a_header_without_body(kind: str, remaining_body: str) -> None:
    original = _TOPIC + "# T\n"
    port = _FakePort(pages=(_page("t", "T"),), content=original, page_type="topic")
    port.prepared_content = _TOPIC + remaining_body
    port.prepared_body = remaining_body
    turn = _tools(port, "read_write")
    _call(port, "wiki_read_page", {"path": "T"}, turn)
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "T",
            "edits": [
                {
                    "kind": kind,
                    "anchor": "# T",
                    "text": _TOPIC if kind == "replace_page_content" else "",
                }
            ],
        },
        turn,
    )
    assert message.artifact.is_error is True
    assert "neither delete nor empty" in message.content
    assert port.proposed == []
    assert port.prepare_types == ["topic"]


def test_a_nonempty_canonical_body_keeps_its_header_and_type() -> None:
    prefix = "---\r\ntype: procedure\r\nx-extra: keep\r\n---\r\n"
    port = _FakePort(
        pages=(_page("t", "T"),), content=prefix + "old", page_type="procedure"
    )
    port.prepared_content = prefix + "new"
    port.prepared_body = "new"
    message = _call(
        port,
        "wiki_edit_page",
        {
            "path": "T",
            "edits": [{"kind": "replace_passage", "anchor": "old", "text": "new"}],
        },
    )
    assert message.artifact.is_error is False
    assert port.proposed == [("t", prefix + "new")]
    assert port.prepare_types == ["procedure"]


@pytest.mark.parametrize("separator", ["\v", "\u2028", "\r\n"])
def test_heading_offsets_follow_markdown_line_breaks(separator: str) -> None:
    page = f"# T\nText{separator}continued\n## A\nRemove\n## B\nKeep\n"
    assert (
        apply_page_edits(page, [WikiPageEdit(kind="delete_passage", anchor="## A")])
        == f"# T\nText{separator}continued\n## B\nKeep\n"
    )


@pytest.mark.parametrize("newline", ["\n", "\r\n"])
def test_markdown_sections_ignore_code_fences_inside_yaml_scalars(newline: str) -> None:
    header = "---\ntype: topic\ndescription: |\n  ---\n  ```\n  example\n---\n".replace(
        "\n", newline
    )
    body = "# T\n## A\nRemove\n## B\nKeep\n".replace("\n", newline)
    assert apply_page_edits(
        header + body, [WikiPageEdit(kind="delete_passage", anchor="## A")]
    ) == header + "# T\n## B\nKeep\n".replace("\n", newline)


def test_a_markdown_rule_is_not_a_frontmatter_delimiter() -> None:
    page = "----\n## A\nRemove\n----\n## B\nKeep\n"
    assert (
        apply_page_edits(page, [WikiPageEdit(kind="delete_passage", anchor="## A")])
        == "----\n## B\nKeep\n"
    )


def test_published_file_listing_exposes_exact_source_identity_not_in_compact_index() -> (
    None
):
    page = WikiPageRef(
        page_id="file-page",
        slug="source-pdf",
        title="Reference.pdf",
        kind="file",
        document_id="published-copy",
        sha256="a" * 64,
    )
    body, next_offset = _format_page_batch([page], offset=0)
    assert "Reference.pdf (file)" in body
    assert "document_id=published-copy" in body
    assert f"sha256={'a' * 64}" in body
    assert next_offset is None
    assert cap_module._format_index([page]) == "- Reference.pdf (file)"


def test_file_listing_does_not_invent_missing_published_identity() -> None:
    pages = [
        WikiPageRef(page_id="file", slug="file", title="Pending.pdf", kind="file"),
        WikiPageRef(page_id="page", slug="page", title="Procedure"),
    ]
    body, _ = _format_page_batch(pages, offset=0)
    assert "document_id=" not in body
    assert "sha256=" not in body


def test_file_identity_counts_toward_listing_pagination(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = [
        WikiPageRef(
            page_id=f"page-{index}",
            slug=f"file-{index}",
            title=f"Source {index}.pdf",
            kind="file",
            document_id=f"copy-{index}",
            sha256=str(index) * 64,
        )
        for index in range(2)
    ]
    monkeypatch.setattr(cap_module, "LIST_PAGES_MAX_CHARS", 150)
    first, next_offset = _format_page_batch(pages, offset=0)
    assert "document_id=copy-0" in first
    assert "copy-1" not in first
    assert next_offset == 1
    second, end = _format_page_batch(pages, offset=next_offset)
    assert "document_id=copy-1" in second
    assert end is None


class _TwoWikiPort(_FakePort):
    """A team agent run in a project: its team's wiki is reachable too."""

    def wikis(self) -> tuple[Any, ...]:
        return ("conversation", "agent")


def _tool_args(port: _FakePort, mode: str = "read") -> dict[str, set[str]]:
    return {name: set(tool.args) for name, tool in _tools(port, mode).items()}


def test_the_wiki_argument_is_offered_only_with_a_second_wiki() -> None:
    for mode in ("read", "read_write"):
        one = _tool_args(_FakePort(), mode)
        two = _tool_args(_TwoWikiPort(), mode)
        assert all("wiki" not in args for args in one.values())
        named = {name for name, args in two.items() if "wiki" in args}
        # Every tool naming a page names its wiki; submitting reads the
        # proposal wherever it is.
        assert named == set(two) - {"wiki_submit_proposal"}
        assert "wiki_switch" not in two


def test_each_call_acts_on_the_wiki_it_names() -> None:
    port = _TwoWikiPort(pages=(_page("a", "Team page"),), content="Body")
    args = {"path": "Team page", "wiki": "agent"}
    text = _call(port, "wiki_read_page", args).content
    assert "Body" in text
    assert ("read_page", "agent") in port.wiki_calls
    assert ("list_pages", "agent") in port.wiki_calls
    port.wiki_calls.clear()
    _call(port, "wiki_read_page", {"path": "Team page"})
    # Nothing was remembered from the previous call.
    assert ("read_page", "conversation") in port.wiki_calls
    assert all(wiki == "conversation" for _, wiki in port.wiki_calls)


def test_a_one_wiki_turn_reads_its_conversation_wiki() -> None:
    port = _FakePort(pages=(_page("a", "Page"),), content="Body")
    _call(port, "wiki_read_page", {"path": "Page"})
    assert port.wiki_calls and all(w == "conversation" for _, w in port.wiki_calls)


@pytest.mark.asyncio
async def test_two_wikis_bring_both_rules_and_say_how_to_reach_the_other() -> None:
    port = _TwoWikiPort(rules="Cite sources.")
    middleware = _TeamWikiPromptMiddleware(port, can_write=True)
    block, rules = await middleware._compose()
    assert 'wiki="agent"' in block
    assert "explicitly asks" in block
    assert ("read_rules", "agent") in port.wiki_calls
    assert rules.count("Cite sources.") == 2


@pytest.mark.asyncio
async def test_one_wiki_reads_only_its_own_rules() -> None:
    port = _FakePort(rules="Cite sources.")
    block, rules = await _TeamWikiPromptMiddleware(port, can_write=True)._compose()
    assert 'wiki="agent"' not in block
    assert rules.count("Cite sources.") == 1
    assert sorted(port.wiki_calls) == [
        ("list_pages", "conversation"),
        ("read_rules", "conversation"),
    ]


class _NamedTwoWikiPort(_TwoWikiPort):
    """Two wikis with their own pages, hits and spaces: a project's and its
    team's."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.pages_by_wiki: dict[str, tuple[WikiPageRef, ...]] = {
            "conversation": (_page("roadmap", "Roadmap"),),
            "agent": (_page("policy", "Policy"), _page("stacks", "Stacks", "policy")),
        }
        self.hits_by_wiki: dict[str, WikiSearchResult] = {
            "conversation": _hits("roadmap", "Roadmap", next_offset=None),
            "agent": _hits("stacks", "Stacks", next_offset=10),
        }
        self.failing_wiki: str | None = None

    def wiki_space(self, wiki: Any = "conversation") -> WikiSpace | None:
        if wiki == "agent":
            return WikiSpace(space_id="team-9", kind="team", name="Tech  Board")
        return WikiSpace(space_id="space-1", kind="project", name="Portal")

    async def search(
        self,
        query: str,
        *,
        page_type: str | None = None,
        tag: str | None = None,
        offset: int = 0,
        wiki: str = "conversation",
    ) -> WikiSearchResult:
        self.wiki_calls.append(("search", wiki))
        if wiki == self.failing_wiki:
            raise TeamWikiPortError("down", status_code=503)
        return self.hits_by_wiki[wiki]

    async def list_pages(
        self, *, wiki: str = "conversation"
    ) -> tuple[WikiPageRef, ...]:
        self.wiki_calls.append(("list_pages", wiki))
        return self.pages_by_wiki[wiki]


def _hits(slug: str, title: str, *, next_offset: int | None) -> WikiSearchResult:
    return WikiSearchResult(
        hits=(
            WikiSearchHit(
                page_id=slug,
                slug=slug,
                title=title,
                page_type="topic",
                description="",
                excerpt=f"{title} excerpt",
            ),
        ),
        next_offset=next_offset,
        truncated=False,
    )


def test_an_unnamed_search_covers_both_wikis_and_labels_each_hit() -> None:
    port = _NamedTwoWikiPort()
    text = _call(port, "wiki_search", {"query": "stack"}).content
    assert sorted(c for c in port.wiki_calls if c[0] == "search") == [
        ("search", "agent"),
        ("search", "conversation"),
    ]
    assert '- wiki="conversation" (project "Portal") | Roadmap | type=topic' in text
    # The team's page is found, with what a read of it has to name.
    assert '- wiki="agent" (team "Tech Board") | Policy / Stacks | type=topic' in text
    assert "passing the wiki its result names" in text
    assert 'Call wiki_search with wiki="agent", offset=10' in text


def test_a_named_search_keeps_the_one_wiki_output() -> None:
    port = _NamedTwoWikiPort()
    text = _call(port, "wiki_search", {"query": "stack", "wiki": "agent"}).content
    assert [c for c in port.wiki_calls if c[0] == "search"] == [("search", "agent")]
    assert "- Policy / Stacks | type=topic | Stacks excerpt" in text
    assert "wiki=" not in text
    assert "Call wiki_search with offset=10" in text


def test_one_unreachable_wiki_leaves_the_other_results_usable() -> None:
    port = _NamedTwoWikiPort()
    port.failing_wiki = "conversation"
    text = _call(port, "wiki_search", {"query": "stack"}).content
    assert "Policy / Stacks" in text
    assert 'Could not search wiki="conversation" (project "Portal")' in text


def test_an_unnamed_listing_points_to_the_other_wiki() -> None:
    port = _NamedTwoWikiPort()
    text = _call(port, "wiki_list_pages", {}).content
    assert "- Roadmap" in text and "Policy" not in text
    assert 'Also available: wiki="agent" (team "Tech Board")' in text
    named = _call(port, "wiki_list_pages", {"wiki": "agent"}).content
    assert "- Policy / Stacks" in named
    assert "entries of its own" not in named


def test_a_one_wiki_listing_has_no_pointer() -> None:
    port = _FakePort(pages=(_page("a", "Page"),))
    assert "entries of its own" not in _call(port, "wiki_list_pages", {}).content


@pytest.mark.asyncio
async def test_the_two_wiki_prompt_names_both_spaces() -> None:
    port = _NamedTwoWikiPort()
    block, _ = await _TeamWikiPromptMiddleware(port, can_write=True)._compose()
    assert 'wiki="conversation" (project "Portal")' in block
    assert 'wiki="agent" (team "Tech Board")' in block
    assert "wiki_search without a wiki searches both" in block


def _gate(port: TeamWikiPort, proposal_id: str, messages: list[Any]) -> dict[str, Any]:
    spec = TeamWikiCapability().hitl_specs()[0]
    assert spec.metadata is not None
    return dict(
        spec.metadata(
            HitlGateRequest(
                tool_call={
                    "name": "wiki_submit_proposal",
                    "args": {"proposal_id": proposal_id},
                    "id": "c2",
                },
                tool=None,
                context=_ctx(port, "read_write"),
                messages=messages,
            )
        )
    )


def test_the_approval_names_the_team_wiki_receiving_a_proposal() -> None:
    port = _NamedTwoWikiPort()
    drafted = _call(
        port,
        "wiki_create_page",
        {"title": "Exception", "content_md": _NEW_PAGE, "wiki": "agent"},
    )
    assert json.loads(drafted.content.split("\n", 1)[0])["wiki"] == "agent"
    assert _gate(port, "prop-1", [drafted]) == {
        "wiki": "agent",
        "wiki_space_id": "team-9",
        "wiki_space_kind": "team",
        "wiki_space_name": "Tech  Board",
    }
    # A draft the gate cannot place leaves the card to find it by itself.
    assert _gate(port, "other", [drafted]) == {}


def test_the_approval_names_the_project_wiki_by_default() -> None:
    port = _NamedTwoWikiPort()
    drafted = _call(
        port, "wiki_create_page", {"title": "Exception", "content_md": _NEW_PAGE}
    )
    assert _gate(port, "prop-1", [drafted])["wiki_space_id"] == "space-1"


def test_a_one_wiki_approval_needs_no_history() -> None:
    port = _FakePort()
    drafted = _call(
        port, "wiki_create_page", {"title": "Exception", "content_md": _NEW_PAGE}
    )
    # The single wiki is not named to the model.
    assert "wiki" not in json.loads(drafted.content.split("\n", 1)[0])
    # The base port knows no space: the wiki alone is named.
    assert _gate(port, "prop-1", []) == {"wiki": "conversation"}


class _SpacePort(_FakePort):
    """One wiki, in a space of a given kind."""

    def __init__(self, kind: str, name: str) -> None:
        super().__init__()
        self._space = WikiSpace(space_id="s", kind=cast(Any, kind), name=name)

    def wiki_space(self, wiki: Any = "conversation") -> WikiSpace | None:
        return self._space


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("kind", "name", "expected"),
    [
        ("team", "Service Desk", "the team wiki (Service Desk)"),
        ("project", "Client Run", "the project wiki (Client Run)"),
        ("personal", "Me", "the wiki of the user's personal space"),
    ],
)
async def test_one_wiki_is_named_after_its_own_space(
    kind: str, name: str, expected: str
) -> None:
    block, _ = await _TeamWikiPromptMiddleware(
        _SpacePort(kind, name), can_write=True
    )._compose()
    assert block.startswith(f"This is {expected}:")
    assert "The team's own knowledge base" not in block
    assert 'wiki="agent"' not in block


@pytest.mark.asyncio
async def test_in_a_project_the_teams_knowledge_base_means_the_agent_wiki() -> None:
    """Field evidence: 0 of 6 "add it to the team's knowledge base" requests
    reached the team's wiki while the project's was called the team's."""

    block, _ = await _TeamWikiPromptMiddleware(
        _NamedTwoWikiPort(), can_write=True
    )._compose()
    assert block.startswith("This is the project wiki (Portal):")
    assert (
        "When users speak of the team's wiki or knowledge base, or name "
        '"Tech Board", they mean wiki="agent"'
    ) in block
    assert "only when the user explicitly asks for the team wiki (Tech Board)" in block


def test_the_prompt_fragments_do_not_call_every_wiki_a_team_wiki() -> None:
    from langchain_core.messages import AIMessage, SystemMessage

    port = _SpacePort("project", "Run")
    port._rules = "R"
    request = ModelRequest(
        model=FakeMessagesListChatModel(responses=[]),
        messages=[],
        system_message=SystemMessage(
            content="<tools>\nT\n</tools>\n\n<agent_instructions>\nA\n</agent_instructions>"
        ),
    )
    seen: list[str] = []

    async def _model(sent: ModelRequest) -> ModelResponse:
        seen.append(sent.system_prompt or "")
        return ModelResponse(result=[AIMessage(content="ok")])

    asyncio.run(
        _TeamWikiPromptMiddleware(port, can_write=False).awrap_model_call(
            request, _model
        )
    )
    (sent,) = seen
    assert "## Wiki\n" in sent and "## Wiki rules" in sent
    assert "Team wiki" not in sent
    assert "the project wiki (Run)" in sent


# --- N3: only a draft opens the approval -----------------------------------


def _submit_message(proposal_id: str, note: dict[str, str] | None) -> Any:
    from langchain_core.messages import AIMessage

    return AIMessage(
        content="",
        tool_calls=[
            {
                "name": "wiki_submit_proposal",
                "args": {"proposal_id": proposal_id},
                "id": "c9",
            }
        ],
        additional_kwargs=(
            {"fred_wiki_submissions": {"c9": note}} if note is not None else {}
        ),
    )


def _gate_request(port: TeamWikiPort, message: Any) -> HitlGateRequest:
    return HitlGateRequest(
        tool_call=message.tool_calls[0],
        tool=None,
        context=_ctx(port, "read_write"),
        messages=[message],
    )


@pytest.mark.parametrize(
    ("note", "gated"),
    [
        ({"status": "draft", "wiki": "agent"}, True),
        ({"status": "published", "wiki": "conversation"}, False),
        ({"status": "pending", "wiki": "conversation"}, False),
        ({"status": "unknown"}, False),
        # The status could not be read: the person is still asked.
        (None, True),
    ],
)
def test_only_a_draft_opens_the_approval(
    note: dict[str, str] | None, gated: bool
) -> None:
    spec = TeamWikiCapability().hitl_specs()[0]
    assert spec.when is not None and spec.require is True
    assert spec.when(_gate_request(_FakePort(), _submit_message("p", note))) is gated


def test_a_draft_from_an_earlier_turn_names_its_wiki_at_the_gate() -> None:
    """No preparing result in this turn's history: the status read at the
    model call says which wiki holds the draft."""

    port = _NamedTwoWikiPort()
    message = _submit_message("old", {"status": "draft", "wiki": "agent"})
    spec = TeamWikiCapability().hitl_specs()[0]
    assert spec.metadata is not None
    assert spec.metadata(_gate_request(port, message)) == {
        "wiki": "agent",
        "wiki_space_id": "team-9",
        "wiki_space_kind": "team",
        "wiki_space_name": "Tech  Board",
    }


@pytest.mark.parametrize(
    ("note", "expected"),
    [
        ({"status": "published", "wiki": "conversation"}, "already published"),
        ({"status": "pending", "wiki": "agent"}, "already submitted"),
        ({"status": "unknown"}, "not a draft of this conversation"),
    ],
)
def test_submitting_a_non_draft_is_refused_with_what_to_do(
    note: dict[str, str], expected: str
) -> None:
    from types import SimpleNamespace

    port = _FakePort()
    submit = _tools(port, "read_write")["wiki_submit_proposal"]
    runtime = SimpleNamespace(
        state={"messages": [_submit_message("page-1", note)]}, tool_call_id="c9"
    )
    text, result = asyncio.run(submit.coroutine(proposal_id="page-1", runtime=runtime))
    assert expected in text
    assert "prepare a draft first with wiki_edit_page or wiki_create_page" in text
    assert result.failure.code == ToolFailureCode.invalid_arguments
    # Nothing was read as if the person had decided.
    assert port.published == []


def _model_response(*messages: Any) -> ModelResponse:
    return ModelResponse(result=list(messages))


@pytest.mark.parametrize(
    ("raises", "expected"),
    [
        (None, {"status": "published", "wiki": "conversation"}),
        (TeamWikiPortError("bad id", status_code=422), {"status": "unknown"}),
        (TeamWikiPortError("down", status_code=503), None),
    ],
)
def test_the_model_call_records_what_each_submitted_id_is(
    raises: Exception | None, expected: dict[str, str] | None
) -> None:
    port = _FakePort(raises=raises)
    message = _submit_message("p", None)

    async def handler(_: ModelRequest) -> ModelResponse:
        return _model_response(message)

    middleware = _TeamWikiPromptMiddleware(port, can_write=True)
    middleware._block = ("", "")
    request = ModelRequest(model=FakeMessagesListChatModel(responses=[]), messages=[])
    asyncio.run(middleware.awrap_model_call(request, handler))
    notes = message.additional_kwargs.get("fred_wiki_submissions", {})
    assert notes.get("c9") == expected


def test_a_read_only_turn_reads_no_status() -> None:
    port = _FakePort()
    message = _submit_message("p", None)

    async def handler(_: ModelRequest) -> ModelResponse:
        return _model_response(message)

    middleware = _TeamWikiPromptMiddleware(port, can_write=False)
    middleware._block = ("", "")
    request = ModelRequest(model=FakeMessagesListChatModel(responses=[]), messages=[])
    asyncio.run(middleware.awrap_model_call(request, handler))
    assert port.published == []
    assert "fred_wiki_submissions" not in message.additional_kwargs


class _ScriptedModel(FakeMessagesListChatModel):
    def bind_tools(self, tools: Any, **kwargs: Any) -> Any:
        return self


@pytest.mark.parametrize("status", ["published", "draft"])
def test_the_compiled_agent_asks_only_for_a_draft(
    status: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Through the real ReAct loop: the status read at the model call, the
    gate and the tool's injected state agree, for a draft of an earlier turn
    and for the id of something already published."""

    from types import SimpleNamespace

    from fred_runtime.react.react_tool_loop import build_tool_loop_compiled_react_agent
    from fred_runtime.runtime_support import tool_execution
    from fred_runtime.runtime_support.tool_approval import CapabilityHitlBinding
    from fred_sdk.contracts.models import ToolApprovalPolicy
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
    from langgraph.checkpoint.memory import InMemorySaver

    # The admitted turn itself is not what this test is about.
    monkeypatch.setattr(
        tool_execution,
        "current_turn",
        lambda: SimpleNamespace(check_context=lambda *_: None),
    )
    port = _NamedTwoWikiPort()
    port.status = status
    ctx = _ctx(port, "read_write")
    capability = TeamWikiCapability()
    tools = list(capability.tools(ctx))
    by_name = {t.name: t for t in tools}
    model = _ScriptedModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "wiki_submit_proposal",
                        "args": {"proposal_id": "p-old"},
                        "id": "c9",
                    }
                ],
            ),
            AIMessage(content="done"),
        ]
    )
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(session_id="s", user_id="u", space_id="s-1"),
        portable_context=PortableContext(
            request_id="r",
            correlation_id="c",
            actor="u",
            tenant="default",
            environment=PortableEnvironment.DEV,
        ),
    )
    agent: Any = build_tool_loop_compiled_react_agent(
        model=model,
        tools=tools,
        system_prompt="S",
        binding=binding,
        approval_policy=ToolApprovalPolicy(enabled=False),
        checkpointer=InMemorySaver(),
        definition=cast(Any, type("D", (), {"agent_id": "a"})()),
        available_tool_names=set(by_name),
        capability_middleware=capability.middleware(ctx),
        capability_hitl={
            spec.tool: CapabilityHitlBinding(
                spec=spec, context=ctx, tool=by_name[spec.tool]
            )
            for spec in capability.hitl_specs()
        },
    )

    async def _run() -> list[Any]:
        updates: list[Any] = []
        async for mode, update in agent.astream(
            {"messages": [HumanMessage("submit it")]},
            config={"configurable": {"thread_id": status}},
            stream_mode=["updates"],
        ):
            updates.append(update)
        return updates

    updates = asyncio.run(_run())
    interrupts = [u["__interrupt__"] for u in updates if "__interrupt__" in u]
    tool_messages = [
        m
        for u in updates
        for value in u.values()
        if isinstance(value, dict)
        for m in value.get("messages", [])
        if isinstance(m, ToolMessage)
    ]
    if status == "draft":
        (raw,) = interrupts
        payload = raw[0].value
        # The default wiki holds it: the status read says so (no history).
        assert payload["metadata"]["wiki_space_name"] == "Portal"
        assert tool_messages == []
    else:
        assert interrupts == []
        (refusal,) = tool_messages
        assert "already published in the wiki, not a draft" in str(refusal.content)


@pytest.mark.asyncio
async def test_prompt_403_does_not_hide_a_concurrent_run_stop(monkeypatch):
    port = _FakePort()
    stop = AuthorityLostError()

    async def read_rules():
        raise TeamWikiPortError("refused", status_code=403)

    async def list_pages():
        await asyncio.sleep(0)
        raise stop

    monkeypatch.setattr(port, "read_rules", read_rules)
    monkeypatch.setattr(port, "list_pages", list_pages)
    with pytest.raises(AuthorityLostError) as raised:
        await _TeamWikiPromptMiddleware(port, can_write=False)._compose()
    assert raised.value is stop


@pytest.mark.asyncio
async def test_inherited_wiki_is_discovered_without_inheriting_its_rules() -> None:
    class InheritedPort(_NamedTwoWikiPort):
        def wikis(self) -> tuple[Any, ...]:
            return ("conversation", "agent", "organization")

        def wiki_space(self, wiki: Any = "conversation") -> WikiSpace | None:
            if wiki == "organization":
                return WikiSpace(space_id="org-1", kind="organization", name="Common")
            return super().wiki_space(wiki)

    port = InheritedPort()
    port.pages_by_wiki["organization"] = (_page("common", "Common policy"),)
    port.hits_by_wiki["organization"] = _hits(
        "common", "Common policy", next_offset=None
    )
    block, _ = await _TeamWikiPromptMiddleware(port, can_write=True)._compose()
    assert 'wiki="organization" (organization "Common")' in block
    assert ("read_rules", "organization") not in port.wiki_calls
    port.wiki_calls.clear()
    result = await _tools(port)["wiki_search"].ainvoke({"query": "policy"})
    assert {wiki for method, wiki in port.wiki_calls if method == "search"} == set(
        port.wikis()
    )
    assert "Common policy" in str(result)
