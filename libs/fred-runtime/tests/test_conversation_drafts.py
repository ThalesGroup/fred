# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""The drafts manifest a proposed action carries: advisory, bounded, never failing."""

from __future__ import annotations

from typing import Any, cast

import pytest
from fred_runtime.conversation_filesystem import (
    ConversationTextFileMetadata,
    ConversationTextNamespacePort,
)
from fred_runtime.runtime_support.conversation_drafts import (
    MAX_KIND_BYTES,
    conversation_drafts,
)
from fred_sdk.contracts.capability import AgentCapability, EmptyModel
from fred_sdk.contracts.capability.drafts import ConversationDrafts


class _Drafting(AgentCapability[EmptyModel, EmptyModel, EmptyModel]):
    ConfigModel = EmptyModel

    def __init__(self, drafts: ConversationDrafts | None | Exception) -> None:
        self.drafts = drafts
        self.asked: list[tuple[str, str, str]] = []

    async def conversation_drafts(
        self, session_id: str, user_id: str, agent_instance_id: str
    ) -> ConversationDrafts | None:
        self.asked.append((session_id, user_id, agent_instance_id))
        if isinstance(self.drafts, Exception):
            raise self.drafts
        return self.drafts


class _Workspace:
    def __init__(self, *paths: str) -> None:
        self.paths = paths

    async def list_metadata(
        self, path: str = ""
    ) -> tuple[ConversationTextFileMetadata, ...]:
        return tuple(ConversationTextFileMetadata(path=p, size=1) for p in self.paths)


async def _manifest(*capabilities: Any, workspace: Any = None):
    return await conversation_drafts(
        capabilities,
        cast(ConversationTextNamespacePort | None, workspace),
        session_id="s-1",
        user_id="u-1",
        agent_instance_id="a-1",
    )


@pytest.mark.asyncio
async def test_each_reported_kind_lists_its_drafts_and_none_stays_reported():
    written = _Drafting(
        ConversationDrafts(kind="writable_document", refs=frozenset({"d2", "d1"}))
    )
    template = _Drafting(ConversationDrafts(kind="word_template"))
    silent = _Drafting(None)
    manifest = await _manifest(
        written, template, silent, workspace=_Workspace("out/a.md", ".deep/x")
    )
    assert manifest == {
        "writable_document": ["d1", "d2"],
        "word_template": [],
        "workspace_file": ["out/a.md"],
    }
    assert written.asked == [("s-1", "u-1", "a-1")]


@pytest.mark.asyncio
async def test_capabilities_sharing_a_kind_report_their_union():
    manifest = await _manifest(
        _Drafting(ConversationDrafts(kind="writable_document", refs=frozenset({"a"}))),
        _Drafting(ConversationDrafts(kind="writable_document", refs=frozenset({"b"}))),
    )
    assert manifest == {"writable_document": ["a", "b"]}


@pytest.mark.asyncio
async def test_a_failure_leaves_every_kind_unreported():
    manifest = await _manifest(
        _Drafting(ConversationDrafts(kind="word_template")),
        _Drafting(RuntimeError("store down")),
    )
    assert manifest is None


@pytest.mark.asyncio
async def test_a_kind_past_the_bound_is_unreported():
    many = frozenset(f"doc-{i:06d}" for i in range(MAX_KIND_BYTES // 8))
    manifest = await _manifest(
        _Drafting(ConversationDrafts(kind="writable_document", refs=many)),
        workspace=_Workspace("a.md"),
    )
    assert manifest == {"workspace_file": ["a.md"]}
