# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Publish an admitted turn independently of its SSE or delegation consumer.

History is the sole event collector. Terminal success is withheld until its write
and the conversation lease release complete, including on interrupted consumers.
"""

import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from fred_sdk.contracts.runtime import RuntimeErrorEvent

from fred_runtime.app.conversation_trace import ManagedTurnCapture
from fred_runtime.runtime_support.active_turn import ActiveTurn, ActiveTurnLost
from fred_runtime.runtime_support.conversation_fork_capabilities import (
    TurnPublicationFailed,
)
from fred_runtime.runtime_support.run_scope import complete_cleanup


@dataclass
class TurnPublication:
    """The publication state used by history, completion metrics and trace capture."""

    payloads: list[dict[str, Any]] = field(default_factory=list)
    observed_through_rank: int | None = None
    history_write: tuple[float, float] | None = None
    lease_released: bool = False

    async def iterate(
        self,
        events: AsyncGenerator[dict[str, Any], None],
        *,
        persist: Callable[[list[dict[str, Any]]], Awaitable[int | None]],
        active_turn: ActiveTurn | None,
        capture: ManagedTurnCapture | None,
        language: str | None,
    ) -> AsyncGenerator[dict[str, Any], None]:
        terminal: dict[str, Any] | None = None
        try:
            try:
                async for payload in events:
                    self.payloads.append(payload)
                    if capture is not None:
                        capture.note_event(payload)
                    if payload.get("kind") in {"final", "execution_error"}:
                        terminal = payload
                    else:
                        yield payload
            finally:
                await complete_cleanup(events.aclose())
                started = time.monotonic()
                try:
                    self.observed_through_rank = await complete_cleanup(
                        persist(self.payloads)
                    )
                except (ActiveTurnLost, TurnPublicationFailed) as exc:
                    self.payloads[:] = [
                        p for p in self.payloads if p.get("kind") != "final"
                    ]
                    terminal = RuntimeErrorEvent(
                        message=exc.user_message(language)
                    ).model_dump(mode="json")
                    self.payloads.append(terminal)
                    if capture is not None:
                        capture.note_event(terminal)
                finally:
                    self.history_write = (started, time.monotonic())
            if active_turn is not None:
                await complete_cleanup(active_turn.release())
                self.lease_released = True
            if terminal is not None:
                yield terminal
        finally:
            if active_turn is not None and not self.lease_released:
                await complete_cleanup(active_turn.release())
                self.lease_released = True
