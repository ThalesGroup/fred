# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Corpus search sends the turn's space to Knowledge Flow and refuses unsupported sources."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

import httpx
import pytest
from fred_core.documents.selection import DocumentScope
from fred_runtime.integrations.v2_runtime import adapters as adapters_module
from fred_runtime.model_routing.turn import TurnAuthority
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.run_scope import RunScope
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.models import AgentTuning, MCPServerRef
from fred_sdk.contracts.runtime import DocumentPortCallError
from fred_sdk.contracts.weaver import WeaverRuntimeBinding
from weaver_fixtures import resolved_binding


class _Settings:
    id: str = "agent-1"
    team_id: str | None = None
    tuning: AgentTuning | None = None
    active_mcp_servers: Sequence[MCPServerRef] = ()


class _Client:
    def __init__(self, error: Exception | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.error = error

    async def search(self, **kwargs: Any) -> list[Any]:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return []


def _adapter(
    client: _Client, monkeypatch: pytest.MonkeyPatch, **fields: Any
) -> tuple[adapters_module.DocumentSearchAdapter, TurnAuthority]:
    monkeypatch.setattr(adapters_module, "VectorSearchClient", lambda **_kw: client)
    data = resolved_binding().model_dump(mode="json")
    data["attachments"] = fields.pop("attachments", [])
    if data["attachments"]:
        data["conversation_id"] = str(UUID(int=301))
    binding = WeaverRuntimeBinding.model_validate(data)
    authority = TurnAuthority(binding, None)
    context = RuntimeContext(
        user_id=binding.subject_id,
        session_id=binding.conversation_id,
        space_id=str(binding.space.id),
        agent_instance_id=str(binding.agent.instance_id),
        **fields,
    )
    bound = BoundRuntimeContext(
        runtime_context=context,
        portable_context=PortableContext(
            request_id="request",
            correlation_id="correlation",
            actor=binding.subject_id,
            tenant=str(binding.space.id),
            environment=PortableEnvironment.DEV,
        ),
    )
    return adapters_module.DocumentSearchAdapter(
        binding=bound, settings=_Settings()
    ), authority


@pytest.mark.asyncio
@pytest.mark.parametrize("rag_scope", ["hybrid", "corpus_only", "general_only"])
@pytest.mark.parametrize("corpus_enabled", [True, False])
async def test_sources_bound_the_turn_scope(
    rag_scope: str, corpus_enabled: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _Client()
    adapter, authority = _adapter(client, monkeypatch, search_rag_scope=rag_scope)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        result = await adapter.search(
            "q", include_attachments=False, include_team_documents=corpus_enabled
        )
    assert result.hits == ()
    if rag_scope == "general_only" or not corpus_enabled:
        assert client.calls == []
    else:
        assert (
            client.calls[0]["document_context"].space_id == authority.binding.space.id
        )


@pytest.mark.asyncio
async def test_empty_scope_does_not_search(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _Client()
    adapter, authority = _adapter(client, monkeypatch)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        assert (
            await adapter.search("q", include_attachments=False, document_uids=[])
        ).hits == ()
    assert client.calls == []


@pytest.mark.asyncio
async def test_closed_or_missing_turn_cannot_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _Client()
    adapter, authority = _adapter(client, monkeypatch)
    with pytest.raises(AuthorityLostError):
        await adapter.search("q", include_attachments=False)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        authority.close()
        with pytest.raises(AuthorityLostError):
            await adapter.search("q", include_attachments=False)
    assert client.calls == []


@pytest.mark.asyncio
async def test_failure_is_not_an_empty_result(monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, authority = _adapter(_Client(httpx.ReadTimeout("timed out")), monkeypatch)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        with pytest.raises(DocumentPortCallError) as exc:
            await adapter.search("q", include_attachments=False)
    assert exc.value.timed_out


@pytest.mark.asyncio
async def test_weaver_selections_are_transmitted_without_id_list_intersection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fred_core.documents.selection import DocumentScope

    folder = "00000000-0000-0000-0000-000000000201"
    doc = "00000000-0000-0000-0000-000000000101"
    client = _Client()
    adapter, authority = _adapter(client, monkeypatch, selected_document_uids=[doc])
    with RunScope.open() as run:
        run.turn_authority = authority
        authority.start(run)
        await adapter.search("q", library_tag_ids=[folder], include_attachments=False)
    assert client.calls[0]["document_context"].document_scope == DocumentScope.from_ids(
        [folder]
    ).intersect(DocumentScope.from_ids(document_ids=[doc]))


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [False, True])
@pytest.mark.parametrize("include", [False, True])
@pytest.mark.parametrize("general", [False, True])
async def test_attachment_only_search_respects_all_source_ceilings(
    monkeypatch, enabled, include, general
):
    client = _Client()
    adapter, authority = _adapter(
        client,
        monkeypatch,
        selected_document_uids=[],
        include_corpus_scope=False,
        search_rag_scope="general_only" if general else "hybrid",
        attachments=[
            dict(
                content_id="00000000-0000-0000-0000-000000000901",
                document_id=str(UUID(int=401)),
                name="file.pdf",
                mime="application/pdf",
            )
        ],
    )
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        authority.select_attachments([str(UUID(int=401))])
        authority.bind_documents(
            adapter._binding.runtime_context,
            DocumentScope(),
            attachments_enabled=enabled,
        )
        await adapter.search("q", include_attachments=include)
    if enabled and include and not general:
        sent = client.calls[0]["document_context"]
        assert sent.document_scope.is_empty
        assert sent.attachment_ids == (UUID(int=401),)
    else:
        assert client.calls == []


@pytest.mark.asyncio
async def test_calls_and_retries_keep_admitted_corpus_until_a_new_turn(monkeypatch):
    client = _Client()
    adapter, authority = _adapter(client, monkeypatch)
    admitted = authority.binding.authorized_space_ids
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        authority.bind_documents(
            adapter._binding.runtime_context, DocumentScope(), attachments_enabled=False
        )
        await adapter.search("first")
        # Neither later resolver data nor model selections replace this turn's binding.
        later = authority.binding.model_copy(update={"authorized_space_ids": ()})
        await adapter.search("second", document_uids=[str(UUID(int=900))])
        assert [
            call["document_context"].authorized_space_ids for call in client.calls
        ] == [admitted, admitted]
        authority.close()
        with pytest.raises(AuthorityLostError):
            await adapter.search("closed")
    next_turn = TurnAuthority(later, None)
    with RunScope.open() as scope:
        scope.turn_authority = next_turn
        next_turn.start(scope)
        await adapter.search("next admission")
        assert client.calls[-1]["document_context"].authorized_space_ids == ()


@pytest.mark.asyncio
@pytest.mark.parametrize("rerank", [True, False])
async def test_reranking_choice_keeps_the_admitted_document_scope(monkeypatch, rerank):
    client = _Client()
    adapter, authority = _adapter(client, monkeypatch)
    with RunScope.open() as scope:
        scope.turn_authority = authority
        authority.start(scope)
        await adapter.search("q", include_attachments=False, rerank=rerank)
    call = client.calls[0]
    assert call["rerank"] is rerank
    assert call["document_context"].space_id == authority.binding.space.id
    assert call["document_context"].attachment_ids == ()


@pytest.mark.parametrize("owner", [None, UUID(int=2)])
def test_agent_folder_selection_exempts_other_admitted_spaces(monkeypatch, owner):
    from types import SimpleNamespace

    from fred_runtime.app import agent_app

    organization, team, project = UUID(int=1), UUID(int=2), UUID(int=3)
    binding = SimpleNamespace(
        space=SimpleNamespace(id=project),
        agent_space_id=owner,
        authorized_space_ids=(organization, team, project),
    )
    monkeypatch.setattr(
        agent_app, "current_turn", lambda: SimpleNamespace(binding=binding)
    )
    selected_folder, outside_folder, document = UUID(int=4), UUID(int=5), UUID(int=6)
    scope = DocumentScope.from_ids([str(selected_folder)]).exempting(
        agent_app._running_space()
    )
    assert scope.covers(document, selected_folder, owner or project)
    assert not scope.covers(document, outside_folder, owner or project)
    assert scope.covers(document, outside_folder, organization)
    assert scope.covers(document, outside_folder, project if owner else team)
    # Explicit user restrictions still intersect the whole corpus.
    explicit = scope.intersect(DocumentScope.from_ids([], [str(UUID(int=7))]))
    assert not explicit.covers(document, outside_folder, organization)
