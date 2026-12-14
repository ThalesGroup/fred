# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.
"""Retry rejected model requests on a dedicated local evaluation pod."""

from __future__ import annotations

import asyncio
import logging
import random
import time
from typing import Any

import httpx

from .rate_limit import retry_after_seconds

logger = logging.getLogger(__name__)


async def _permanent_rejection(response: httpx.Response) -> bool:
    # Drain and release the pool connection before waiting. HTTPX caches the
    # body so the SDK can still read a terminal error.
    try:
        await response.aread()
    finally:
        await response.aclose()
    if response.headers.get("x-should-retry", "").lower() == "false":
        return True
    try:
        body = response.json()
    except ValueError:
        return False
    if not isinstance(body, dict):
        return False
    error = body.get("error", body)
    return isinstance(error, dict) and any(
        error.get(key) in ("insufficient_quota", "billing_hard_limit_reached")
        for key in ("code", "type")
    )


class EvalModelClient(httpx.AsyncClient):
    """Share provider cooldowns across async calls on this eval pod only."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._resume_at: dict[tuple[str, str, int | None], float] = {}

    async def send(self, request: httpx.Request, **kwargs: Any) -> httpx.Response:
        url = request.url
        if request.method != "POST" or not url.path.rstrip("/").endswith(
            ("/chat/completions", "/responses", "/messages")
        ):
            return await super().send(request, **kwargs)
        try:
            request.content  # Only buffered SDK requests can be sent again.
        except httpx.RequestNotRead:
            return await super().send(request, **kwargs)

        origin = (url.scheme, url.host, url.port)
        backoff = 2.0
        retries = 0
        waited = 0.0
        while True:
            # A sibling may extend the cooldown while this request sleeps.
            while (remaining := self._resume_at.get(origin, 0) - time.monotonic()) > 0:
                started = time.monotonic()
                await asyncio.sleep(remaining + random.uniform(0, 1))  # nosec B311
                waited += time.monotonic() - started

            response = await super().send(request, **kwargs)
            if response.status_code != 429 or await _permanent_rejection(response):
                return response

            hint = retry_after_seconds(response.headers.get("retry-after"))
            delay = hint if hint and hint > 0 else random.uniform(backoff / 2, backoff)  # nosec B311
            backoff = min(60.0, backoff * 2)
            retries += 1
            self._resume_at[origin] = max(
                self._resume_at.get(origin, 0), time.monotonic() + delay
            )
            logger.warning(
                "event=eval_model_throttled status=429 retry=%d delay_s=%.1f waited_s=%.1f",
                retries,
                delay,
                waited,
            )
