# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Pod-lifetime internal engine and per-user adapter for the web research SDK port."""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING
from uuid import uuid4

import httpx
from fred_core.kpi.kpi_writer_structures import KPIActor
from fred_core.logs.audit_log import emit_audit_log
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.web_research import (
    DailyQuota,
    QuotaPeriod,
    WebResearchDeploymentConfig,
    WebResearchError,
    WebResearchPort,
    WebResearchRequest,
    WebResearchResult,
    WebResearchSettings,
    WebResearchSettingsPort,
    WebResearchSettingsView,
)
from prometheus_client import Counter, Histogram
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncEngine

from fred_runtime.app.web_research_activity import (
    WebResearchActivityStore,
    activity_url,
    utcnow,
)
from fred_runtime.app.web_research_settings import (
    WebResearchSettingsStore,
    editable,
    merge,
)
from fred_runtime.runtime_context import get_runtime_context_or_none

if TYPE_CHECKING:
    from fred_runtime.app.web_research_engine import ResearchEngine

logger = logging.getLogger(__name__)
# Refusals that policy or the target site explain; anything else is worth a warning.
EXPECTED_REFUSALS = frozenset(
    {
        "unsafe_destination",
        "proxy_refused",
        "http_error",
        "unsupported_content",
        "too_many_redirects",
        "response_too_large",
        "quota_exceeded",
        "busy",
    }
)
REQUESTS = Counter(
    "fred_web_research_requests_total",
    "Web research calls",
    ["service", "operation", "outcome"],
)
DURATION = Histogram(
    "fred_web_research_duration_seconds",
    "Web research latency",
    ["service", "operation"],
)
ACTIVITY_FAILURES = Counter(
    "fred_web_research_activity_failures_total",
    "Restricted activity sink errors",
    ["service", "stage"],
)


class WebResearchService:
    def __init__(
        self,
        config: WebResearchDeploymentConfig,
        engine: AsyncEngine,
        *,
        client: httpx.AsyncClient | None = None,
        service_name: str = "fred",
    ) -> None:
        if not config.enabled:
            raise RuntimeError("Web research is disabled.")
        if engine.echo:
            raise RuntimeError(
                "Web research activity requires SQL statement logging to be disabled."
            )
        from fred_runtime.app.web_research_engine import create_engine

        self.defaults = config
        self.config = config
        self.service_name = service_name
        self.store = WebResearchActivityStore(engine, config.activity_retention_days)
        self.settings = WebResearchSettingsStore(engine)
        self._client = client
        self.research = create_engine(config, client)
        self._slots = asyncio.Semaphore(config.max_concurrency)
        self._version: datetime | None = None
        self._refresh_lock = asyncio.Lock()
        self._retiring: set[asyncio.Task[None]] = set()

    def bind(self, binding: BoundRuntimeContext) -> WebResearchPort:
        return WebResearchAdapter(self, binding)

    async def refresh(self) -> None:
        """Apply the Admin > Features overrides; one indexed SELECT per request.

        Read on every call rather than cached so every replica follows a change at once.
        """
        from fred_runtime.app.web_research_engine import create_engine

        version = await self.settings.version()
        if version == self._version:
            return
        async with self._refresh_lock:
            row = await self.settings.get()
            version = row.updated_at if row else None
            if version == self._version:
                return
            try:
                config = merge(self.defaults, row.overrides) if row else self.defaults
                # CA loading and fixture reads block: keep them off the event loop.
                research = await asyncio.to_thread(create_engine, config, self._client)
            except Exception:
                # A stored override the YAML no longer supports: keep serving the defaults.
                logger.error(
                    "event=web_research_settings outcome=invalid reason=fallback_to_deployment"
                )
                config = self.defaults
                research = await asyncio.to_thread(create_engine, config, self._client)
            self._retire(self.research)
            self.config, self.research = config, research
            self._slots = asyncio.Semaphore(config.max_concurrency)
            self.store.retention_days = config.activity_retention_days
            self._version = version

    async def view(self) -> WebResearchSettingsView:
        await self.refresh()
        row = await self.settings.get()
        return WebResearchSettingsView(
            defaults=editable(self.defaults),
            overrides=WebResearchSettings.model_validate(row.overrides if row else {}),
            effective=editable(self.config),
            updated_at=row.updated_at if row else None,
            updated_by=row.updated_by if row else None,
        )

    async def save(
        self, settings: WebResearchSettings, updated_by: str | None
    ) -> WebResearchSettingsView:
        """Raise ValueError with a readable reason when the overrides are unusable."""
        from fred_runtime.app.web_research_engine import create_engine

        overrides = settings.model_dump(mode="json", exclude_unset=True)
        try:
            config = merge(self.defaults, overrides)
        except ValidationError as exc:
            error = exc.errors()[0]
            field = ".".join(str(part) for part in error["loc"])
            message = str(error["msg"]).removeprefix("Value error, ")
            raise ValueError(f"{field}: {message}" if field else message) from None
        try:
            # Same checks as startup (provider key present, fixture readable).
            trial = await asyncio.to_thread(create_engine, config)
        except Exception as exc:
            raise ValueError(str(exc)) from None
        await trial.client.aclose()
        await self.settings.put(overrides, updated_by)
        emit_audit_log(
            "web_research.settings.updated",
            "info",
            outcome="succeeded",
            reason="admin_change",
            user_id=updated_by,
            fields=",".join(sorted(overrides)),
        )
        return await self.view()

    def _retire(self, old: ResearchEngine) -> None:
        # In-flight calls on the old engine end within their own deadline.
        async def close_later() -> None:
            try:
                await asyncio.sleep(old.config.timeout_seconds)
            finally:
                await self._close_engine(old)

        task = asyncio.create_task(close_later())
        self._retiring.add(task)
        task.add_done_callback(self._retiring.discard)

    async def _close_engine(self, research: ResearchEngine) -> None:
        if research.client is not self._client:
            await research.client.aclose()
        if research.pending:
            await asyncio.gather(*research.pending, return_exceptions=True)

    async def quota(self, user_id: str, operation: str) -> DailyQuota | None:
        limit = (
            self.config.max_searches_per_user
            if operation == "web_search"
            else self.config.max_fetches_per_user
        )
        if limit is None:
            return None
        start, resets_at = quota_window(self.config.quota_period, utcnow())
        # The request's own activity row already exists, so concurrent calls never overshoot.
        used = await self.store.count_since(user_id, operation, start)
        if used > limit:
            raise WebResearchError("quota_exceeded", resets_at=resets_at)
        return DailyQuota(limit=limit, remaining=limit - used, resets_at=resets_at)

    async def close(self) -> None:
        for task in list(self._retiring):
            task.cancel()
        await asyncio.gather(*self._retiring, return_exceptions=True)
        if self._client is not None:
            await self._client.aclose()
        await self._close_engine(self.research)


def quota_window(period: QuotaPeriod, now: datetime) -> tuple[datetime, datetime]:
    """Start and end of the UTC calendar day or month containing `now`."""
    start = now.astimezone(timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    if period == "day":
        return start, start + timedelta(days=1)
    start = start.replace(day=1)
    if start.month == 12:
        return start, start.replace(year=start.year + 1, month=1)
    return start, start.replace(month=start.month + 1)


class WebResearchSettingsAdapter(WebResearchSettingsPort):
    """The settings port a capability route receives, bound to its caller."""

    def __init__(self, service: WebResearchService, user_id: str | None) -> None:
        self._service = service
        self._user_id = user_id

    async def read(self) -> WebResearchSettingsView:
        return await self._service.view()

    async def write(self, overrides: WebResearchSettings) -> WebResearchSettingsView:
        return await self._service.save(overrides, self._user_id)


class WebResearchAdapter(WebResearchPort):
    def __init__(
        self, service: WebResearchService, binding: BoundRuntimeContext
    ) -> None:
        self._service = service
        self._binding = binding

    async def check_ready(self) -> None:
        try:
            await self._service.store.check_ready()
            await self._service.settings.version()
        except Exception:
            ACTIVITY_FAILURES.labels(
                service=self._service.service_name, stage="readiness"
            ).inc()
            raise WebResearchError("activity_unavailable") from None

    async def execute(self, request: WebResearchRequest) -> WebResearchResult:
        service = self._service
        portable = self._binding.portable_context
        if not portable.user_id:
            raise WebResearchError("rejected")
        request_id = str(uuid4())
        started = time.monotonic()
        try:
            async with asyncio.timeout(5):
                await service.refresh()
                await service.store.begin(
                    request_id=request_id,
                    user_id=portable.user_id,
                    session_id=portable.session_id,
                    team_id=portable.team_id,
                    agent_instance_id=self._binding.runtime_context.agent_instance_id,
                    correlation_id=portable.correlation_id,
                    operation=request.operation,
                    query=getattr(request, "query", None),
                    url=activity_url(getattr(request, "url", None)),
                )
        except Exception:
            ACTIVITY_FAILURES.labels(
                service=self._service.service_name, stage="begin"
            ).inc()
            logger.error(
                "event=web_activity_write outcome=failed stage=begin operation=%s",
                request.operation,
            )
            raise WebResearchError("activity_unavailable") from None
        result: WebResearchResult | None = None
        error: WebResearchError | None = None
        cancelled = False
        # Exception class (and proxy status) only: messages may carry URLs or queries.
        cause = "-"
        try:
            async with asyncio.timeout(service.config.timeout_seconds):
                quota = await service.quota(portable.user_id, request.operation)
                if service._slots.locked():
                    raise WebResearchError("busy")
                async with service._slots:
                    result = await service.research.execute(request)
                result = result.model_copy(update={"daily_quota": quota})
        except (TimeoutError, httpx.TimeoutException) as exc:
            error, cause = WebResearchError("timed_out"), type(exc).__name__
        except httpx.ProxyError as exc:
            # Only a 403 tunnel answer is a policy refusal; 407 and 5xx are outages.
            status = str(exc)[:3]
            refused = status == "403"
            error = WebResearchError("proxy_refused" if refused else "unavailable")
            cause = f"ProxyError status={status if status.isdigit() else '-'}"
        except httpx.HTTPError as exc:
            error, cause = WebResearchError("unavailable"), type(exc).__name__
        except WebResearchError as exc:
            error = exc
        except asyncio.CancelledError:
            cancelled = True
        except Exception as exc:
            error, cause = WebResearchError("invalid_response"), type(exc).__name__

        async def finish() -> None:
            async with asyncio.timeout(5):
                await service.store.finish(
                    request_id,
                    outcome="cancelled"
                    if cancelled
                    else "failed"
                    if error
                    else "succeeded",
                    error_code=error.code if error else None,
                    duration_ms=int((time.monotonic() - started) * 1000),
                    result_count=len(result.results) if result else None,
                    final_url=activity_url(result.results[0].final_url)
                    if result and request.operation == "fetch_url" and result.results
                    else None,
                )

        finish_task = asyncio.create_task(finish())
        try:
            await asyncio.shield(finish_task)
        except asyncio.CancelledError:
            await finish_task
            raise
        except Exception:
            ACTIVITY_FAILURES.labels(
                service=self._service.service_name, stage="finish"
            ).inc()
            logger.error(
                "event=web_activity_write outcome=failed reason=storage_unavailable"
            )
            raise WebResearchError("activity_unavailable") from None
        if error:
            # Content-free: the activity row behind request_id holds the target.
            logger.log(
                logging.INFO if error.code in EXPECTED_REFUSALS else logging.WARNING,
                "event=web_research outcome=failed operation=%s error_code=%s cause=%s duration_ms=%d request_id=%s",
                request.operation,
                error.code,
                cause,
                int((time.monotonic() - started) * 1000),
                request_id,
            )
        REQUESTS.labels(
            service=service.service_name,
            operation=request.operation,
            outcome="cancelled"
            if cancelled
            else "busy"
            if error and error.code == "busy"
            else "failed"
            if error
            else "succeeded",
        ).inc()
        DURATION.labels(
            service=service.service_name, operation=request.operation
        ).observe(time.monotonic() - started)
        # Content-free admin analytics: no query, URL or page text in the KPI index.
        billable = request.operation != "fetch_url" and result is not None
        runtime = get_runtime_context_or_none()
        if runtime is not None:
            runtime.get_kpi_writer().emit(
                name="web_research.request",
                type="timer",
                value=(time.monotonic() - started) * 1000,
                unit="ms",
                dims={
                    "tool_name": request.operation,
                    "status": "cancelled" if cancelled else "error" if error else "ok",
                    "error_code": error.code if error else None,
                    "space_id": portable.space_id,
                    "team_id": portable.team_id,
                },
                cost={"usd": service.config.cost_per_1000_searches / 1000}
                if billable
                else None,
                actor=KPIActor(type="human", user_id=portable.user_id),
            )
        if cancelled:
            raise asyncio.CancelledError()
        if error is not None:
            raise error from None
        if result is None:
            raise WebResearchError("invalid_response")
        return result
