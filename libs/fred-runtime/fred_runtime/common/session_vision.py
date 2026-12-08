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

"""Request-local image previews shared by the three agent runtimes."""

from __future__ import annotations

import asyncio
import base64
import logging
import math
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeVar, runtime_checkable

from fred_sdk.contracts.builtin_tool_refs import (
    TOOL_REF_KNOWLEDGE_SEARCH,
    TOOL_REF_READ_IMAGE,
    canonical_builtin_tool_ref,
)
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    ToolContentBlock,
    ToolContentKind,
    ToolInvocationResult,
)
from fred_sdk.support.builtins import BuiltinToolSpec
from langchain_core.messages import (
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)

from fred_runtime.common.session_image_previews import (
    MAX_IMAGE_PREVIEW_BYTES,
    SessionImage,
    gather_preview_reads,
    image_size,
    session_image_uids,
)
from fred_runtime.runtime_support.authority import RunStopError

logger = logging.getLogger(__name__)

MAX_VISION_IMAGES = 5
VISION_HISTORY_MAX_CHARS = 200_000
CORPUS_IMAGE_TIMEOUT_S = 5.0
_PREFACE = "[Image pixels. Each image follows its file name.]"
_CORPUS_SEARCH_TOOLS = frozenset({TOOL_REF_KNOWLEDGE_SEARCH, "document_access"})
PIXELS_ONLY_LINE = "Pixels included in this conversation; no text description provided."
_DESCRIPTION_STARTS = (
    "Limits: this description was written once",
    "Vision summary:",
    "No visual description is available for this image",
    "Description:",
)
_SUMMARY_INDENT = "    "
_QUOTED_LINE = f"{_SUMMARY_INDENT}>"
_PREVIEW_MAX_EDGE_PX = 1568
_PIXELS_PER_TOKEN = 750
_CHARS_PER_TOKEN = 1.35
_NOT_A_CONTENT_REFUSAL = frozenset({401, 403, 429})
_Message = TypeVar("_Message", bound=BaseMessage)


@runtime_checkable
class SessionImageSource(Protocol):
    async def turn_session_images(self, limit: int) -> list[SessionImage]:
        raise NotImplementedError


@runtime_checkable
class ReadableSessionImageSource(SessionImageSource, Protocol):
    async def session_image(self, document_uid: str) -> SessionImage | None:
        raise NotImplementedError


@runtime_checkable
class CorpusImageSource(Protocol):
    async def corpus_image(self, document_uid: str) -> SessionImage | None:
        raise NotImplementedError


@dataclass(frozen=True)
class VisionImage:
    document_uid: str
    label: str
    url: str
    chars: int
    corpus_bytes: int = 0

    @classmethod
    def from_preview(cls, image: SessionImage, *, corpus: bool = False) -> VisionImage:
        url = f"data:{image.mime};base64,{base64.b64encode(image.data).decode('ascii')}"
        kind = "Corpus image" if corpus else "Image attachment"
        label = f"{kind}: {image.name} [{image.document_uid}]"
        return cls(
            image.document_uid,
            label,
            url,
            len(label) + image_chars(image.data),
            len(image.data) if corpus else 0,
        )


class SessionVision:
    def __init__(
        self,
        source: SessionImageSource,
        *,
        session_id: str | None = None,
        readable_uids: frozenset[str] = frozenset(),
    ) -> None:
        self._source = source
        self._session_id = session_id
        self._readable_uids = readable_uids
        self._turn_images: tuple[VisionImage, ...] | None = None
        self._opened: dict[str, VisionImage] = {}
        self._lock = asyncio.Lock()
        self._corpus_reads = asyncio.Semaphore(MAX_VISION_IMAGES)
        self._released = False

    @classmethod
    def for_binding(
        cls, source: SessionImageSource, binding: BoundRuntimeContext
    ) -> SessionVision:
        return cls(
            source,
            session_id=binding.portable_context.session_id,
            readable_uids=session_image_uids(
                binding.runtime_context.attachments_markdown
            ),
        )

    @property
    def can_read(self) -> bool:
        return self.can_read_corpus or (
            bool(self._readable_uids)
            and isinstance(self._source, ReadableSessionImageSource)
        )

    @property
    def can_read_corpus(self) -> bool:
        return isinstance(self._source, CorpusImageSource)

    def covers_all_readable(self, images: Sequence[VisionImage]) -> bool:
        return (
            not self.can_read_corpus
            and self.can_read
            and self._readable_uids.issubset(image.document_uid for image in images)
        )

    def previous_read_uid(self, messages: Sequence[BaseMessage]) -> str | None:
        for message in reversed(messages):
            if isinstance(message, ToolMessage) and message.status != "error":
                uid = read_image_uid(message.artifact)
                if uid is not None and uid in self._readable_uids:
                    return uid
        return None

    async def read(
        self, document_uid: str, *, corpus_uids: Collection[str] = ()
    ) -> VisionImage | None:
        attached = document_uid in self._readable_uids
        if self._released or (not attached and document_uid not in corpus_uids):
            return None
        cached = self._opened.get(document_uid) or next(
            (
                image
                for image in self._turn_images or ()
                if image.document_uid == document_uid
            ),
            None,
        )
        if cached is not None:
            return cached
        if attached and isinstance(self._source, ReadableSessionImageSource):
            preview = await self._source.session_image(document_uid)
        elif not attached and isinstance(self._source, CorpusImageSource):
            return await self._read_corpus_image(self._source, document_uid)
        else:
            return None
        if self._released or preview is None or preview.document_uid != document_uid:
            return None
        return self._remember(VisionImage.from_preview(preview))

    async def _read_corpus_image(
        self, source: CorpusImageSource, document_uid: str
    ) -> VisionImage | None:
        try:
            async with asyncio.timeout(CORPUS_IMAGE_TIMEOUT_S), self._corpus_reads:
                if self._released:
                    return None
                if cached := self._opened.get(document_uid):
                    return cached
                preview = await source.corpus_image(document_uid)
                if (
                    self._released
                    or preview is None
                    or preview.document_uid != document_uid
                    or not self._fits_corpus_budget(len(preview.data))
                ):
                    return None
                image = await asyncio.to_thread(
                    VisionImage.from_preview, preview, corpus=True
                )
                if self._released:
                    return None
                if cached := self._opened.get(document_uid):
                    return cached
                if not self._fits_corpus_budget(image.corpus_bytes):
                    return None
                return self._remember(image)
        except TimeoutError:
            return None

    def _fits_corpus_budget(self, size: int) -> bool:
        return (
            size + sum(image.corpus_bytes for image in self._opened.values())
            <= MAX_IMAGE_PREVIEW_BYTES
        )

    def _remember(self, image: VisionImage) -> VisionImage:
        self._opened[image.document_uid] = image
        if len(self._opened) > MAX_VISION_IMAGES:
            del self._opened[next(iter(self._opened))]
        return image

    async def select(
        self,
        requested: Sequence[str] = (),
        *,
        include_turn_images: bool = True,
        corpus_uids: Collection[str] = (),
    ) -> tuple[VisionImage, ...]:
        if self._released:
            return ()
        if requested:
            uids = tuple(dict.fromkeys(requested))[:MAX_VISION_IMAGES]
            opened = await gather_preview_reads(
                *(self.read(uid, corpus_uids=corpus_uids) for uid in uids)
            )
            return (
                ()
                if self._released
                else tuple(image for image in opened if image is not None)
            )
        if not include_turn_images:
            return ()
        async with self._lock:
            if self._turn_images is None:
                previews = await self._source.turn_session_images(MAX_VISION_IMAGES)
                if self._released:
                    return ()
                self._turn_images = tuple(
                    VisionImage.from_preview(image)
                    for image in previews[:MAX_VISION_IMAGES]
                )
                if self._turn_images:
                    logger.info(
                        "[VISION] %d image(s) selected for the model requests: session=%s uids=%s",
                        len(self._turn_images),
                        self._session_id,
                        ",".join(
                            sorted(image.document_uid for image in self._turn_images)
                        ),
                    )
            return self._turn_images

    def release(self) -> None:
        self._released = True
        self._turn_images = ()
        self._opened.clear()

    def retry_without_images(
        self, exc: BaseException, images: Sequence[VisionImage]
    ) -> bool:
        status = _content_refusal_status(exc)
        if not images or status is None:
            return False
        logger.warning(
            "[VISION] Model refused %d image(s) (%s, status %d); retrying without pixels; session=%s uids=%s",
            len(images),
            type(exc).__name__,
            status,
            self._session_id,
            ",".join(sorted(image.document_uid for image in images)),
        )
        self.release()
        return True


def read_image_uid(result: object) -> str | None:
    if (
        not isinstance(result, ToolInvocationResult)
        or result.tool_ref != TOOL_REF_READ_IMAGE
        or result.is_error
    ):
        return None
    return next(
        (
            uid
            for block in result.blocks
            for uid in block.document_context_uids or ()
            if isinstance(uid, str)
        ),
        None,
    )


def turn_image_requests(messages: Sequence[BaseMessage]) -> tuple[str, ...]:
    uids: dict[str, None] = {}
    for message in reversed(messages):
        if isinstance(message, HumanMessage):
            break
        if isinstance(message, ToolMessage) and message.status != "error":
            if (uid := read_image_uid(message.artifact)) is not None:
                uids[uid] = None
                if len(uids) == MAX_VISION_IMAGES:
                    break
    return tuple(reversed(uids))


def corpus_image_uids(result: object) -> tuple[str, ...]:
    if (
        not isinstance(result, ToolInvocationResult)
        or result.is_error
        or canonical_builtin_tool_ref(result.tool_ref) not in _CORPUS_SEARCH_TOOLS
    ):
        return ()
    return tuple(uid for block in result.blocks for uid in block.corpus_image_uids)


def turn_corpus_image_uids(messages: Sequence[BaseMessage]) -> frozenset[str]:
    uids: set[str] = set()
    for message in reversed(messages):
        if isinstance(message, HumanMessage):
            break
        if isinstance(message, ToolMessage) and message.status != "error":
            uids.update(corpus_image_uids(message.artifact))
    return frozenset(uids)


async def invoke_local_builtin(
    spec: BuiltinToolSpec,
    payload: dict[str, object],
    vision: SessionVision | None,
    *,
    corpus_uids: Collection[str] = (),
) -> ToolInvocationResult:
    result = spec.invoke_local(payload)
    uid = read_image_uid(result)
    if uid is None or (
        vision is not None
        and await vision.read(uid, corpus_uids=corpus_uids) is not None
    ):
        return result
    return ToolInvocationResult(
        tool_ref=spec.tool_ref,
        blocks=(
            ToolContentBlock(
                kind=ToolContentKind.TEXT,
                text=(
                    "No visual preview is available for this image. Use an attached image "
                    "or the exact UID of a standalone image found by document search this turn."
                ),
            ),
        ),
        is_error=True,
    )


def images_chars(images: Sequence[VisionImage]) -> int:
    return len(_PREFACE) + sum(image.chars for image in images) if images else 0


def without_image_descriptions(
    message: _Message, images: Sequence[VisionImage]
) -> _Message:
    if not isinstance(message, SystemMessage) or not isinstance(message.content, str):
        return message
    rewritten = omit_pixel_image_descriptions(
        message.content, {image.document_uid for image in images}
    )
    return (
        message.model_copy(update={"content": rewritten})
        if rewritten != message.content
        else message
    )


def with_vision_images(
    messages: list[_Message], images: Sequence[VisionImage]
) -> list[_Message]:
    index = next(
        (
            i
            for i in range(len(messages) - 1, -1, -1)
            if isinstance(messages[i], HumanMessage)
        ),
        None,
    )
    if index is None or not images:
        return messages
    effective = [without_image_descriptions(message, images) for message in messages]
    message = effective[index]
    content = message.content
    if isinstance(content, str):
        head: list[str | dict] = [{"type": "text", "text": content}] if content else []
    else:
        head = list(content)
    blocks: list[dict] = [{"type": "text", "text": _PREFACE}]
    for image in images:
        blocks.append({"type": "text", "text": image.label})
        blocks.append({"type": "image_url", "image_url": {"url": image.url}})
    effective[index] = message.model_copy(update={"content": [*head, *blocks]})
    return effective


def _content_refusal_status(exc: BaseException) -> int | None:
    if isinstance(exc, RunStopError):
        return None
    status = getattr(exc, "status_code", None)
    if status is None:
        status = getattr(getattr(exc, "response", None), "status_code", None)
    if (
        isinstance(status, int)
        and 400 <= status < 500
        and status not in _NOT_A_CONTENT_REFUSAL
    ):
        return status
    return None


def omit_pixel_image_descriptions(text: str, document_uids: Collection[str]) -> str:
    """Drop the vision description of each listed image, keeping its header and SVG facts."""
    markers = tuple(f"[{uid}]" for uid in document_uids if uid)
    if not markers:
        return text
    lines = text.split("\n")
    out: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        out.append(line)
        index += 1
        if not (line.startswith("- ") and any(marker in line for marker in markers)):
            continue
        end = index
        while end < len(lines) and lines[end].startswith(_SUMMARY_INDENT):
            end += 1
        block = lines[index:end]
        cut = next(
            (
                i
                for i, row in enumerate(block)
                if _unquoted(row).startswith(_DESCRIPTION_STARTS)
            ),
            None,
        )
        if cut is not None:
            kept = block[:cut]
            while kept and not _unquoted(kept[-1]):
                kept.pop()
            spacer = [_QUOTED_LINE] if kept else []
            block = [*kept, *spacer, f"{_QUOTED_LINE} {PIXELS_ONLY_LINE}"]
        out.extend(block)
        index = end
    return "\n".join(out)


def _unquoted(row: str) -> str:
    return row.strip().removeprefix(">").strip()


def image_chars(data: bytes) -> int:
    """Conservative history-budget cost of one image, in characters."""
    width, height = image_size(data) or (_PREVIEW_MAX_EDGE_PX, _PREVIEW_MAX_EDGE_PX)
    scale = min(1.0, _PREVIEW_MAX_EDGE_PX / max(width, height, 1))
    tokens = (width * scale) * (height * scale) / _PIXELS_PER_TOKEN
    return math.ceil(tokens * _CHARS_PER_TOKEN)
