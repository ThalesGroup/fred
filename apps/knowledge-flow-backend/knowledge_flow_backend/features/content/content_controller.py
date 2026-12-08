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

import logging
import re
from datetime import timedelta
from pathlib import PurePath
from typing import Any, Dict, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import Response, StreamingResponse
from fred_core import KeycloakUser, get_current_user
from fred_core.store.vector_search import (
    IMAGE_PREVIEW_ARTIFACT,
    MAX_IMAGE_PREVIEW_BYTES,
    RENDERED_IMAGE_EXTENSIONS,
    RENDERED_IMAGE_MIME_TYPES,
)
from pydantic import BaseModel
from starlette.background import BackgroundTask

from knowledge_flow_backend.features.content.content_service import PdfRenderFailedError, PdfRenderUnsupportedError
from knowledge_flow_backend.features.tabular.service import TabularDatasetAccessUnsupportedError

logger = logging.getLogger(__name__)


# --- Response Models ---
class DocumentContent(BaseModel):
    """
    Model representing a document's content and metadata.
    """

    uid: str
    file_name: str
    title: str = ""
    content: Any = None
    has_binary_content: bool = False
    content_type: str = "application/octet-stream"
    file_url: str = ""
    modified: str = ""
    metadata: Dict[str, Any] = {}


class MarkdownContentResponse(BaseModel):
    content: str


# The raw stream serves uploads inline with their stored MIME type, so an active
# type (SVG, HTML) must never run if a browser opens it as a document.
INLINE_STREAM_SAFETY_HEADERS = {
    "Content-Security-Policy": "sandbox",
    "X-Content-Type-Options": "nosniff",
}


def parse_range_header(range_str: Optional[str]) -> Optional[tuple[int | None, int | None]]:
    """
    Parse 'Range: bytes=START-END' (inclusive). Returns (start, end) where either can be None.

    Supported:
      - bytes=0-499      -> (0, 499)
      - bytes=500-       -> (500, None)
      - bytes=-500       -> (None, -500)  # suffix: last 500 bytes
    Multiple ranges are NOT supported (we’ll 416 on those for simplicity).
    """
    if not range_str or not range_str.startswith("bytes="):
        return None

    m = re.match(r"bytes=(\d*)-(\d*)$", range_str.strip())
    if not m:
        return None
    start_s, end_s = m.groups()
    start = int(start_s) if start_s else None
    end = int(end_s) if end_s else None
    return start, end


def resolve_range_window(range_str: Optional[str], total_size: int) -> Optional[tuple[int, int]]:
    """
    Resolve a Range header into the inclusive (start, end) byte window to serve.

    Returns None when the client asked for the whole body (no or unparseable Range).
    Raises a 416 carrying the `Content-Range: bytes */<size>` the RFC requires, so
    a client can learn the real size from a rejected range.
    """
    rng = parse_range_header(range_str)
    if rng is None:
        return None

    unsatisfiable = HTTPException(
        status_code=416,
        detail="Range Not Satisfiable",
        headers={"Content-Range": f"bytes */{total_size}"},
    )
    start, end = rng

    if start is None and end is not None:
        # Suffix form: bytes=-N. N may exceed total_size → serve the whole file.
        if end <= 0:
            raise unsatisfiable
        return max(total_size - end, 0), total_size - 1

    # Normal form: bytes=START-END or bytes=START-
    if start is None or start < 0 or start >= total_size:
        raise unsatisfiable
    end = total_size - 1 if end is None else min(end, total_size - 1)
    if end < start:
        raise unsatisfiable
    return start, end


def build_content_disposition_header(disposition_type: str, file_name: str) -> str:
    """
    Build an ASCII-safe Content-Disposition header for downloads and inline previews.

    Why this exists:
    Starlette encodes response headers as latin-1. User-provided file names can
    include typographic punctuation or other Unicode characters that would crash
    response creation when inserted directly into `filename="..."`.

    How to use it:
    Pass the desired disposition (`"inline"` or `"attachment"`) and the original
    file name. The helper returns a header value with:
    - an ASCII fallback in `filename=...`
    - the original UTF-8 name in RFC 5987 `filename*=...`

    Example:
    `build_content_disposition_header("inline", "l’avis.pdf")`
    returns a safe header such as
    `inline; filename="l'avis.pdf"; filename*=UTF-8''l%E2%80%99avis.pdf`
    """
    fallback_name = file_name.encode("latin-1", errors="replace").decode("latin-1")
    fallback_name = fallback_name.replace("\\", "_").replace('"', "'")
    encoded_name = quote(file_name, safe="")
    return f"{disposition_type}; filename=\"{fallback_name}\"; filename*=UTF-8''{encoded_name}"


_MEDIA_RE = re.compile(r"knowledge-flow/v1/markdown/([^/]+)/media/([^/?#\s\"']+)")


def _replace_with_presigned(content: str, content_store) -> str:
    """Replace /knowledge-flow/v1/markdown/{uid}/media/{file} URLs with 1-minute MinIO presigned URLs.
    Falls back to the original URL if generation fails or the store is not MinIO.
    """
    from knowledge_flow_backend.core.stores.content.minio_content_store import MinioStorageBackend

    logger.info("[PRESIGNED] content_store type: %s", type(content_store).__name__)
    if not isinstance(content_store, MinioStorageBackend):
        logger.info("[PRESIGNED] not MinIO → skipping presigned URL generation")
        return content

    matches = _MEDIA_RE.findall(content)
    logger.info("[PRESIGNED] found %d media reference(s) to replace: %s", len(matches), matches)

    def make_presigned(m: re.Match) -> str:
        uid = m.group(1)
        filename = m.group(2)
        object_key = f"{uid}/output/media/{filename}"
        try:
            url = content_store.get_presigned_url(object_key, expires=timedelta(minutes=1))
            logger.info("[PRESIGNED] generated URL for %s: %s", object_key, url)
            return url
        except Exception as e:
            logger.warning("---------------------------------------[CONTENT] presigned URL failed for %s: %s", object_key, e)
            return m.group(0)

    return _MEDIA_RE.sub(make_presigned, content)


class ContentController:
    """
    Controller responsible for serving document content and previews.

    Current Responsibilities:
    --------------------------
    This controller exposes read-only endpoints to access document content:
    - Serve raw binary files uploaded during ingestion
    - Serve full Markdown previews rendered from extracted/processed content

    It bridges the backend storage layer with frontend-facing APIs that:
    - Render documents in the UI (markdown preview)
    - Allow download of original files (raw content)

    Design Note:
    ------------
    In the current implementation, this controller operates in a **passive role**:
    it only retrieves content, with no ingestion or transformation logic.

    In future iterations, the platform may introduce:
    - A separate **Content Upload API** (to decouple ingestion and upload)
    - Access control or document-level authorization
    - Support for streaming large files or paginated markdown rendering

    Developers should treat this controller as **stable**, with low coupling to
    the processing pipeline. It is safe to extend for new access-related use cases.

    Endpoints:
    ----------
    - `GET /markdown/{document_uid}`: returns the full markdown preview of a document
    - `GET /raw_content/{document_uid}`: streams the original uploaded file for download
    - `GET /raw_content/pdf/{document_uid}`: streams the document rendered as PDF (Word/PowerPoint preview)

    Dependencies:
    -------------
    - `ContentService`: abstracts retrieval from storage backend (e.g., filesystem, MinIO)
    """

    def __init__(self, router: APIRouter):
        """
        Initialize the controller with a FastAPI router and content service.
        """
        from knowledge_flow_backend.features.content.content_service import ContentService

        self.service = ContentService()
        self._register_routes(router)

    def _register_routes(self, router: APIRouter):
        """
        Register all content-related routes with the provided router.
        """

        @router.get(
            "/markdown/{document_uid}",
            tags=["Content"],
            summary="Get markdown preview of a processed document",
            description="""
        Returns the full Markdown preview of a document that has been successfully ingested and processed (either via push or pull mode).

        This preview is only available if the document passed through the chunking or parsing pipeline that generated Markdown content.

        ### When this works:
        - The document was uploaded (push) or discovered and processed (pull)
        - A Markdown preview was created during ingestion

        ### When this fails:
        - The document has not been processed yet
        - The ingestion failed before preview generation

        """,
            response_model=MarkdownContentResponse,
        )
        async def get_markdown_preview(document_uid: str, user: KeycloakUser = Depends(get_current_user)):
            """
            Endpoint to retrieve a complete document including its content.
            """
            try:
                logger.info(f"Retrieving full document: {document_uid}")
                content = await self.service.get_markdown_preview(user, document_uid)
                content = _replace_with_presigned(content, self.service.content_store)
                logger.info("-----------------------------------------------------------------------------Markdown with presigned URLs:\n%s", content[:30])
                return {"content": content}
            except ValueError as e:
                raise HTTPException(status_code=400, detail=str(e))
            except FileNotFoundError as e:
                raise HTTPException(status_code=404, detail=str(e))
            except TabularDatasetAccessUnsupportedError as e:
                raise HTTPException(status_code=501, detail=str(e))

        @router.get(
            "/markdown/{document_uid}/media/{media_id}",
            tags=["Content"],
            summary="Download an embedded media asset from a processed document",
            description="""
        Fetches an embedded media resource (e.g., image or attachment) that was extracted during the ingestion of a processed document.

        This is only available for documents that had media assets linked or embedded (e.g., PDFs with images).

        ### Usage:
        Used by the frontend when rendering previews that link to original embedded media.
        """,
        )
        async def download_document_media(document_uid: str, media_id: str, user: KeycloakUser = Depends(get_current_user)):
            try:
                stream, file_name, content_type = await self.service.get_document_media(user, document_uid, media_id)

                return StreamingResponse(
                    content=stream,
                    media_type=content_type,
                    headers={"Content-Disposition": build_content_disposition_header("attachment", file_name)},
                    # Release the store stream (MinIO connection) after sending.
                    background=BackgroundTask(getattr(stream, "close", lambda: None)),
                )
            except FileNotFoundError as e:
                raise HTTPException(status_code=404, detail=str(e))

        @router.get(
            "/raw_content/{document_uid}",
            tags=["Content"],
            summary="Download the original raw document content",
            response_class=StreamingResponse,  # <-- prevent default JSONResponse in OpenAPI
            responses={
                200: {
                    "description": "Binary file stream",
                    "content": {
                        # list the types you might emit; react-pdf likes application/pdf
                        "application/pdf": {"schema": {"type": "string", "format": "binary"}},
                        "application/octet-stream": {"schema": {"type": "string", "format": "binary"}},
                    },
                }
            },
        )
        async def download_document(document_uid: str, user: KeycloakUser = Depends(get_current_user)):
            stream, file_name, content_type = await self.service.get_original_content(user, document_uid)
            # Safety net: if your storage didn’t give a concrete type, fall back to octet-stream
            media_type = content_type or "application/octet-stream"

            # The original implementation for this endpoint likely already returns an iterable
            # or a synchronous file-like object that StreamingResponse can handle for simple downloads.
            # We assume it works as-is for the direct download use case.
            return StreamingResponse(
                content=stream,
                media_type=media_type,
                headers={"Content-Disposition": build_content_disposition_header("attachment", file_name)},
                # Close the store stream after sending: for MinIO it releases the
                # urllib3 connection back to the pool (get_content wraps it in
                # _ResponseRaw). Without this every download leaks a connection and
                # the pool is exhausted — concurrent downloads then fail.
                background=BackgroundTask(getattr(stream, "close", lambda: None)),
            )

        @router.get(
            "/markdown/{document_uid}/artifact/{artifact_path:path}",
            tags=["Content"],
            summary="Download a generated preview artifact for a processed document",
        )
        async def download_preview_artifact(
            document_uid: str,
            artifact_path: str,
            user: KeycloakUser = Depends(get_current_user),
        ):
            try:
                stream, file_name, content_type = await self.service.get_preview_artifact(
                    user,
                    document_uid,
                    artifact_path,
                )
                return StreamingResponse(
                    content=stream,
                    media_type=content_type,
                    headers={"Content-Disposition": f'attachment; filename="{file_name}"'},
                    # Release the store stream (MinIO connection) after sending.
                    background=BackgroundTask(getattr(stream, "close", lambda: None)),
                )
            except FileNotFoundError as e:
                raise HTTPException(status_code=404, detail=str(e))

        @router.get(
            "/raw_content/pdf/{document_uid}",
            tags=["Content"],
            summary="Stream the document rendered as PDF (Word/PowerPoint native preview)",
            description="""
        Serves the document as a PDF so the UI can show the file itself, not only its
        markdown extraction. A Word (`.docx`, `.doc`, `.odt`) or PowerPoint (`.pptx`,
        `.ppt`) document is rendered once by headless LibreOffice and cached, so only the
        first viewer pays the conversion. A `.pdf` is not handled here: it streams
        untouched from `/raw_content/stream/{document_uid}`.

        Range requests are supported, which is what lets the PDF viewer fetch the
        document by byte range instead of buffering it whole.
        """,
            response_class=StreamingResponse,
            responses={
                200: {"description": "Full PDF body (no Range header)"},
                206: {"description": "Partial PDF body (Range Request)"},
                415: {"description": "The document's format has no PDF rendering path"},
                416: {"description": "Range Not Satisfiable"},
                503: {"description": "PDF rendering is unavailable (LibreOffice missing, failed or timed out)"},
            },
        )
        async def stream_document_as_pdf(
            document_uid: str,
            user: KeycloakUser = Depends(get_current_user),
            range_header: Optional[str] = Header(None, alias="Range"),
        ):
            try:
                render = await self.service.get_pdf_render(user, document_uid)
            except PdfRenderUnsupportedError as e:
                raise HTTPException(status_code=415, detail=str(e))
            except PdfRenderFailedError as e:
                raise HTTPException(status_code=503, detail=str(e))
            except FileNotFoundError as e:
                raise HTTPException(status_code=404, detail=str(e))

            total_size = len(render.content)
            headers = {
                "Accept-Ranges": "bytes",
                "Content-Disposition": build_content_disposition_header("inline", render.file_name),
            }

            # The render is already resident in memory (just converted, or read back
            # from the cache), so ranges are served by slicing rather than by the
            # store-backed streaming the raw endpoint needs.
            #
            # A 206 is only ever cut from bytes the cache holds. When caching failed,
            # every follow-up request would re-run LibreOffice and get a DIFFERENT
            # file (/CreationDate and /ID are stamped per render), so the client would
            # stitch windows from several documents into one corrupt PDF. Serving the
            # whole body instead is always self-consistent — pdf.js falls back to
            # buffering it, exactly as it does behind a proxy that strips ranges.
            window = resolve_range_window(range_header, total_size) if render.cached else None
            if window is None:
                return Response(content=render.content, media_type="application/pdf", headers=headers, status_code=200)

            start, end = window
            headers["Content-Range"] = f"bytes {start}-{end}/{total_size}"
            return Response(
                content=render.content[start : end + 1],
                media_type="application/pdf",
                headers=headers,
                status_code=206,
            )

        @router.get(
            "/raw_content/stream/{document_uid}",
            tags=["Content"],
            summary="Stream original document content (optimized for PDF Viewer and Range Requests)",
            response_class=StreamingResponse,
            responses={
                200: {"description": "Full binary file stream (no Range header)"},
                206: {"description": "Partial binary file stream (Range Request)"},
                416: {"description": "Range Not Satisfiable"},
            },
        )
        async def stream_document(
            document_uid: str,
            user: KeycloakUser = Depends(get_current_user),
            range_header: Optional[str] = Header(None, alias="Range"),
            image_preview: bool = Query(default=False, description="Use a prepared PNG for standalone formats that need conversion."),
        ):
            try:
                file_meta = await self.service.get_file_metadata(user, document_uid)
                total_size = file_meta.size
                file_name = file_meta.file_name
                content_type = file_meta.content_type or "application/octet-stream"
                chunk_size = 8192  # Define a standard chunk size for streaming

                headers = {
                    "Accept-Ranges": "bytes",
                    "Content-Disposition": build_content_disposition_header("inline", file_name),
                    **INLINE_STREAM_SAFETY_HEADERS,
                }

                if image_preview and (content_type in RENDERED_IMAGE_MIME_TYPES or PurePath(file_name).suffix.lower() in RENDERED_IMAGE_EXTENSIONS):
                    stream, _, _ = await self.service.get_preview_artifact(user, document_uid, IMAGE_PREVIEW_ARTIFACT)
                    with stream:
                        png = stream.read(MAX_IMAGE_PREVIEW_BYTES + 1)
                    if not png or len(png) > MAX_IMAGE_PREVIEW_BYTES:
                        raise FileNotFoundError("No bounded image preview available")
                    window = resolve_range_window(range_header, len(png))
                    if window is None:
                        return Response(content=png, media_type="image/png", headers=headers)
                    start, end = window
                    headers["Content-Range"] = f"bytes {start}-{end}/{len(png)}"
                    return Response(content=png[start : end + 1], media_type="image/png", headers=headers, status_code=206)

                window = resolve_range_window(range_header, total_size)

                # No Range → full file with Content-Length
                if window is None:
                    raw_stream = await self.service.get_full_stream(user, document_uid)

                    # FIX: Wrap the non-iterable raw_stream object in an iterable generator
                    def stream_generator_200():
                        # Read chunks until the stream is exhausted
                        while chunk := raw_stream.read(chunk_size):
                            yield chunk

                    headers["Content-Length"] = str(total_size)
                    return StreamingResponse(
                        content=stream_generator_200(),  # Pass the generator
                        media_type=content_type,
                        headers=headers,
                        status_code=200,
                        background=BackgroundTask(getattr(raw_stream, "close", lambda: None)),
                    )

                start, end = window
                length = end - start + 1

                # Ask store for a stream that *clamps* to exactly `length` bytes
                raw_stream = await self.service.get_range_stream(user, document_uid, start=start, length=length)

                # FIX: Wrap the non-iterable raw_stream object in an iterable generator
                def stream_generator_206():
                    # Read chunks until the stream is exhausted
                    while chunk := raw_stream.read(chunk_size):
                        yield chunk

                headers["Content-Range"] = f"bytes {start}-{end}/{total_size}"
                # IMPORTANT: do NOT set Content-Length for 206 → avoids server crash on early client aborts
                return StreamingResponse(
                    content=stream_generator_206(),  # Pass the generator
                    media_type=content_type,
                    headers=headers,
                    status_code=206,
                    background=BackgroundTask(getattr(raw_stream, "close", lambda: None)),
                )

            except FileNotFoundError as e:
                raise HTTPException(status_code=404, detail=str(e))
