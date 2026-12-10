# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.
"""Internal frame lineage for captured provider streams."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextvars import ContextVar
from dataclasses import dataclass
from typing import TypeVar

from fred_core.model.http_capture import active_http_capture

_T = TypeVar("_T")
_ORIGIN_ATTRIBUTE = "_fred_relay_frame_origin"


@dataclass(frozen=True, slots=True)
class RelayFrameOrigin:
    attempt_ref: str
    frame_index: int
    received_ms: int


def set_relay_frame_origin(value: object, origin: RelayFrameOrigin) -> None:
    object.__setattr__(value, _ORIGIN_ATTRIBUTE, origin)


def get_relay_frame_origin(value: object) -> RelayFrameOrigin | None:
    origin = getattr(value, _ORIGIN_ATTRIBUTE, None)
    return origin if isinstance(origin, RelayFrameOrigin) else None


@dataclass(slots=True)
class RelayFrameHandoff:
    origin: RelayFrameOrigin | None = None


active_relay_handoff: ContextVar[RelayFrameHandoff | None] = ContextVar(
    "active_relay_frame_handoff", default=None
)


def attach_provider_origin(message: object) -> None:
    handoff = active_relay_handoff.get()
    if handoff is not None and handoff.origin is not None:
        set_relay_frame_origin(message, handoff.origin)
        handoff.origin = None


def observe_model_stream(
    stream: AsyncIterator[_T], *, structured_output: bool
) -> AsyncIterator[_T]:
    if active_http_capture.get() is None:
        return stream
    if structured_output:
        return (
            stream
            if active_relay_handoff.get() is None
            else _observe_model_stream(stream, None)
        )
    return _observe_model_stream(stream, RelayFrameHandoff())


async def _observe_model_stream(
    stream: AsyncIterator[_T], handoff: RelayFrameHandoff | None
) -> AsyncIterator[_T]:
    # LangChain may read a frame in a separate timeout task. Share the holder
    # across that await, but keep the context token within one iteration.
    try:
        while True:
            if handoff is not None:
                handoff.origin = None
            token = active_relay_handoff.set(handoff)
            try:
                chunk = await anext(stream)
            except StopAsyncIteration:
                return
            finally:
                active_relay_handoff.reset(token)
            yield chunk
    finally:
        close = getattr(stream, "aclose", None)
        if close is not None:
            await close()
