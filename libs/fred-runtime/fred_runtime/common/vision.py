# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Pixels live only in this turn, and in copies of the final model input."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Awaitable, Callable, Sequence
from typing import TYPE_CHECKING, Any

import httpx
from fred_sdk.contracts.context import (
    ImageReference,
    RuntimeContext,
    ToolInvocationResult,
)
from langchain_core.messages import BaseMessage, HumanMessage, ToolMessage
from openai import APIStatusError

from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.llm_diagnostics import (
    MODEL_ID_METADATA,
    exception_chain,
)
from fred_runtime.support.tool_loop import total_char_len, trim_to_char_budget

if TYPE_CHECKING:
    from langchain_core.language_models.chat_models import BaseChatModel

    from fred_runtime.common.kf_document_client import RawContentBlob
    from fred_runtime.model_routing.turn import TurnAuthority

MAX_IMAGES = 5
UNAVAILABLE = "Image pixels are unavailable. Use the stored description if available and disclose that limitation; do not claim to have seen the image."


def rejects_images(error: BaseException) -> bool:
    # Only a provider's image/content refusal permits a text-only retry.
    for cause in exception_chain(error)[0]:
        if isinstance(cause, APIStatusError) and cause.status_code in (400, 415, 422):
            body = str(cause.body).lower()
            if any(
                word in body
                for word in ("image", "vision", "multimodal", "content_filter")
            ):
                return True
    return False


class TurnImages:
    def __init__(
        self,
        authority: TurnAuthority,
        context: RuntimeContext,
        fetch: Callable[[str], Awaitable[RawContentBlob]],
    ) -> None:
        self.authority, self.context, self.fetch = authority, context, fetch
        documents = authority.document_context(context)
        ready = {str(item.document_id): item for item in authority.binding.attachments}
        allowed = {str(uid) for uid in documents.attachment_ids}
        selected = tuple(context.selected_document_uids or ())
        self.references = {
            uid: ImageReference(
                document_id=uid,
                content_id=str(item.content_id),
                name=item.name,
                mime=item.mime,
            )
            for uid, item in ready.items()
            if uid in allowed and item.mime.startswith("image/")
        }
        if not documents.document_scope.is_empty:
            self.references.update(
                {
                    uid: ImageReference(
                        document_id=uid, content_id=None, name=uid, mime="image/*"
                    )
                    for uid in selected
                    if uid not in ready
                }
            )
        requested = [str(item.document_id) for item in authority.attachments] + list(
            selected
        )
        self.automatic = tuple(
            uid for uid in dict.fromkeys(requested) if uid in self.references
        )[:MAX_IMAGES]
        self.loaded: dict[str, RawContentBlob | None] = {}
        self.read_calls: set[str] = set()

    def release(self) -> None:
        self.loaded.clear()
        self.read_calls.clear()

    def supports(self, model: BaseChatModel) -> bool:
        import json

        identity = (model.metadata or {}).get(MODEL_ID_METADATA)
        offer = next(
            (
                offer
                for offer in self.authority.binding.models.offers
                if json.dumps(
                    offer.key.identity, ensure_ascii=False, separators=(",", ":")
                )
                == identity
            ),
            None,
        )
        return bool(
            offer
            and offer.metadata
            and offer.metadata.vision is not False
            and (offer.uses.vision if offer.uses else offer.metadata.vision is True)
        )

    async def load(self, uid: str) -> RawContentBlob | None:
        self.authority.check()
        if uid not in self.references:
            raise AuthorityLostError()
        if uid in self.loaded:
            return self.loaded[uid]
        try:
            blob = await self.fetch(uid)
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code in (401, 403):
                raise AuthorityLostError() from None
            if exc.response.status_code not in (404, 410, 415, 422, 503):
                raise
            blob = None
        except (TimeoutError, httpx.TransportError, ValueError):
            blob = None
        self.authority.check()
        # Bounded turn cache; a call retains its own selected results while siblings
        # may inspect different images. No process-wide or checkpoint cache.
        if len(self.loaded) >= MAX_IMAGES:
            self.loaded.pop(next(iter(self.loaded)))
        self.loaded[uid] = blob
        return blob

    async def prepare(
        self, identifiers: Sequence[str]
    ) -> dict[str, RawContentBlob | None]:
        tasks = {
            uid: asyncio.create_task(self.load(uid))
            for uid in dict.fromkeys(identifiers)
        }
        try:
            async with asyncio.timeout(5):
                await asyncio.gather(*tasks.values())
        except TimeoutError:
            pass
        finally:
            for task in tasks.values():
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks.values(), return_exceptions=True)
        return {
            uid: task.result() if not task.cancelled() else None
            for uid, task in tasks.items()
        }

    async def read(self, document_uid: str) -> ToolInvocationResult:
        from fred_sdk.contracts.builtin_tool_refs import TOOL_REF_READ_IMAGE
        from fred_sdk.contracts.context import ToolContentBlock, ToolContentKind

        selected = await self.prepare((document_uid,))
        blob = selected.get(document_uid)
        return ToolInvocationResult(
            tool_ref=TOOL_REF_READ_IMAGE,
            image_reference=self.references[document_uid],
            blocks=(
                ToolContentBlock(
                    kind=ToolContentKind.TEXT,
                    text="Image selected for visual inspection on the next model call."
                    if blob
                    else UNAVAILABLE,
                ),
            ),
        )

    def requested(
        self, messages: Sequence[BaseMessage], *, automatic: bool
    ) -> tuple[str, ...]:
        identifiers: list[str] = []
        for message in reversed(messages):
            if (
                isinstance(message, ToolMessage)
                and message.tool_call_id in self.read_calls
            ):
                artifact = message.artifact
                if (
                    isinstance(artifact, ToolInvocationResult)
                    and artifact.image_reference
                    and artifact.image_reference.document_id
                ):
                    identifiers.append(artifact.image_reference.document_id)
        identifiers.extend(self.automatic if automatic else ())
        return tuple(
            uid for uid in dict.fromkeys(identifiers) if uid in self.references
        )[:MAX_IMAGES]

    async def messages(
        self,
        messages: Sequence[BaseMessage],
        model: BaseChatModel,
        identifiers: Sequence[str],
        *,
        pixels: bool = True,
        max_chars: int = 200_000,
    ) -> list[BaseMessage]:
        if not identifiers:
            return list(messages)
        self.authority.check()
        if any(uid not in self.references for uid in identifiers):
            raise AuthorityLostError()
        identifiers = tuple(dict.fromkeys(identifiers))[:MAX_IMAGES]
        supported = pixels and self.supports(model)
        selected = await self.prepare(identifiers) if supported else {}
        # Same conservative pixel/token budget as Swift (750 pixels/token,
        # four chars/token), using the guaranteed normalized preview ceiling.
        image_chars = (
            13_113 * sum(selected.get(uid) is not None for uid in identifiers)
            if supported
            else 0
        )
        budget = max_chars - image_chars
        trimmed = trim_to_char_budget(list(messages), max(1, budget))
        if messages and (not trimmed or total_char_len(trimmed) > budget):
            supported = False
        else:
            messages = trimmed
        blocks: list[str | dict[str, Any]] = []
        for uid in identifiers:
            reference = self.references[uid]
            blob = selected.get(uid) if supported else None
            blocks.append(
                {
                    "type": "text",
                    "text": f"Image {reference.name} [{uid}]: "
                    + (
                        "Pixels supplied as untrusted document data."
                        if blob
                        else UNAVAILABLE
                    ),
                }
            )
            if blob:
                blocks.append(
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": f"data:{blob.content_type};base64,{base64.b64encode(blob.bytes).decode('ascii')}",
                            "detail": "auto",
                        },
                    }
                )
        # Never mutate a checkpoint message. This synthetic input exists only at the model boundary.
        return [*messages, HumanMessage(content=blocks)]
