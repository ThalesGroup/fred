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

"""Bounded ordered reads retain SQL visibility and propagate projection failures."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fred_core import KeycloakUser
from fred_core.documents.selection import DocumentScope
from fred_core.documents.transport import DocumentAccessContext

from knowledge_flow_backend.features.vector_search import vector_search_service as module
from knowledge_flow_backend.features.vector_search.vector_search_service import VectorSearchService


class _FailingChunkStore:
    def get_chunks_for_document(self, document_uid: str, **kwargs):
        raise RuntimeError("simulated backend outage")


def _user() -> KeycloakUser:
    return KeycloakUser(uid="alice", username="alice", roles=[], email=None)


@pytest.mark.asyncio
async def test_get_document_chunks_ordered_propagates_a_lookup_failure(monkeypatch) -> None:
    prepare_scope(monkeypatch, ["chunk"])
    service = VectorSearchService.__new__(VectorSearchService)
    service._corpus = AsyncMock(return_value=_FailingChunkStore())

    space = uuid4()
    with pytest.raises(RuntimeError, match="simulated backend outage"):
        await service.get_document_chunks_ordered(
            user=_user(), document_uid=str(uuid4()), context=DocumentAccessContext(space_id=space, authorized_space_ids=(space,), document_scope=DocumentScope()), limit=200
        )


def prepare_scope(monkeypatch, ids):
    engine = MagicMock()
    engine.connect.return_value.__aenter__ = AsyncMock()
    engine.connect.return_value.__aexit__ = AsyncMock()
    monkeypatch.setattr(module.ApplicationContext, "get_instance", lambda: SimpleNamespace(get_pg_async_engine=lambda: engine))
    scope = object()
    monkeypatch.setattr(module, "resolve_scope", AsyncMock(return_value=scope))
    monkeypatch.setattr(module, "published_chunk_ids", AsyncMock(return_value=iter(ids)))
    return scope


@pytest.mark.asyncio
async def test_ordered_chunks_filter_publication_before_limit_across_batches(monkeypatch):
    uid = str(uuid4())
    ids = [f"current-{i:04}" for i in range(1001)]
    scope = prepare_scope(monkeypatch, ids)
    # Stale generations would fill the old first page; later current ordinals
    # can sort before initial ordinals after an adaptive split.
    entries = [{"chunk_uid": f"stale-{i}", "text": "stale", "metadata": {"document_uid": uid, "chunk_index": -1}} for i in range(2000)] + [
        {"chunk_uid": identifier, "text": str(i), "metadata": {"document_uid": uid, "chunk_uid": identifier, "chunk_index": 1000 - i}} for i, identifier in enumerate(ids)
    ]
    calls = []

    def read(document_uid, *, chunk_ids, limit):
        assert document_uid == uid
        calls.append((len(chunk_ids), limit))
        wanted = set(chunk_ids)
        return sorted((entry for entry in entries if entry["chunk_uid"] in wanted), key=lambda entry: (entry["metadata"]["chunk_index"], entry["chunk_uid"]))[:limit]

    service = VectorSearchService.__new__(VectorSearchService)
    service._corpus = AsyncMock(return_value=SimpleNamespace(get_chunks_for_document=read))
    service._visible_hits = AsyncMock(side_effect=lambda scope, documents, user: [doc for doc, score in documents])
    space = uuid4()
    hits = await service.get_document_chunks_ordered(
        user=_user(), document_uid=uid, context=DocumentAccessContext(space_id=space, authorized_space_ids=(space,), document_scope=DocumentScope()), limit=40
    )
    assert calls == [(500, 40), (500, 40), (1, 40)]
    assert [doc.metadata["chunk_index"] for doc in hits] == list(range(40))
    assert service._visible_hits.await_args.args[0] is scope
    assert len(service._visible_hits.await_args.args[1]) == 40


@pytest.mark.asyncio
async def test_invisible_document_does_not_read_projection(monkeypatch):
    prepare_scope(monkeypatch, [])
    read = MagicMock(side_effect=AssertionError("projection must not be queried"))
    service = VectorSearchService.__new__(VectorSearchService)
    service._corpus = AsyncMock(return_value=SimpleNamespace(get_chunks_for_document=read))
    service._visible_hits = AsyncMock(return_value=[])
    space = uuid4()
    assert (
        await service.get_document_chunks_ordered(
            user=_user(), document_uid=str(uuid4()), context=DocumentAccessContext(space_id=space, authorized_space_ids=(space,), document_scope=DocumentScope()), limit=40
        )
        == []
    )
    read.assert_not_called()
