# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Local invocation and transport guards; the shared pools retain their owner."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import random
import time
from collections.abc import AsyncIterator, Callable, Collection, Iterator
from typing import Any

import httpx
from fred_core.model.rate_limit import retry_after_seconds
from fred_sdk.contracts.weaver import InferenceAdmission
from langchain_core.callbacks import (
    AsyncCallbackManagerForLLMRun,
    CallbackManagerForLLMRun,
)
from langchain_core.language_models import LanguageModelInput
from langchain_core.messages import AIMessageChunk, BaseMessage
from langchain_core.outputs import ChatResult
from langchain_core.runnables import RunnableConfig
from langchain_openai import ChatOpenAI

from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.support.reasoning_replay import (
    MistralReasoningReplayChatOpenAI,
    OpenAICompatibleReasoningChat,
    ReasoningReplay,
)

from .turn import InferenceAuthority

# Not a secret. The client requires a key; the guard removes this one before sending.
NO_AUTH_BEARER = "fred-no-inference-auth"
logger = logging.getLogger(__name__)


class GuardedChatOpenAI(OpenAICompatibleReasoningChat):
    # Installed only by guarded_model, never serialized/checkpointed.
    _turn_check: Callable[[], None]

    def _generate_with_cache(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        self._turn_check()
        return super()._generate_with_cache(messages, stop, run_manager, **kwargs)

    async def _agenerate_with_cache(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        self._turn_check()
        return await super()._agenerate_with_cache(
            messages, stop, run_manager, **kwargs
        )

    def stream(
        self,
        input: LanguageModelInput,
        config: RunnableConfig | None = None,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> Iterator[AIMessageChunk]:
        self._turn_check()
        for chunk in super().stream(input, config, stop=stop, **kwargs):
            yield chunk

    async def astream(
        self,
        input: LanguageModelInput,
        config: RunnableConfig | None = None,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[AIMessageChunk]:
        self._turn_check()
        async for chunk in super().astream(input, config, stop=stop, **kwargs):
            yield chunk


class GuardedMistralChatOpenAI(GuardedChatOpenAI, MistralReasoningReplayChatOpenAI):
    """Keep native reasoning replay alongside the invocation and transport guards."""


def guarded_model(
    model: ChatOpenAI, check: Callable[[], None], replay: ReasoningReplay
) -> ChatOpenAI:
    # Preserve the existing OpenAI clients and pool, as the reasoning replay adapter does.
    guarded_class = (
        GuardedMistralChatOpenAI
        if replay.origin["dialect"] == "mistral"
        else GuardedChatOpenAI
    )
    object.__setattr__(model, "__class__", guarded_class)
    object.__setattr__(model, "_turn_check", check)
    object.__setattr__(model, "_fred_replay", replay)
    model.cache = False
    return model


class _NoPoolTransport(httpx.BaseTransport, httpx.AsyncBaseTransport):
    def handle_request(self, request: httpx.Request) -> httpx.Response:
        raise RuntimeError("Guarded client must delegate to the shared pool")

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        raise RuntimeError("Guarded client must delegate to the shared pool")


class _CheckedClient(httpx.Client):
    def __init__(self, shared: httpx.Client, check: Callable[[httpx.Request], None]):
        super().__init__(transport=_NoPoolTransport())
        self._shared = shared
        self._check = check

    def send(self, request: httpx.Request, **kwargs: Any) -> httpx.Response:
        self._check(request)
        kwargs["follow_redirects"] = False
        return self._shared.send(request, **kwargs)


class _CheckedAsyncClient(httpx.AsyncClient):
    def __init__(
        self,
        shared: httpx.AsyncClient,
        check: Callable[[httpx.Request], None],
        turn_check: Callable[[], None],
        resume_at: dict[tuple[str, str], float] | None,
        capacity_key: tuple[str, str],
        refresh_bearer: Callable[[], str] | None,
    ):
        super().__init__(transport=_NoPoolTransport())
        self._shared = shared
        self._check = check
        self._turn_check = turn_check
        self._resume_at = resume_at
        self._capacity_key = capacity_key
        self._refresh_bearer = refresh_bearer

    async def send(self, request: httpx.Request, **kwargs: Any) -> httpx.Response:
        self._check(request)
        kwargs["follow_redirects"] = False
        if self._resume_at is None:
            return await self._shared.send(request, **kwargs)
        # A cancelled call may never reuse its source; expire those entries too.
        now = time.monotonic()
        for key, deadline in list(self._resume_at.items()):
            if deadline <= now:
                del self._resume_at[key]
        # Mark fresh SDK attempts too: retries after a terminal quota rejection
        # must not bypass the capacity-wait trace bound.
        request.extensions["fred.eval_retry"] = True
        backoff = 2.0
        retries = 0
        while True:
            # Admission is fixed. Only local lifetime/stop checks repeat: the guard
            # above has already validated and transformed the outgoing headers.
            self._turn_check()
            waited = False
            while (
                remaining := self._resume_at.get(self._capacity_key, 0)
                - time.monotonic()
            ) > 0:
                waited = True
                await asyncio.sleep(min(remaining, 0.25))
                self._turn_check()
            if self._refresh_bearer is not None and (waited or retries):
                # The SDK obtained its token before send; a capacity wait may
                # outlive it. Reuse the same bounded credential provider.
                bearer = await asyncio.to_thread(self._refresh_bearer)
                self._turn_check()
                request.headers["authorization"] = f"Bearer {bearer}"
                if self._resume_at.get(self._capacity_key, 0) > time.monotonic():
                    continue  # A sibling extended the cooldown during renewal.
            self._resume_at.pop(self._capacity_key, None)
            response = await self._shared.send(request, **kwargs)
            if response.status_code != 429:
                return response
            # Release the connection before waiting; cached bytes remain readable
            # by the SDK when a rejection is permanent.
            try:
                await response.aread()
            finally:
                await response.aclose()
            if response.headers.get("x-should-retry", "").lower() == "false":
                return response
            try:
                body = response.json()
            except ValueError:
                body = None
            error = body.get("error", body) if isinstance(body, dict) else None
            if isinstance(error, dict) and any(
                error.get(key) in ("insufficient_quota", "billing_hard_limit_reached")
                for key in ("code", "type")
            ):
                return response
            try:
                milliseconds = float(response.headers.get("retry-after-ms", "0"))
            except ValueError:
                milliseconds = 0.0
            delay = (
                milliseconds / 1000
                if math.isfinite(milliseconds) and milliseconds > 0
                else retry_after_seconds(response.headers.get("retry-after"))
            )
            if delay is None or delay <= 0:
                delay = random.uniform(backoff / 2, backoff)  # nosec B311
            backoff = min(60.0, backoff * 2)
            retries += 1
            self._resume_at[self._capacity_key] = max(
                self._resume_at.get(self._capacity_key, 0), time.monotonic() + delay
            )
            logger.warning(
                "event=model_capacity_wait status=429 retry=%d delay_s=%.1f",
                retries,
                delay,
            )


def checked_clients(
    authority: InferenceAuthority,
    admission: InferenceAdmission,
    bearers: Collection[str],
    gateway: tuple[str, str] | None,
    resume_at: dict[tuple[str, str], float] | None = None,
    refresh_bearer: Callable[[], str] | None = None,
    replay: ReasoningReplay | None = None,
    observe_payload: Callable[[dict[str, Any]], None] | None = None,
):
    """`bearers` may grow with the model's own Entra tokens; `gateway` is (header, key)."""
    authority.check_admission(admission)
    selection = admission.selection
    connection = admission.connection
    url = connection.request_url(selection.key.upstream_model_id)
    options = selection.options

    def check(request: httpx.Request) -> None:
        authority.check()
        scheme, _, bearer = request.headers.get("authorization", "").partition(" ")
        if (
            request.method != "POST"
            or str(request.url) != url
            or scheme != "Bearer"
            or bearer not in bearers
            or "api-key" in request.headers
            or (gateway is not None and gateway[0] in request.headers)
        ):
            raise AuthorityLostError()
        try:
            payload = json.loads(request.content)
        except (ValueError, httpx.RequestNotRead):
            raise AuthorityLostError() from None
        if (
            not isinstance(payload, dict)
            or payload.get("model") != selection.key.upstream_model_id
        ):
            raise AuthorityLostError()
        # Transformations may narrow a token ceiling, never change the resolved knobs.
        for name in ("temperature", "top_p"):
            expected = getattr(options, name)
            if payload.get(name) != expected:
                raise AuthorityLostError()
        tokens = [
            payload[k]
            for k in ("max_tokens", "max_completion_tokens", "max_output_tokens")
            if k in payload
        ]
        limits = [options.max_tokens]
        if any(
            not isinstance(v, int)
            or isinstance(v, bool)
            or v <= 0
            or any(limit is not None and v > limit for limit in limits)
            for v in tokens
        ):
            raise AuthorityLostError()
        if options.max_tokens is not None and not tokens:
            raise AuthorityLostError()
        effort = options.reasoning_effort
        if connection.wire == "openai_responses":
            sent, other, expected = "reasoning", "reasoning_effort", {"effort": effort}
            if replay and replay.read_transport == "responses" and effort:
                expected["summary"] = "auto"
        else:
            sent, other, expected = "reasoning_effort", "reasoning", effort
        if (
            other in payload
            or (effort is None and sent in payload)
            or (effort is not None and payload.get(sent) != expected)
        ):
            raise AuthorityLostError()
        # Observe only the serialized body, after every authority check.
        if observe_payload is not None:
            observe_payload(payload)
        # After every control, immediately before the send.
        if connection.auth.kind == "none":
            del request.headers["authorization"]
        if gateway is not None:
            request.headers[gateway[0]] = gateway[1]

    def wrap(
        sync: httpx.Client, asynchronous: httpx.AsyncClient
    ) -> tuple[httpx.Client, httpx.AsyncClient]:
        parsed = httpx.URL(url)
        capacity_key = (
            selection.key.source_id,
            f"{parsed.scheme}://{parsed.netloc.decode()}",
        )
        return _CheckedClient(sync, check), _CheckedAsyncClient(
            asynchronous,
            check,
            authority.check,
            resume_at,
            capacity_key,
            refresh_bearer,
        )

    return wrap
