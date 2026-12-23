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

"""Knowledge Flow document client for the v2 runtime.

Covers the document surface beyond vector search:

- raw-content fetch (#1903): a document's ORIGINAL uploaded bytes by uid — the
  PPT-filler image support embeds a picked image into the deck
- on-demand summarization and the recursive folder/document tree (#1906)

Search and rerank stay on their dedicated clients. The v2 adapters build the
admitted document context; this client owns only the HTTP wire format.
"""

from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from typing import Any, Dict, Optional

from fred_core.documents.image_preview import (
    IMAGE_PREVIEW_MAX_BYTES,
    IMAGE_PREVIEW_TYPES,
)
from fred_core.documents.transport import DOCUMENT_CONTEXT_HEADER, DocumentAccessContext
from fred_core.documents.tree import DocumentTreeResult
from pydantic import BaseModel

from fred_runtime.common.kf_base_client import (
    KfBaseClient,
    KnowledgeFlowAgentContext,
    TokenRefreshCallback,
)
from fred_runtime.common.kf_vectorsearch_client import _with_transient_retry
from fred_runtime.runtime_context import get_runtime_context

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class RawContentBlob:
    bytes: bytes
    content_type: str
    filename: str
    size: int


def _filename_from_content_disposition(header: Optional[str], fallback: str) -> str:
    """Extract a filename from a Content-Disposition header, else the fallback.

    Knowledge Flow's raw-content endpoint sends
    `attachment; filename="name.ext"` (with an optional RFC 5987 `filename*=`).
    We only need the simple `filename="..."` value; prefer it when present and
    non-empty, otherwise fall back to the caller-provided name (the document uid).
    """
    if not header:
        return fallback
    match = re.search(r'filename="([^"]+)"', header)
    if match and match.group(1).strip():
        return match.group(1)
    return fallback


class MarkdownDocumentResult(BaseModel):
    content: str
    file_name: str | None = None


class SummarizeDocumentResult(BaseModel):
    document_uid: str
    summary: str
    shrunk_for_budget: bool
    keywords: list[str] = []


class ExtractDocumentResult(BaseModel):
    document_uid: str
    extraction: str = ""
    item_count: int = 0
    chunks_processed: int = 0
    truncated: bool = False


class KfDocumentClient(KfBaseClient):
    """
    Authenticated client for Knowledge Flow's document surface: raw-content
    fetch (#1903), on-demand summarization and the recursive folder/document
    tree (#1906).

    Propagates the end-user identity like the other KF clients; constructed
    from an agent context (`agent=...`) or a bare token (`access_token=...`).
    Inherits session and retry logic from KfBaseClient.
    """

    def __init__(
        self,
        *,
        agent: Optional[KnowledgeFlowAgentContext] = None,
        access_token: Optional[str] = None,
        refresh_user_access_token: Optional[TokenRefreshCallback] = None,
    ):
        super().__init__(
            allowed_methods=frozenset({"GET", "POST"}),
            agent=agent,
            access_token=access_token,
            refresh_user_access_token=refresh_user_access_token,
        )
        self._summarize_read_timeout = float(
            get_runtime_context().config.timeouts.summarize_read
        )

    async def fetch_image_preview(
        self,
        *,
        document_uid: str,
        document_context: DocumentAccessContext,
    ) -> RawContentBlob:
        """Stream the governed generated raster with bounded bytes and lifetime."""
        async with asyncio.timeout(30):
            response = await self._request_with_token_refresh(
                method="GET",
                path=f"/documents/{document_uid}/image",
                phase_name="kf_image_preview_fetch",
                headers={DOCUMENT_CONTEXT_HEADER: document_context.model_dump_json()},
                read_timeout=10,
                stream=True,
            )
            try:
                mime = response.headers.get("Content-Type", "").split(";", 1)[0].strip()
                filename = next(
                    (
                        name
                        for name, value in IMAGE_PREVIEW_TYPES.items()
                        if value == mime
                    ),
                    None,
                )
                if filename is None:
                    raise ValueError("Invalid image preview content type")
                declared = response.headers.get("Content-Length")
                size = int(declared) if declared is not None else None
                if size is not None and not 0 < size <= IMAGE_PREVIEW_MAX_BYTES:
                    raise ValueError("Invalid image preview size")
                content = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                    if len(content) + len(chunk) > IMAGE_PREVIEW_MAX_BYTES:
                        raise ValueError("Image preview exceeds size limit")
                    content.extend(chunk)
                signature = (
                    b"\x89PNG\r\n\x1a\n" if mime == "image/png" else b"\xff\xd8\xff"
                )
                if not content.startswith(signature) or (
                    size is not None and len(content) != size
                ):
                    raise ValueError("Invalid image preview content")
                return RawContentBlob(
                    bytes=bytes(content),
                    content_type=mime,
                    filename=filename,
                    size=len(content),
                )
            finally:
                await response.aclose()

    async def fetch_raw_content(
        self,
        *,
        document_uid: str,
    ) -> RawContentBlob:
        """Fetch a document's ORIGINAL uploaded bytes by uid.

        Wire format (matches controller):
          GET /raw_content/{document_uid}
          -> streaming file bytes with Content-Type and
             Content-Disposition: attachment; filename="..."
        """
        r = await self._request_with_token_refresh(
            method="GET",
            path=f"/raw_content/{document_uid}",
            phase_name="kf_raw_content_fetch",
        )
        r.raise_for_status()

        content = r.content
        content_type = r.headers.get("Content-Type", "application/octet-stream")
        filename = _filename_from_content_disposition(
            r.headers.get("Content-Disposition"), fallback=document_uid
        )

        return RawContentBlob(
            bytes=content,
            content_type=content_type,
            filename=filename,
            size=len(content),
        )

    async def fetch_markdown(
        self,
        *,
        document_uid: str,
        document_context: DocumentAccessContext,
    ) -> MarkdownDocumentResult:
        """Fetch a document's FULL parsed markdown (``output.md``) by uid.

        Wire format (matches controller):
          GET /documents/{document_uid}/markdown
          -> {"content": "<full markdown text>", "file_name": "<document name>"}

        Returns the whole document verbatim; the adapter owns pagination (this
        client stays wire-format only). Knowledge Flow checks the space permission
        and published document visibility.
        """
        r = await self._request_with_token_refresh(
            method="GET",
            path=f"/documents/{document_uid}/markdown",
            phase_name="kf_document_markdown_fetch",
            headers={DOCUMENT_CONTEXT_HEADER: document_context.model_dump_json()},
        )
        r.raise_for_status()
        return MarkdownDocumentResult.model_validate(r.json())

    async def tree(
        self,
        *,
        folder_id: str | None = None,
        document_context: DocumentAccessContext,
        limit: int = 1000,
    ) -> DocumentTreeResult:
        """GET /documents/tree; authority travels only in the admitted context."""
        params: Dict[str, Any] = {"limit": limit}
        if folder_id is not None:
            params["folder_id"] = folder_id

        async def request():
            return await self._request_with_token_refresh(
                method="GET",
                path="/documents/tree",
                phase_name="kf_document_tree",
                headers={DOCUMENT_CONTEXT_HEADER: document_context.model_dump_json()},
                params=params,
                read_timeout=float(
                    get_runtime_context().config.timeouts.similarity_read
                ),
            )

        response = await _with_transient_retry(request)
        response.raise_for_status()
        return DocumentTreeResult.model_validate(response.json())

    async def summarize(
        self,
        *,
        document_uid: str,
        document_context: DocumentAccessContext,
        instruction: Optional[str] = None,
        max_chars: int = 2000,
    ) -> SummarizeDocumentResult:
        """
        Wire format (matches controller):
          POST /documents/{document_uid}/summarize
          {
            "instruction": str?,
            "max_chars": int
          }
        """
        payload: Dict[str, Any] = {
            "max_chars": max_chars,
        }
        if instruction:
            payload["instruction"] = instruction

        # Summarization runs map-reduce LLM passes over the whole document on the
        # Knowledge Flow side and routinely exceeds the default read timeout for
        # large PDFs. Override the read timeout for this request only.
        r = await self._request_with_token_refresh(
            method="POST",
            path=f"/documents/{document_uid}/summarize",
            phase_name="kf_document_summarize",
            headers={DOCUMENT_CONTEXT_HEADER: document_context.model_dump_json()},
            json=payload,
            read_timeout=self._summarize_read_timeout,
        )
        r.raise_for_status()
        return SummarizeDocumentResult.model_validate(r.json())

    async def extract(
        self,
        *,
        document_uid: str,
        document_context: DocumentAccessContext,
        instruction: str,
    ) -> ExtractDocumentResult:
        """
        Wire format (matches controller):
          POST /documents/{document_uid}/extract
          { "instruction": str }

        Exhaustive server-side map-reduce over the whole document — long-running,
        so it uses the same extended read timeout as summarize.
        """
        r = await self._request_with_token_refresh(
            method="POST",
            path=f"/documents/{document_uid}/extract",
            phase_name="kf_document_extract",
            headers={DOCUMENT_CONTEXT_HEADER: document_context.model_dump_json()},
            json={
                "instruction": instruction,
            },
            read_timeout=self._summarize_read_timeout,
        )
        r.raise_for_status()
        return ExtractDocumentResult.model_validate(r.json())
