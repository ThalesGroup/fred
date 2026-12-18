# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0
# Unless required by applicable law or agreed to in writing, software distributed
# under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR
# CONDITIONS OF ANY KIND, either express or implied. See the License for details.

"""Request references and truthful completion for ordinary and streaming HTTP."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from fastapi import FastAPI
from starlette.datastructures import MutableHeaders
from starlette.middleware import Middleware
from starlette.requests import ClientDisconnect
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from fred_core.logs.context import completion_log_scope, request_log_scope
from fred_core.logs.reported_exceptions import mark_reported

logger = logging.getLogger("http")
exception_logger = logging.getLogger(__name__)
REFERENCE_HEADERS = ["X-Request-ID", "X-Correlation-ID"]
_RESPONSE_START_OBSERVER = "fred.response_start_observer"
# Keep the routine completion policy aligned with Control Plane's logging.rs.
_POLLED_ROUTES = (
    ("GET", "/capability-preparations/cleanup"),
    ("GET", "/document-processing/cleanup"),
    ("GET", "/me/onboarding"),
    ("GET", "/document-processing/vector-reindex/retired"),
    ("POST", "/internal/runtimes/{runtime_id}/conversation-traces/cleanup"),
)


def observe_response_start(
    scope: Scope, observer: Callable[[float, list[tuple[bytes, bytes]]], None]
) -> None:
    """Register for the final ASGI header block after request references are added."""
    scope[_RESPONSE_START_OBSERVER] = observer


@dataclass
class _ResponseState:
    status: int | None = None
    completed: bool = False
    disconnected: bool = False


class RequestLoggingMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = time.perf_counter()
        response = _ResponseState()
        outcome = "failed"
        with request_log_scope(
            request_id=str(uuid4()), correlation_id=str(uuid4())
        ) as owner:

            async def request_receive() -> Message:
                message = await receive()
                if message["type"] == "http.disconnect":
                    response.disconnected = True
                return message

            async def response_send(message: Message) -> None:
                if message["type"] == "http.response.start":
                    headers = MutableHeaders(scope=message)
                    headers["X-Request-ID"] = str(owner.values["request_id"])
                    headers["X-Correlation-ID"] = str(owner.values["correlation_id"])
                    if (
                        observer := scope.pop(_RESPONSE_START_OBSERVER, None)
                    ) is not None:
                        observer(time.monotonic(), headers.raw)
                try:
                    await send(message)
                except OSError:
                    response.disconnected = True
                    raise
                if message["type"] == "http.response.start":
                    response.status = message["status"]
                elif message["type"] == "http.response.body" and not message.get(
                    "more_body", False
                ):
                    response.completed = True

            try:
                await self.app(scope, request_receive, response_send)
                outcome = (
                    "responded"
                    if response.completed
                    else "disconnected"
                    if response.disconnected
                    else "incomplete"
                )
            except asyncio.CancelledError:
                outcome = "disconnected" if response.disconnected else "cancelled"
                raise
            except ClientDisconnect:
                outcome = "disconnected"
                raise
            except Exception as exc:
                outcome = (
                    "disconnected"
                    if isinstance(exc, OSError) and response.disconnected
                    else "failed"
                )
                if outcome == "failed":
                    with completion_log_scope(owner.values):
                        exception_logger.exception("Unhandled request failure")
                    mark_reported(exc)
                raise
            finally:
                successful = (
                    response.completed
                    and outcome == "responded"
                    and response.status is not None
                    and response.status < 400
                )
                if not (
                    successful
                    and scope.get("path", "").endswith(("/healthz", "/ready"))
                ):
                    facts: dict[str, object] = {
                        "http_method": scope["method"],
                        "duration_ms": (time.perf_counter() - started) * 1000,
                        "outcome": outcome,
                    }
                    route = getattr(scope.get("route"), "path", None)
                    if isinstance(route, str) and len(route) <= 1024:
                        facts["route"] = route
                    if response.status is not None:
                        facts["http_status"] = response.status
                    level = (
                        logging.INFO
                        if successful
                        else logging.ERROR
                        if outcome == "failed"
                        or (response.status is not None and response.status >= 500)
                        else logging.WARNING
                    )
                    if (
                        successful
                        and isinstance(route, str)
                        and any(
                            scope["method"] == method and route.endswith(path)
                            for method, path in _POLLED_ROUTES
                        )
                    ):
                        level = logging.DEBUG
                    with completion_log_scope(owner.values):
                        logger.log(
                            level,
                            "%s %s → %s | %.0fms%s",
                            facts["http_method"],
                            facts.get("route", "<unmatched>"),
                            response.status
                            if response.status is not None
                            else "no response",
                            facts["duration_ms"],
                            f" | {outcome}" if outcome != "responded" else "",
                            extra=facts,
                        )


class RequestLoggingFastAPI(FastAPI):
    """Keep request ownership and CORS around FastAPI's unhandled-error boundary."""

    _request_middlewares: tuple[Middleware, ...] = ()

    def add_request_middleware(
        self,
        middleware_class: Callable[..., ASGIApp],
        *args: Any,
        **kwargs: Any,
    ) -> None:
        """Configure request-wide adapters before serving, including error responses.

        Arguments are opaque framework middleware constructor parameters, matching
        FastAPI.add_middleware. Keep KPI outside CORS so preflights remain measured.
        """
        if self.middleware_stack is not None:
            raise RuntimeError(
                "Cannot add middleware after the application has started"
            )
        self._request_middlewares = (
            Middleware(middleware_class, *args, **kwargs),
            *self._request_middlewares,
        )

    def build_middleware_stack(self) -> ASGIApp:
        app = super().build_middleware_stack()
        for middleware, args, kwargs in reversed(self._request_middlewares):
            app = middleware(app, *args, **kwargs)
        return RequestLoggingMiddleware(app)
