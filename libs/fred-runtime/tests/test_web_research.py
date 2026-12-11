# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
import asyncio
import logging
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import pytest_asyncio
from fred_runtime.app.context import PodApplicationContext
from fred_runtime.app.web_research import WebResearchService, quota_window
from fred_runtime.app.web_research_activity import (
    WebResearchActivityBase,
    WebResearchActivityRow,
    utcnow,
)
from fred_runtime.app.web_research_settings import merge
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.web_research import (
    FetchRequest,
    WebResearchDeploymentConfig,
    WebResearchError,
    WebSearchRequest,
)
from pydantic import ValidationError
from sqlalchemy import update
from sqlalchemy.ext.asyncio import create_async_engine


@pytest_asyncio.fixture
async def service(monkeypatch):
    async def resolve(host, port):
        return "8.8.8.8"

    monkeypatch.setattr("fred_runtime.app.web_research_engine.resolve_public", resolve)
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as connection:
        await connection.run_sync(WebResearchActivityBase.metadata.create_all)

    async def reply(request):
        assert "user_id" not in request.content.decode()
        assert "authorization" not in request.headers
        return httpx.Response(
            200,
            stream=httpx.ByteStream(
                b'<div class="result"><a class="result__a" href="https://example.com">Source</a><a class="result__snippet">PAGE-CONTENT</a></div>'
            ),
        )

    client = httpx.AsyncClient(
        transport=httpx.MockTransport(reply),
    )
    backend = WebResearchService(
        WebResearchDeploymentConfig(),
        engine,
        client=client,
    )
    yield backend, engine
    await backend.close()
    await engine.dispose()


def binding(user="user"):
    return BoundRuntimeContext(
        runtime_context=RuntimeContext(user_id=user),
        portable_context=PortableContext(
            request_id="request",
            correlation_id="correlation",
            actor=user,
            tenant="default",
            environment=PortableEnvironment.DEV,
            user_id=user,
            session_id="session",
        ),
    )


@pytest.mark.asyncio
async def test_default_pod_initializes_web_research_without_deployment_opt_in(
    minimal_config, service
):
    _, engine = service
    container = PodApplicationContext(minimal_config)
    container._sql_engine = engine
    try:
        await container.initialize_web_research()
        assert container.web_research is not None
        await container.web_research.bind(binding()).check_ready()
    finally:
        await container.shutdown()


@pytest.mark.asyncio
async def test_attribution_one_record_no_page_content_and_retention(service):
    backend, engine = service
    result = await backend.bind(binding()).execute(
        WebSearchRequest(query="PRIVATE-QUERY")
    )
    assert result.results[0].snippet == "PAGE-CONTENT"
    rows = await backend.store.list(user_id="user", limit=10)
    assert len(rows) == 1
    assert rows[0].query == "PRIVATE-QUERY"
    assert rows[0].user_id == "user" and rows[0].outcome == "succeeded"
    assert rows[0].result_count == 1
    assert "PAGE-CONTENT" not in rows[0].model_dump_json()
    assert rows[0].expires_at - rows[0].created_at == timedelta(days=30)
    async with engine.begin() as connection:
        await connection.execute(
            update(WebResearchActivityRow).values(
                expires_at=utcnow() - timedelta(seconds=1)
            )
        )
    assert await backend.store.list(user_id=None, limit=10) == []
    await backend.store.purge()
    assert await backend.store.erase_user("user") == 0


@pytest.mark.asyncio
async def test_activity_failure_prevents_egress(service, monkeypatch):
    backend, _ = service

    async def fail(**kwargs):
        raise RuntimeError("PRIVATE-QUERY DB failure")

    monkeypatch.setattr(backend.store, "begin", fail)
    with pytest.raises(WebResearchError, match="activity_unavailable"):
        await backend.bind(binding()).execute(WebSearchRequest(query="PRIVATE-QUERY"))


@pytest.mark.asyncio
async def test_cancelled_call_keeps_terminal_outcome_and_user_erasure(
    service, monkeypatch
):
    backend, _ = service
    started = asyncio.Event()

    async def blocked(request):
        started.set()
        await asyncio.Event().wait()
        return httpx.Response(200)

    await backend.research.client.aclose()
    backend.research.client = httpx.AsyncClient(transport=httpx.MockTransport(blocked))
    monkeypatch.setattr(backend.research.provider, "client", backend.research.client)
    task = asyncio.create_task(
        backend.bind(binding()).execute(WebSearchRequest(query="PRIVATE-QUERY"))
    )
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    rows = await backend.store.list(user_id="user", limit=10)
    assert len(rows) == 1 and rows[0].outcome == "cancelled"
    assert await backend.store.erase_user("user") == 1
    assert await backend.store.list(user_id="user", limit=10) == []


def test_proxy_configuration_rejects_embedded_credentials_and_old_service_fields():
    with pytest.raises(ValueError):
        WebResearchDeploymentConfig(
            proxy_url="https://secret:token@proxy"  # pragma: allowlist secret
        )
    with pytest.raises(ValueError):
        WebResearchDeploymentConfig.model_validate(
            {"egress_url": "https://old-service"}
        )
    with pytest.raises(ValueError):
        WebResearchDeploymentConfig(proxy_auth_env="PROXY_AUTH")


@pytest.mark.asyncio
async def test_busy_call_is_recorded_without_dispatch(service):
    backend, _ = service
    backend._slots = asyncio.Semaphore(0)
    with pytest.raises(WebResearchError, match="busy"):
        await backend.bind(binding()).execute(WebSearchRequest(query="query"))
    rows = await backend.store.list(user_id="user", limit=10)
    assert rows[0].outcome == "failed" and rows[0].error_code == "busy"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("answer", "code"),
    [
        ("403 Forbidden", "proxy_refused"),
        ("407 Proxy Authentication Required", "unavailable"),
        ("502 Bad Gateway", "unavailable"),
    ],
)
async def test_only_a_proxy_403_is_a_refusal(
    service, monkeypatch, caplog, answer, code
):
    backend, _ = service

    async def tunnel(request):
        raise httpx.ProxyError(answer)

    monkeypatch.setattr(backend.research, "execute", tunnel)
    with caplog.at_level(logging.INFO, logger="fred_runtime.app.web_research"):
        with pytest.raises(WebResearchError, match=code):
            await backend.bind(binding()).execute(
                WebSearchRequest(query="PRIVATE-QUERY")
            )
    rows = await backend.store.list(user_id="user", limit=10)
    assert rows[0].error_code == code
    # One content-free line: code, cause and request_id, never the query.
    [record] = [r for r in caplog.records if "event=web_research " in r.getMessage()]
    line = record.getMessage()
    assert f"error_code={code}" in line
    assert f"cause=ProxyError status={answer[:3]}" in line
    assert f"request_id={rows[0].request_id}" in line
    assert "PRIVATE-QUERY" not in line
    assert record.levelno == (
        logging.INFO if code == "proxy_refused" else logging.WARNING
    )


@pytest.mark.asyncio
async def test_daily_quota_refuses_before_dispatch_per_operation(service):
    backend, _ = service
    backend.config = backend.config.model_copy(update={"max_searches_per_user": 2})
    port = backend.bind(binding())
    remaining = []
    for _ in range(2):
        result = await port.execute(WebSearchRequest(query="query"))
        assert result.daily_quota is not None
        remaining.append(result.daily_quota.remaining)
    assert remaining == [1, 0]
    dispatched = backend.research.execute

    async def must_not_dispatch(request):
        raise AssertionError("quota refusals never reach the network")

    backend.research.execute = must_not_dispatch
    for _ in range(2):
        with pytest.raises(WebResearchError, match="quota_exceeded"):
            await port.execute(WebSearchRequest(query="query"))
    backend.research.execute = dispatched
    # Page reads have their own, here absent, cap; another user is unaffected.
    page = await port.execute(FetchRequest(url="https://example.com/"))
    assert page.daily_quota is None
    other = await backend.bind(binding("other")).execute(WebSearchRequest(query="q"))
    assert other.daily_quota is not None and other.daily_quota.remaining == 1
    rows = await backend.store.list(user_id="user", limit=10)
    assert [r.error_code for r in rows].count("quota_exceeded") == 2
    start, _ = quota_window("day", utcnow())
    assert await backend.store.count_since("user", "web_search", start) == 2


@pytest.mark.asyncio
async def test_no_quota_configured_never_refuses(service):
    backend, _ = service
    port = backend.bind(binding())
    for _ in range(3):
        result = await port.execute(WebSearchRequest(query="query"))
        assert result.daily_quota is None


@pytest.mark.asyncio
async def test_admin_kpi_event_is_content_free_and_costs_only_searches(
    service, monkeypatch
):
    backend, _ = service
    backend.config = backend.config.model_copy(update={"cost_per_1000_searches": 5.0})
    events = []

    class Writer:
        def emit(self, **event):
            events.append(event)

    class Runtime:
        def get_kpi_writer(self):
            return Writer()

    monkeypatch.setattr(
        "fred_runtime.app.web_research.get_runtime_context_or_none", Runtime
    )
    await backend.bind(binding()).execute(WebSearchRequest(query="PRIVATE-QUERY"))
    (event,) = events
    assert event["name"] == "web_research.request"
    assert event["dims"]["tool_name"] == "web_search"
    assert event["dims"]["status"] == "ok"
    assert event["cost"] == {"usd": 0.005}
    assert event["actor"].user_id == "user"
    assert "PRIVATE-QUERY" not in repr(event) and "example.com" not in repr(event)


def test_quota_window_is_the_utc_calendar_day_or_month():
    now = datetime(2026, 12, 31, 23, 30, tzinfo=timezone.utc)
    assert quota_window("day", now) == (
        datetime(2026, 12, 31, tzinfo=timezone.utc),
        datetime(2027, 1, 1, tzinfo=timezone.utc),
    )
    assert quota_window("month", now) == (
        datetime(2026, 12, 1, tzinfo=timezone.utc),
        datetime(2027, 1, 1, tzinfo=timezone.utc),
    )
    assert quota_window("month", datetime(2026, 2, 3, tzinfo=timezone.utc))[1] == (
        datetime(2026, 3, 1, tzinfo=timezone.utc)
    )


def test_overrides_are_validated_against_the_deployment_policy():
    defaults = WebResearchDeploymentConfig()
    # A monthly quota needs a month of retained activity to count.
    with pytest.raises(ValidationError, match="at least 31"):
        merge(defaults, {"quota_period": "month"})
    assert (
        merge(
            defaults, {"quota_period": "month", "activity_retention_days": 31}
        ).quota_period
        == "month"
    )
    # The provider key is sent to provider_url: HTTPS only, no embedded credentials.
    with_credentials = "https://user:pw@search.example"  # pragma: allowlist secret
    for url in ("http://search.example", with_credentials):
        with pytest.raises(ValidationError, match="HTTPS"):
            WebResearchDeploymentConfig(provider_url=url)
    with pytest.raises(ValidationError, match="brave provider requires"):
        merge(defaults, {"provider": "brave"})
    # An explicit null overrides a YAML quota with "no quota".
    capped = defaults.model_copy(update={"max_searches_per_user": 5})
    assert merge(capped, {"max_searches_per_user": None}).max_searches_per_user is None


@pytest.mark.asyncio
async def test_saved_settings_apply_on_the_next_call_with_reset_date(service):
    backend, _ = service
    port = backend.bind(binding())
    await backend.settings.put(
        {
            "quota_period": "month",
            "activity_retention_days": 31,
            "max_searches_per_user": 1,
        },
        "admin",
    )
    result = await port.execute(WebSearchRequest(query="query"))
    _, resets_at = quota_window("month", utcnow())
    assert result.daily_quota is not None
    assert result.daily_quota.remaining == 0
    assert result.daily_quota.resets_at == resets_at
    with pytest.raises(WebResearchError) as refused:
        await port.execute(WebSearchRequest(query="query"))
    assert refused.value.code == "quota_exceeded"
    assert refused.value.resets_at == resets_at
    assert backend.store.retention_days == 31


@pytest.mark.asyncio
async def test_unusable_stored_settings_fall_back_to_the_deployment_policy(service):
    backend, _ = service
    # Valid when saved, unusable once the deployment no longer provides the key.
    await backend.settings.put(
        {"provider": "brave", "max_searches_per_user": 1}, "admin"
    )
    backend.defaults = backend.defaults.model_copy(
        update={"provider_key_env": "WEB_RESEARCH_MISSING_KEY"}
    )
    result = await backend.bind(binding()).execute(WebSearchRequest(query="query"))
    assert result.daily_quota is None
    assert backend.config.provider == "duckduckgo"


@pytest.mark.asyncio
async def test_readiness_fails_without_the_settings_table(service):
    backend, engine = service
    await backend.bind(binding()).check_ready()
    async with engine.begin() as connection:
        await connection.exec_driver_sql("DROP TABLE runtime_web_research_settings")
    with pytest.raises(WebResearchError, match="activity_unavailable"):
        await backend.bind(binding()).check_ready()


@pytest.mark.asyncio
async def test_settings_port_rejects_with_a_reason_then_saves(service):
    backend, _ = service
    from fred_runtime.app.web_research import WebResearchSettingsAdapter
    from fred_sdk.contracts.web_research import WebResearchSettings

    port = WebResearchSettingsAdapter(backend, "admin")
    with pytest.raises(ValueError, match="at least 31"):
        await port.write(WebResearchSettings(quota_period="month"))
    view = await port.write(
        WebResearchSettings(quota_period="month", activity_retention_days=31)
    )
    assert view.overrides.model_dump(exclude_unset=True) == {
        "quota_period": "month",
        "activity_retention_days": 31,
    }
    assert view.effective.quota_period == "month"
    assert view.defaults.quota_period == "day"
    assert view.updated_by == "admin"
