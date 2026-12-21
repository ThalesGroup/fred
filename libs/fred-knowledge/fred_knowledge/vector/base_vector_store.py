# Copyright Thales 2025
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

from abc import ABC, abstractmethod
from contextvars import ContextVar
from typing import Any, Dict, List, Mapping, Optional, Protocol, Sequence, Union

from attr import dataclass
from langchain_core.documents import Document
from pydantic import BaseModel

CHUNK_ID_FIELD = "chunk_uid"  # your canonical per-chunk id in metadata


def is_own_session_chunk(chunk: Dict[str, Any], user_id: str) -> bool:
    """True if a vector chunk is a session-scoped attachment chunk owned by `user_id`.

    Session attachments (fast-ingest) carry no ReBAC tuple and no metadata-store
    record — this chunk-level marker (`scope`, `user_id`) is the only ownership
    signal that exists for them, so every authorization decision over that scope
    (read reconstruction, delete) must go through this same check rather than a
    document-level ReBAC lookup, which can never resolve for an untagged document.
    """
    metadata = chunk.get("metadata") or {}
    return metadata.get("scope") == "session" and metadata.get("user_id") == user_id


def is_session_chunk(chunk: Dict[str, Any]) -> bool:
    """True if a vector chunk is a session-scoped attachment chunk, regardless of owner.

    Same `scope` marker as `is_own_session_chunk`, without the `user_id` match —
    for a caller that must classify a document_uid as a genuine attachment
    without acting as any particular end user (a platform-admin/service
    principal, whose own uid never appears on an attachment chunk it didn't
    upload itself).
    """
    metadata = chunk.get("metadata") or {}
    return metadata.get("scope") == "session"


# Per-call persistence observer; an ingestion adapter can fence IDs before writes.
vector_write_observer: ContextVar[Any] = ContextVar("vector_write_observer", default=None)


@dataclass(frozen=True)
class SearchFilter:
    """
    Backend-agnostic filter.
    - document_ids: hard scope by doc_uid (library scoping resolved upstream)
    - metadata_terms: exact keyword filters on metadata fields
    """

    tag_ids: Optional[Sequence[str]] = None
    # Accept JSON-like scalar values for metadata filtering (str, int, float, bool)
    # Use Mapping for covariance to allow callers to pass dict[str, list[bool]] safely.
    metadata_terms: Optional[Mapping[str, Sequence[Union[str, int, float, bool]]]] = None

    # Each mapping is a union of exact terms; mappings intersect. Empty = deny.
    metadata_any: tuple[Mapping[str, Sequence[str]], ...] = ()

    def matches_selection(self, metadata: Mapping[str, Any]) -> bool:
        return all(any(metadata.get(key) in values for key, values in clause.items()) for clause in self.metadata_any)


class BaseVectorHit(BaseModel):
    document: Document
    score: float


class AnnHit(BaseVectorHit):
    pass


class HybridHit(BaseVectorHit):
    pass


class FullTextHit(BaseVectorHit):
    pass


class BaseVectorStore(ABC):
    """
    Minimal, backend-agnostic interface every store implements.
    - Ingestion (idempotent via stable ids)
    - ANN search (semantic)
    """

    strict_operations: bool = False

    def drop_corpus(self) -> bool:
        """Remove a bounded batch from a retired store; True when it is absent."""
        raise NotImplementedError

    def index_exists(self) -> bool:
        """Whether this corpus holds an index yet; a store creating it implicitly always does."""
        return True

    @abstractmethod
    def add_documents(self, documents: List[Document], *, ids: Optional[List[str]] = None, overwrite: bool = True) -> List[str]:
        """Return every assigned ID, including existing chunks.

        Default writes upsert. For immutable generation IDs, overwrite=False only
        inserts missing chunks; existing content and metadata are retained.
        """
        raise NotImplementedError

    @abstractmethod
    def delete_vectors_for_document(self, *, document_uid: str) -> None:
        """Delete all chunks for a logical document."""
        raise NotImplementedError

    def verify_chunk_facts(self, *, document_uid: str, chunk_ids: List[str], facts: Mapping[str, Any]) -> None:
        """Verify that exact published IDs carry `facts`, without loading text; unsupported stores reject it."""
        raise NotImplementedError("This vector store does not support published chunk verification.")

    def set_chunk_facts(self, *, document_uid: str, chunk_ids: List[str], facts: Mapping[str, Any]) -> None:
        """Write search facts atomically only over older/equal `retrieval_revision`; unsupported stores reject it."""
        raise NotImplementedError("This vector store does not support published chunk inclusion.")

    def set_document_retrievable(self, *, document_uid: str, value: bool) -> None:  # pragma: no cover - optional capability
        """
        Optional capability: update the 'retrievable' flag for all chunks of a document
        without deleting vectors. Concrete stores that support this should override.
        """
        raise NotImplementedError("This vector store does not support retrievable toggling.")

    def set_document_name(self, *, document_uid: str, document_name: str) -> None:  # pragma: no cover - optional capability
        """
        Optional capability: update the 'document_name' metadata field for all chunks
        of a document without deleting vectors or re-embedding. Concrete stores that
        support this should override. Called (best-effort) after a document rename.
        """
        raise NotImplementedError("This vector store does not support renaming.")

    @abstractmethod
    def set_document_tag_ids(self, *, document_uid: str, tag_ids: Sequence[str]) -> None:
        """Replace the folder ids copied onto every chunk of a document.

        Search pre-filters chunks on these copies, so a failure must raise.
        """
        raise NotImplementedError

    def get_vectors_for_document(self, document_uid: str, with_document: bool = True) -> List[Dict[str, Any]]:
        """Optional capability: fetch raw vector data for all chunks of a document."""
        raise NotImplementedError("This vector store does not support fetching raw vectors.")

    def get_chunks_for_document(self, document_uid: str, *, chunk_ids: Optional[Sequence[str]] = None, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        """Fetch chunks, optionally restricting exact IDs before ordering/limiting.

        With a limit, order by chunk_index (missing last), then chunk_uid.
        Without a limit, an ID batch must include freshly written chunks.
        """
        raise NotImplementedError("This vector store does not support fetching raw chunks.")

    def may_delete_session_document(self, document_uid: str, user_id: str) -> bool:
        """True if `user_id` may delete `document_uid` as a session-scoped attachment.

        True when the user owns at least one chunk of the document, OR the
        document has no chunks at all. The empty case matters for retry
        safety: deleting a session document's vectors is itself idempotent
        (deleting nothing is a no-op), so if an earlier delete attempt already
        removed every chunk before failing on a later cleanup step, a retry
        must still be allowed to reach that step rather than being denied
        forever because there is nothing left to prove ownership over.

        Fails closed (returns False) when chunks exist but none belong to
        `user_id`, or when the backend doesn't support this capability at all
        (`NotImplementedError` — it can't distinguish "nothing to delete"
        from "someone else's document"). A genuine lookup failure is NOT the
        same thing and is not swallowed into False: every real store now
        raises on a real fetch failure, and that exception propagates here
        rather than reading as an empty, safe-to-delete result.
        """
        try:
            chunks = self.get_chunks_for_document(document_uid)
        except NotImplementedError:
            return False
        if not chunks:
            return True
        return any(is_own_session_chunk(c, user_id) for c in chunks)

    def is_session_scoped_document(self, document_uid: str) -> bool:
        """True if `document_uid` is a genuine session-scoped attachment, for a
        caller with no end-user identity of its own to match (the platform-admin
        bypass — a service principal deleting on someone else's behalf).

        Unlike `may_delete_session_document`, this does not check a `user_id`:
        it is the classification primitive that authority uses to confirm a
        document_uid is genuinely an attachment before it may delete it, never a
        substitute for the per-user ownership check on the normal, non-bypass
        path. True when the document has no chunks at all (same retry-safety
        reasoning as `may_delete_session_document`) or every chunk it does have
        carries the session-scope marker.

        Fails closed (returns False) when a chunk exists without that marker
        — i.e. this document_uid is a corpus document, not an attachment —
        or when the backend doesn't support this capability at all
        (`NotImplementedError`). A genuine lookup failure is NOT the same
        thing: it must not read as "no chunks, therefore session-scoped" and
        grant the platform-admin bypass on ambiguous data, so it propagates
        instead of being swallowed here.
        """
        try:
            chunks = self.get_chunks_for_document(document_uid)
        except NotImplementedError:
            return False
        if not chunks:
            return True
        return all(is_session_chunk(c) for c in chunks)

    def get_own_session_document_text(self, document_uid: str, user_id: str) -> str:
        """Rebuild a session attachment's text from the chunks `user_id` owns.

        A session attachment has no metadata record and no ReBAC tuple, so its
        vectors are the only text there is and `is_own_session_chunk` is the
        only access gate. Returns "" when nothing is readable (unknown uid,
        someone else's attachment, corpus chunks, unsupported backend) so the
        caller surfaces its own denial rather than an empty document; a
        genuine lookup failure propagates instead, same as
        `may_delete_session_document`. Chunks are ordered by page: fast
        ingest stores one per page.

        The leading notice matters for readers that need completeness
        (`read_document`, `extract_from_document`): fast ingest DROPS whole
        pages past its character cap, so without it a clipped attachment is
        indistinguishable from a whole one. Attachments ingested before the
        flag was stamped carry no marker and stay silent, as they were.
        """
        try:
            chunks = self.get_chunks_for_document(document_uid)
        except NotImplementedError:
            return ""

        owned = [c for c in chunks if is_own_session_chunk(c, user_id)]
        if not owned:
            return ""

        def _page(chunk: Dict[str, Any]) -> int:
            page = (chunk.get("metadata") or {}).get("page")
            return page if isinstance(page, int) else 0

        owned.sort(key=_page)
        text = "\n\n".join((c.get("text") or "") for c in owned).strip()
        if any((c.get("metadata") or {}).get("truncated") for c in owned):
            text = "[This file was truncated when it was attached: text beyond the ingestion limit was never stored, so this is NOT the complete document.]\n\n" + text
        return text

    def get_chunk(self, document_uid: str, chunk_uid: str) -> Dict[str, Any]:
        """Optional capability: fetch raw chunk data for all chunks of a document."""
        raise NotImplementedError("This vector store does not support fetching raw chunks.")

    def delete_chunk(self, document_uid: str, chunk_uid: str) -> None:
        """Optional capability: delete chunks for a logical document."""
        raise NotImplementedError("This vector store does not support deleting raw chunks.")

    @abstractmethod
    def ann_search(self, query: str, *, k: int, search_filter: Optional[SearchFilter] = None) -> List[AnnHit]:
        """Semantic (ANN) search; should honor SearchFilter where supported."""
        raise NotImplementedError

    def list_document_uids(self) -> list[str]:  # pragma: no cover - optional capability
        """
        Optional helper: return distinct document_uids tracked by the vector store.
        """
        return []


class FetchById(Protocol):
    """
    Capability: hydrate Documents from chunk ids.
    Useful if your lexical returns only ids.
    """

    def fetch_documents(self, chunk_ids: Sequence[str]) -> List[Document]: ...
