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

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
import yaml
from conftest import ToolFriendlyFakeChatModel
from fred_core import OrganizationPermission
from fred_runtime.app.agent_app import (
    _build_chat_model_factory,
    _catalog_for_advertisement,
    _model_catalog_refresh_permission,
    _ModelCatalogRefreshRequest,
    _project_model_catalog_response,
)
from fred_runtime.app.config import AgentPodConfig
from fred_runtime.model_routing.catalog import (
    ModelCatalog,
    load_model_routing_policy_from_catalog,
)
from fred_runtime.model_routing.contracts import (
    ModelCapability,
    ModelSelectionRequest,
    TeamRoutingProfileDriftError,
)
from fred_runtime.model_routing.provider import RoutedChatModelFactory
from fred_runtime.model_routing.resolver import ModelRoutingResolver
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.models import AgentDefinition
from pydantic import ValidationError


def _catalog(**discovery: object) -> ModelCatalog:
    return ModelCatalog.model_validate(
        {
            "discovery": [
                {
                    "source_id": "gateway",
                    "base_url": "https://models.example/v1",
                    **discovery,
                }
            ],
        }
    )


def _transport(
    payload: object, *, status: int = 200, url: str = "https://models.example/v1/models"
) -> httpx.MockTransport:
    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url == url
        assert request.headers["Authorization"] == "Bearer test-secret"
        return httpx.Response(status, json=payload)

    return httpx.MockTransport(respond)


def _apim_catalog(**discovery: object) -> ModelCatalog:
    return ModelCatalog.model_validate(
        {
            "discovery": [
                {
                    "source_id": "apim",
                    "base_url": "https://api.example/ai-models/openai/v1",
                    "provider": "azure-apim",
                    "azure_apim_settings": {
                        "azure_tenant_id": "tenant",
                        "azure_ad_client_id": "client",
                        "azure_ad_client_scope": "api://models/.default",
                        "azure_apim_base_url": "https://api.example",
                        "azure_apim_resource_path": "/ai-models/openai",
                        "azure_openai_api_version": "2024-06-01",
                        "stream_usage": False,
                    },
                    **discovery,
                }
            ],
        }
    )


def test_azure_apim_discovery_uses_oauth_and_routable_provider(monkeypatch) -> None:
    from azure import identity

    monkeypatch.setenv("AZURE_AD_CLIENT_SECRET", "client-secret")
    monkeypatch.setenv("AZURE_APIM_SUBSCRIPTION_KEY", "subscription-secret")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    token_requests = []

    class Credential:
        def __init__(self, *, tenant_id, client_id, client_secret):
            assert (tenant_id, client_id, client_secret) == (
                "tenant",
                "client",
                "client-secret",
            )

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def get_token(self, scope):
            token_requests.append(scope)
            return SimpleNamespace(token="oauth-token")

    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://api.example/ai-models/openai/v1/models"
        assert request.headers["Authorization"] == "Bearer oauth-token"
        assert (
            request.headers["TrustNest-Apim-Subscription-Key"] == "subscription-secret"
        )
        return httpx.Response(200, json={"data": [{"id": "gpt-chat"}]})

    monkeypatch.setattr(identity, "ClientSecretCredential", Credential)
    resolved = _apim_catalog().resolve_discovery(transport=httpx.MockTransport(respond))
    profile = resolved.profiles[0]
    assert token_requests == ["api://models/.default"]
    assert profile.model.provider == "azure-apim"
    assert profile.model.name == "gpt-chat"
    assert profile.model.settings is not None
    assert profile.model.settings["azure_apim_resource_path"] == "/ai-models/openai"
    assert profile.model.settings["temperature"] is None
    assert "client-secret" not in str(profile.model.settings)
    assert "subscription-secret" not in str(profile.model.settings)
    from fred_core.model import azure_chat
    from fred_core.model import factory as model_factory

    model: dict[str, Any] = {}

    def build_model(**kwargs: Any) -> SimpleNamespace:
        model.update(kwargs)
        return SimpleNamespace(metadata=None)

    monkeypatch.setattr(azure_chat, "FredAzureChatOpenAI", build_model)
    model_factory.get_model(profile.model)
    assert (
        model["openai_api_base"]
        == "https://api.example/ai-models/openai/deployments/gpt-chat"
    )
    assert model["api_version"] == "2024-06-01"
    assert callable(model["azure_ad_token_provider"])
    assert (
        model["default_headers"]["TrustNest-Apim-Subscription-Key"]
        == "subscription-secret"
    )


@pytest.mark.asyncio
async def test_azure_apim_async_discovery_and_detail_use_oauth(monkeypatch) -> None:
    from azure.identity import aio

    monkeypatch.setenv("AZURE_AD_CLIENT_SECRET", "client-secret")
    monkeypatch.setenv("AZURE_APIM_SUBSCRIPTION_KEY", "subscription-secret")
    token_requests = []

    class Credential:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get_token(self, scope):
            token_requests.append(scope)
            return SimpleNamespace(token="oauth-token")

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.headers["Authorization"] == "Bearer oauth-token"
        assert (
            request.headers["TrustNest-Apim-Subscription-Key"] == "subscription-secret"
        )
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "gpt-chat"}]})
        assert request.url.path.endswith("/models/gpt-chat")
        return httpx.Response(200, json={"id": "gpt-chat", "context_length": 128000})

    monkeypatch.setattr(aio, "ClientSecretCredential", Credential)
    transport = httpx.MockTransport(respond)
    resolved = await _apim_catalog().resolve_discovery_async(transport=transport)
    detail = await resolved.fetch_discovered_model_detail(
        source_id="apim", model_id="gpt-chat", transport=transport
    )
    assert detail["context_length"] == 128000
    assert token_requests == ["api://models/.default"] * 2


def test_azure_apim_rejects_redirect_before_oauth(monkeypatch) -> None:
    from azure import identity

    monkeypatch.setenv("AZURE_AD_CLIENT_SECRET", "client-secret")
    monkeypatch.setenv("AZURE_APIM_SUBSCRIPTION_KEY", "subscription-secret")
    monkeypatch.setattr(
        identity,
        "ClientSecretCredential",
        lambda **_kwargs: pytest.fail("OAuth must not start for a rejected URL"),
    )
    for url in (
        "https://evil.example/ai-models/openai/v1/models",
        "https://api.example/other/v1/models",
        "https://api.example/ai-models/openai/%2e%2e/models",
    ):
        with pytest.raises(ValueError, match="outside the configured gateway"):
            _apim_catalog().resolve_discovery(models_url=url)


def test_azure_apim_allows_url_change_within_product(monkeypatch) -> None:
    from azure import identity

    monkeypatch.setenv("AZURE_AD_CLIENT_SECRET", "client-secret")
    monkeypatch.setenv("AZURE_APIM_SUBSCRIPTION_KEY", "subscription-secret")

    class Credential:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def get_token(self, _scope):
            return SimpleNamespace(token="oauth-token")

    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://api.example/ai-models/openai/v2/models"
        return httpx.Response(200, json={"data": [{"id": "gpt-chat"}]})

    monkeypatch.setattr(identity, "ClientSecretCredential", Credential)
    resolved = _apim_catalog().resolve_discovery(
        models_url="https://api.example/ai-models/openai/v2/models",
        transport=httpx.MockTransport(respond),
    )
    assert resolved.discovery_sources[0].base_url.endswith("/v2")
    assert resolved.profiles[0].model.settings is not None
    assert (
        resolved.profiles[0].model.settings["azure_apim_resource_path"]
        == "/ai-models/openai"
    )


def test_azure_apim_discovery_reuses_matching_manual_model_settings(
    monkeypatch,
) -> None:
    from fred_runtime.model_routing import catalog as catalog_module

    source = _apim_catalog().model_dump()["discovery"][0]
    settings = source["azure_apim_settings"] | {
        "use_responses_api": True,
        "reasoning": {"effort": "low"},
        "temperature": None,
    }
    catalog = ModelCatalog.model_validate(
        {
            "discovery": [source],
            "profiles": [
                {
                    "profile_id": "chat.apim.astra",
                    "capability": "chat",
                    "model": {
                        "provider": "azure-apim",
                        "name": "gpt-6-astra",
                        "settings": settings,
                    },
                }
            ],
        }
    )
    monkeypatch.setattr(
        catalog_module,
        "_discovery_headers",
        lambda _source: {"Authorization": "Bearer local-test"},
    )
    resolved = catalog.resolve_discovery(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json={"data": [{"id": "gpt-6-astra"}]})
        )
    )
    discovered = next(
        profile
        for profile in resolved.profiles
        if profile.profile_id in resolved.discovered_profile_ids
    )
    assert discovered.model.settings is not None
    assert discovered.model.settings["use_responses_api"] is True
    assert discovered.model.settings["reasoning"] == {"effort": "low"}
    assert discovered.model.settings["azure_apim_resource_path"] == "/ai-models/openai"


def test_azure_apim_requires_credentials_and_rejects_extra_fields(monkeypatch) -> None:
    monkeypatch.delenv("AZURE_AD_CLIENT_SECRET", raising=False)
    monkeypatch.delenv("AZURE_APIM_SUBSCRIPTION_KEY", raising=False)
    with pytest.raises(ValueError, match="credentials are unavailable"):
        _apim_catalog().resolve_discovery()
    settings = _apim_catalog().discovery_sources[0].azure_apim_settings
    assert settings is not None
    with pytest.raises(ValidationError):
        _apim_catalog(
            azure_apim_settings={
                **settings.model_dump(),
                "unexpected_option": "placeholder",
            },
        )


def test_azure_apim_token_failure_is_redacted(monkeypatch) -> None:
    from azure import identity

    monkeypatch.setenv("AZURE_AD_CLIENT_SECRET", "client-secret")
    monkeypatch.setenv("AZURE_APIM_SUBSCRIPTION_KEY", "subscription-secret")

    class Credential:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def get_token(self, _scope):
            raise RuntimeError("client-secret subscription-secret")

    monkeypatch.setattr(identity, "ClientSecretCredential", Credential)
    with pytest.raises(ValueError, match="token acquisition failed") as exc:
        _apim_catalog().resolve_discovery()
    assert "client-secret" not in str(exc.value)
    assert "subscription-secret" not in str(exc.value)


@pytest.mark.parametrize(
    "changes",
    [
        {"provider": "azure-apim", "azure_apim_settings": None},
        {"base_url": "https://elsewhere.example/ai-models/openai/v1"},
        {"base_url": "https://api.example/ai-models/openai/%2e%2e/v1"},
    ],
)
def test_azure_apim_rejects_invalid_source(changes) -> None:
    with pytest.raises(ValidationError):
        _apim_catalog(**changes)


def test_refresh_permission_requires_platform_admin_for_new_endpoint() -> None:
    approved = "https://models.example/v1/models"
    assert (
        _model_catalog_refresh_permission(
            _ModelCatalogRefreshRequest(models_url=approved), approved
        )
        == OrganizationPermission.CAN_MANAGE_CAPABILITIES
    )
    assert (
        _model_catalog_refresh_permission(
            _ModelCatalogRefreshRequest(
                models_url="https://attacker.example/v1/models"
            ),
            approved,
        )
        == OrganizationPermission.CAN_MANAGE_PLATFORM
    )
    assert (
        _model_catalog_refresh_permission(
            _ModelCatalogRefreshRequest(models_url=approved), None
        )
        == OrganizationPermission.CAN_MANAGE_PLATFORM
    )


def _multi_source_catalog() -> ModelCatalog:
    return ModelCatalog.model_validate(
        {
            "discovery": [
                {"source_id": "east", "base_url": "https://east.example/v1"},
                {"source_id": "west", "base_url": "https://west.example/v1"},
            ]
        }
    )


def test_multiple_sources_keep_distinct_model_identities(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"data": [{"id": "shared-chat"}]})

    catalog = _multi_source_catalog().resolve_discovery(
        transport=httpx.MockTransport(respond)
    )
    assert len(catalog.profiles) == 2
    assert len({profile.profile_id for profile in catalog.profiles}) == 2
    assert len({profile.capability_id for profile in catalog.profiles}) == 2
    response = _project_model_catalog_response(catalog)
    assert {source.source_id for source in response.discovery_sources} == {
        "east",
        "west",
    }
    assert all(
        len(source.discovered_model_ids) == 1 for source in response.discovery_sources
    )


@pytest.mark.asyncio
async def test_refresh_one_source_preserves_other_source_inventory(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_multi_source_catalog().model_dump(mode="json")))

    def initial_response(request: httpx.Request) -> httpx.Response:
        model_id = "east-chat" if request.url.host == "east.example" else "west-chat"
        return httpx.Response(200, json={"data": [{"id": model_id}]})

    initial = _multi_source_catalog().resolve_discovery(
        transport=httpx.MockTransport(initial_response)
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    refreshed = await factory.refresh_catalog(
        str(path),
        source_id="east",
        models_url="https://new-east.example/v1/models",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200, json={"data": [{"id": "new-east-chat"}]}
            )
        ),
    )
    assert {profile.model.name for profile in refreshed.profiles} == {
        "new-east-chat",
        "west-chat",
    }
    east = refreshed.discovery_source("east")
    west = refreshed.discovery_source("west")
    assert east is not None and east.base_url == "https://new-east.example/v1"
    assert west is not None and west.base_url == "https://west.example/v1"


@pytest.mark.asyncio
async def test_source_revision_does_not_fence_another_source(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_multi_source_catalog().model_dump(mode="json")))
    initial = _multi_source_catalog().resolve_discovery(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200, json={"data": [{"id": f"{request.url.host}-old"}]}
            )
        )
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    await factory.refresh_catalog(
        str(path),
        source_id="west",
        models_url="https://new-west.example/v1/models",
        revision=5,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "west-new"}]})
        ),
    )
    await factory.refresh_catalog(
        str(path),
        source_id="west",
        models_url="https://new-west.example/v1/models",
        revision=6,
    )
    await factory.refresh_catalog(
        str(path),
        source_id="west",
        models_url="https://stale-west.example/v1/models",
        revision=5,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "stale-west"}]})
        ),
    )
    await factory.refresh_catalog(
        str(path),
        source_id="east",
        models_url="https://new-east.example/v1/models",
        revision=1,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "east-new"}]})
        ),
    )
    assert factory.active_revision_for("east") == 1
    assert factory.active_revision_for("west") == 6
    active = factory.catalog
    assert active is not None
    assert {profile.model.name for profile in active.profiles} == {
        "east-new",
        "west-new",
    }


@pytest.mark.asyncio
async def test_rollback_one_source_preserves_other_source_update(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_multi_source_catalog().model_dump(mode="json")))
    initial = _multi_source_catalog().resolve_discovery(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200, json={"data": [{"id": f"{request.url.host}-old"}]}
            )
        )
    )
    candidate = initial.resolve_discovery(
        source_id="east",
        models_url="https://new-east.example/v1/models",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "east-new"}]})
        ),
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    factory._prepared["east-token"] = (
        ModelRoutingResolver(candidate.to_policy()),
        candidate,
        "east",
    )
    await factory.activate_prepared_catalog("east-token", revision=1)
    await factory.refresh_catalog(
        str(path),
        source_id="west",
        models_url="https://new-west.example/v1/models",
        revision=5,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "west-new"}]})
        ),
    )
    rolled_back = await factory.rollback_prepared_catalog("east-token")
    assert {profile.model.name for profile in rolled_back.profiles} == {
        "east.example-old",
        "west-new",
    }
    assert factory.active_revision_for("east") == 0
    assert factory.active_revision_for("west") == 5


@pytest.mark.asyncio
async def test_delegated_token_cannot_restore_a_replaced_source_url(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_multi_source_catalog().model_dump(mode="json")))
    initial = _multi_source_catalog().resolve_discovery(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "chat-a"}]})
        )
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    old_candidate = initial.resolve_discovery(
        source_id="east",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "chat-new"}]})
        ),
    )
    factory._prepared["old-token"] = (
        ModelRoutingResolver(old_candidate.to_policy()),
        old_candidate,
        "east",
    )
    await factory.refresh_catalog(
        str(path),
        source_id="east",
        models_url="https://new-east.example/v1/models",
        revision=1,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "chat-b"}]})
        ),
    )
    with pytest.raises(ValueError, match="changes the active discovery URL"):
        await factory.activate_prepared_catalog(
            "old-token", revision=2, allow_url_change=False
        )
    assert factory.active_revision_for("east") == 1
    assert factory.catalog is not None
    active_east = factory.catalog.discovery_source("east")
    assert active_east is not None
    assert active_east.base_url == "https://new-east.example/v1"

    factory._prepared["new-token"] = (
        ModelRoutingResolver(old_candidate.to_policy()),
        old_candidate,
        "east",
    )
    await factory.activate_prepared_catalog("new-token", revision=2)
    with pytest.raises(ValueError, match="changes the active discovery URL"):
        await factory.rollback_prepared_catalog("new-token", allow_url_change=False)
    assert factory.active_revision_for("east") == 2


@pytest.mark.asyncio
async def test_delegated_direct_refresh_cannot_publish_after_url_change(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_multi_source_catalog().model_dump(mode="json")))
    initial = _multi_source_catalog().resolve_discovery(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "chat-a"}]})
        )
    )
    old_candidate = initial.resolve_discovery(
        source_id="east",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "chat-old"}]})
        ),
    )
    new_candidate = initial.resolve_discovery(
        source_id="east",
        models_url="https://new-east.example/v1/models",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "chat-new"}]})
        ),
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    started = asyncio.Event()
    release = asyncio.Event()

    async def delayed_discovery(*args, models_url: str, **kwargs) -> ModelCatalog:
        if models_url == "https://new-east.example/v1/models":
            return new_candidate
        started.set()
        await release.wait()
        return old_candidate

    monkeypatch.setattr(ModelCatalog, "resolve_discovery_async", delayed_discovery)
    refresh = asyncio.create_task(
        factory.refresh_catalog(
            str(path),
            source_id="east",
            models_url="https://east.example/v1/models",
            force=True,
            allow_url_change=False,
        )
    )
    await started.wait()
    await factory.refresh_catalog(
        str(path),
        source_id="east",
        models_url="https://new-east.example/v1/models",
        revision=1,
        force=True,
    )
    release.set()
    with pytest.raises(ValueError, match="changed during refresh"):
        await asyncio.gather(refresh)
    assert factory.catalog is not None
    active_east = factory.catalog.discovery_source("east")
    assert active_east is not None
    assert active_east.base_url == "https://new-east.example/v1"


@pytest.mark.asyncio
async def test_failed_source_backoffs_are_independent(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_multi_source_catalog().model_dump(mode="json")))
    initial = _multi_source_catalog().resolve_discovery(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200, json={"data": [{"id": f"{request.url.host}-old"}]}
            )
        )
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    requests: list[httpx.Request] = []

    def fail(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(503)

    for source_id in ("east", "west"):
        with pytest.raises(ValueError, match="HTTP 503"):
            await factory.refresh_catalog(
                str(path),
                source_id=source_id,
                models_url=f"https://new-{source_id}.example/v1/models",
                transport=httpx.MockTransport(fail),
            )
    for source_id in ("east", "west"):
        await factory.refresh_catalog(
            str(path),
            source_id=source_id,
            models_url=f"https://new-{source_id}.example/v1/models",
            transport=httpx.MockTransport(fail),
        )
    assert len(requests) == 2


@pytest.mark.asyncio
async def test_model_detail_is_fetched_only_for_a_discovered_model(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    requests: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(str(request.url))
        return httpx.Response(200, json={"id": "chat-a", "max_context_length": 131072})

    detail = await catalog.fetch_discovered_model_detail(
        source_id="gateway",
        model_id="chat-a",
        transport=httpx.MockTransport(respond),
    )
    assert detail["max_context_length"] == 131072
    assert requests == ["https://models.example/v1/models/chat-a"]
    with pytest.raises(ValueError, match="Unknown discovered model"):
        await catalog.fetch_discovered_model_detail(
            source_id="gateway",
            model_id="not-listed",
            transport=httpx.MockTransport(respond),
        )
    assert len(requests) == 1


def test_discovery_only_catalog_has_stable_routable_profiles(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = _catalog()
    first = catalog.resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}, {"id": "chat-b"}]})
    )
    reordered = catalog.resolve_discovery(
        transport=_transport({"data": [{"id": "chat-b"}, {"id": "chat-a"}]})
    )

    assert {p.profile_id for p in first.profiles} == {
        p.profile_id for p in reordered.profiles
    }
    assert {p.capability_id for p in first.profiles} == {
        p.capability_id for p in reordered.profiles
    }
    settings = first.to_policy().profiles[0].model.settings
    assert settings is not None
    assert settings["base_url"] == ("https://models.example/v1")
    assert first.default_profile_by_capability == {}
    assert all(not p.supports_thinking for p in first.profiles)


def test_discovered_reasoning_replay_does_not_follow_a_changed_url(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = _catalog(replay_mistral_thinking=True)
    response = {"data": [{"id": "mistral"}]}
    gateway_url = "https://vllm.example/v1/models"
    gateway_transport = _transport(response, url=gateway_url)

    native = catalog.resolve_discovery(transport=_transport(response))
    gateway = native.resolve_discovery(
        models_url=gateway_url, transport=gateway_transport
    )

    assert native.profiles[0].replay_mistral_thinking
    assert not gateway.profiles[0].replay_mistral_thinking
    assert (
        not gateway.resolve_discovery(transport=gateway_transport)
        .profiles[0]
        .replay_mistral_thinking
    )


def test_catalog_projection_uses_resolved_discovery_provenance(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = ModelCatalog.model_validate(
        {
            "discovery": [
                {"source_id": "gateway", "base_url": "https://models.example/v1"}
            ],
            "profiles": [
                {
                    "profile_id": "discovered.chat.gateway.pinned",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "pinned"},
                }
            ],
        }
    )
    resolved = catalog.resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )

    assert len(resolved.discovered_profile_ids) == 1
    assert resolved.discovered_profile_ids[0] != "discovered.chat.gateway.pinned"
    assert _project_model_catalog_response(resolved).discovered_model_ids == [
        resolved.profiles[1].capability_id
    ]


def test_discovery_endpoint_overrides_common_openai_base(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = _catalog().model_copy(
        update={
            "common_model_settings": {"openai_api_base": "https://other.example/v1"}
        }
    )
    resolved = catalog.resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    settings = resolved.to_policy().profiles[0].model.settings
    assert settings is not None
    assert settings["base_url"] == "https://models.example/v1"
    assert "openai_api_base" not in settings


def test_static_profiles_remain_routable_when_discovered_inventory_changes(
    monkeypatch,
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = ModelCatalog.model_validate(
        {
            "default_profile_by_capability": {"chat": "chat.static"},
            "profiles": [
                {
                    "profile_id": "chat.static",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "static-chat"},
                }
            ],
            "discovery": [
                {"source_id": "gateway", "base_url": "https://models.example/v1"}
            ],
        }
    )
    first = catalog.resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    later = catalog.resolve_discovery(
        transport=_transport({"data": []}), allow_missing_default=True
    )
    assert {profile.model.name for profile in first.profiles} == {
        "static-chat",
        "chat-a",
    }
    assert [profile.model.name for profile in later.profiles] == ["static-chat"]
    assert later.default_profile_by_capability[ModelCapability.CHAT] == "chat.static"


def test_optional_metadata_and_allowlist(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    resolved = _catalog(include_model_ids=["chat-a"]).resolve_discovery(
        transport=_transport(
            {
                "data": [
                    {
                        "id": "chat-a",
                        "name": "Chat A",
                        "max_model_len": 32768,
                        "max_input_tokens": 30000,
                        "max_output_tokens": 2048,
                    },
                    {"id": "embedding-b"},
                ]
            }
        )
    )
    assert len(resolved.profiles) == 1
    assert resolved.profiles[0].model_display_name == "Chat A"
    assert resolved.profiles[0].context_window_tokens == 32768
    assert resolved.profiles[0].max_input_tokens == 30000
    assert resolved.profiles[0].max_output_tokens == 2048


def test_chat_capability_filters_only_when_advertised(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    resolved = _catalog().resolve_discovery(
        transport=_transport(
            {
                "data": [
                    {
                        "id": "chat-a",
                        "capabilities": {"completion_chat": True},
                        "max_context_length": 131072,
                    },
                    {"id": "embedding-b", "capabilities": {"completion_chat": False}},
                    {"id": "unknown-c"},
                ]
            }
        )
    )
    assert [profile.model.name for profile in resolved.profiles] == [
        "chat-a",
        "unknown-c",
    ]
    assert resolved.profiles[0].context_window_tokens == 131072
    assert resolved.verified_chat_profile_ids == (resolved.profiles[0].profile_id,)


def test_refresh_accepts_confirmed_empty_inventory(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    resolved = _catalog().resolve_discovery(
        transport=_transport({"data": []}), allow_missing_default=True
    )
    assert resolved.profiles == ()
    assert resolved.default_profile_by_capability == {}
    assert resolved.to_policy().profiles == ()


@pytest.mark.asyncio
async def test_live_refresh_replaces_verified_catalog_and_keeps_it_on_failure(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_catalog().model_dump(mode="json")))
    initial = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    second = await factory.refresh_catalog(
        str(path),
        force=True,
        transport=_transport({"data": [{"id": "chat-b"}]}),
    )
    assert {profile.model.name for profile in second.profiles} == {"chat-b"}
    assert factory.catalog is second
    with pytest.raises(ValueError, match="HTTP 503"):
        await factory.refresh_catalog(
            str(path), force=True, transport=_transport({}, status=503)
        )
    assert factory.catalog is second


@pytest.mark.asyncio
async def test_concurrent_turns_share_one_discovery_refresh(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_catalog().model_dump(mode="json")))
    initial = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    calls = 0

    async def respond(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.01)
        return httpx.Response(200, json={"data": [{"id": "chat-b"}]})

    results = await asyncio.gather(
        *(
            factory.refresh_catalog(
                str(path),
                models_url="https://other.example/v1/models",
                transport=httpx.MockTransport(respond),
            )
            for _ in range(20)
        )
    )
    assert calls == 1
    assert all(result is factory.catalog for result in results)


@pytest.mark.asyncio
async def test_cancelled_turn_does_not_cancel_shared_refresh(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_catalog().model_dump(mode="json")))
    initial = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    started = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def respond(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        started.set()
        await release.wait()
        return httpx.Response(200, json={"data": [{"id": "chat-b"}]})

    transport = httpx.MockTransport(respond)
    first = asyncio.create_task(
        factory.refresh_catalog(
            str(path),
            models_url="https://other.example/v1/models",
            revision=1,
            transport=transport,
        )
    )
    await started.wait()
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.gather(first)
    second = asyncio.create_task(
        factory.refresh_catalog(
            str(path),
            models_url="https://other.example/v1/models",
            revision=1,
            transport=transport,
        )
    )
    release.set()
    assert {profile.model.name for profile in (await second).profiles} == {"chat-b"}
    assert calls == 1


@pytest.mark.asyncio
async def test_older_turn_cannot_replace_newer_admin_catalog(
    monkeypatch, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(yaml.safe_dump(_catalog().model_dump(mode="json")))
    initial = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(initial.to_policy()), catalog=initial
    )
    started = asyncio.Event()
    release = asyncio.Event()

    async def old_response(request: httpx.Request) -> httpx.Response:
        started.set()
        await release.wait()
        return httpx.Response(200, json={"data": [{"id": "chat-old"}]})

    old = asyncio.create_task(
        factory.refresh_catalog(
            str(path),
            models_url="https://old.example/v1/models",
            revision=1,
            transport=httpx.MockTransport(old_response),
        )
    )
    await started.wait()
    newer = await factory.refresh_catalog(
        str(path),
        models_url="https://new.example/v1/models",
        revision=2,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"data": [{"id": "chat-new"}]})
        ),
    )
    release.set()
    assert await old is newer
    assert factory.catalog is newer
    assert {profile.model.name for profile in newer.profiles} == {"chat-new"}


def test_models_url_override_changes_inference_base(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")

    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://other.example/v1/models"
        return httpx.Response(200, json={"data": [{"id": "chat-a"}]})

    resolved = _catalog().resolve_discovery(
        models_url="https://other.example/v1/models",
        transport=httpx.MockTransport(respond),
    )
    assert resolved.profiles[0].model.settings == {
        "base_url": "https://other.example/v1"
    }


def test_allowlist_ignores_invalid_or_duplicate_excluded_entries(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    resolved = _catalog(include_model_ids=["chat-a"]).resolve_discovery(
        transport=_transport(
            {
                "data": [
                    {"id": "chat-a"},
                    {"id": "embedding-b"},
                    {"id": "embedding-b"},
                    {"id": []},
                    {},
                ]
            }
        )
    )
    assert [profile.model.name for profile in resolved.profiles] == ["chat-a"]


@pytest.mark.parametrize(
    "payload,message",
    [
        ({"other": []}, "no data list"),
        ({"data": []}, "no complete selected inventory"),
        ({"data": [{"id": "chat-a"}, {"id": "chat-a"}]}, "duplicate"),
        ({"data": [{"id": " "}]}, "invalid model id"),
        ({"data": [{"id": " chat-a"}]}, "invalid model id"),
        ({"data": [{"id": "x" * 257}]}, "invalid model id"),
        ({"data": [{"id": "chat-a\n"}]}, "invalid model id"),
    ],
)
def test_invalid_inventory_fails(monkeypatch, payload, message) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    with pytest.raises(ValueError, match=message):
        _catalog().resolve_discovery(transport=_transport(payload))


def test_http_failure_is_sanitized(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    with pytest.raises(ValueError, match="source 'gateway' failed: HTTP 503") as error:
        _catalog().resolve_discovery(transport=_transport({}, status=503))
    assert "test-secret" not in str(error.value)


def test_timeout_and_oversized_response_fail_without_leaking_credentials(
    monkeypatch,
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")

    def timeout(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("test-secret")

    with pytest.raises(ValueError, match="ReadTimeout") as timeout_error:
        _catalog().resolve_discovery(transport=httpx.MockTransport(timeout))
    assert "test-secret" not in str(timeout_error.value)

    oversized = httpx.MockTransport(
        lambda _request: httpx.Response(200, content=b"x" * 1_048_577)
    )
    with pytest.raises(ValueError, match="exceeds 1 MiB"):
        _catalog().resolve_discovery(transport=oversized)


def test_static_catalog_never_fetches() -> None:
    catalog = ModelCatalog()
    assert catalog.resolve_discovery() is catalog


def test_pod_builder_advertises_its_routing_snapshot(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(
        yaml.safe_dump(_catalog().model_dump(mode="json")), encoding="utf-8"
    )
    resolved = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    monkeypatch.setattr(
        ModelCatalog, "resolve_discovery", lambda self, **kwargs: resolved
    )
    config = AgentPodConfig.model_construct()
    config.set_models_catalog_path(str(path))

    factory = _build_chat_model_factory(config)
    assert isinstance(factory, RoutedChatModelFactory)
    snapshot = factory.catalog
    assert snapshot is resolved
    assert snapshot is not None
    assert _catalog_for_advertisement(str(path), snapshot) is resolved
    projected = _project_model_catalog_response(snapshot)
    assert [item.name for item in projected.models] == ["chat-a"]
    assert (
        projected.default_chat_profile_id
        == snapshot.default_profile_by_capability.get(ModelCapability.CHAT)
    )
    assert factory.with_provider(factory._provider).catalog is resolved


def test_pod_can_boot_before_saved_discovery_url_is_applied(
    monkeypatch, tmp_path
) -> None:
    path = tmp_path / "models_catalog.yaml"
    path.write_text(
        yaml.safe_dump(_catalog().model_dump(mode="json")), encoding="utf-8"
    )
    monkeypatch.setattr(
        ModelCatalog,
        "resolve_discovery",
        lambda self, **kwargs: (_ for _ in ()).throw(ValueError("unavailable")),
    )
    config = AgentPodConfig.model_construct()
    config.set_models_catalog_path(str(path))
    factory = _build_chat_model_factory(config)
    assert isinstance(factory, RoutedChatModelFactory)
    assert factory.catalog is not None
    assert factory.catalog.discovery is not None
    assert factory.catalog.profiles == ()


def test_policy_loader_resolves_a_discovery_catalog(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    path = tmp_path / "models_catalog.yaml"
    path.write_text(
        yaml.safe_dump(_catalog().model_dump(mode="json")), encoding="utf-8"
    )
    resolved = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    monkeypatch.setattr(ModelCatalog, "resolve_discovery", lambda self: resolved)
    assert (
        load_model_routing_policy_from_catalog(path).profiles[0].model.name == "chat-a"
    )


def test_static_catalog_advertisement_still_reads_the_file(tmp_path) -> None:
    path = tmp_path / "models_catalog.yaml"
    path.write_text("version: v1\nprofiles: []\n", encoding="utf-8")
    assert _catalog_for_advertisement(str(path), None).profiles == ()
    path.write_text(
        "version: v1\nprofiles: []\ncommon_model_settings: {temperature: 0.5}\n",
        encoding="utf-8",
    )
    assert _catalog_for_advertisement(str(path), None).common_model_settings == {
        "temperature": 0.5
    }


@pytest.mark.parametrize(
    "base_url",
    [
        "file:///tmp/models",
        "https://user@models.example/v1",
        "https://models.example/v1?q=x",
        "https://models.example/v1?",
        "https://models.example/v1#",
        "https://models.example/v1\n",
    ],
)
def test_discovery_url_rejects_non_endpoint_forms(base_url) -> None:
    with pytest.raises(ValidationError):
        _catalog(base_url=base_url)


@pytest.mark.parametrize(
    "discovery",
    [
        {"source_id": "gateway", "base_url": "https://models.example/v1"},
        [],
        [
            {"source_id": "gateway", "base_url": "https://models.example/v1"},
            {"source_id": "gateway", "base_url": "https://other.example/v1"},
        ],
    ],
)
def test_discovery_requires_nonempty_list_with_unique_sources(discovery) -> None:
    with pytest.raises(ValidationError):
        ModelCatalog.model_validate({"discovery": discovery})


def test_legacy_plural_discoveries_is_rejected() -> None:
    with pytest.raises(ValidationError):
        ModelCatalog.model_validate(
            {
                "discoveries": [
                    {"source_id": "gateway", "base_url": "https://models.example/v1"}
                ]
            }
        )


def test_one_source_list_round_trips() -> None:
    catalog = _catalog()
    assert len(catalog.discovery_sources) == 1
    assert len(catalog.model_dump(mode="json")["discovery"]) == 1
    assert ModelCatalog.model_validate(catalog.model_dump(mode="json")) == catalog


def test_existing_catalog_default_stays_routable_without_discovery() -> None:
    catalog = ModelCatalog.model_validate(
        {
            "default_profile_by_capability": {"chat": "chat.manual"},
            "profiles": [
                {
                    "profile_id": "chat.manual",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "manual"},
                }
            ],
        }
    )
    assert catalog.discovery_sources == ()
    assert (
        catalog.to_policy().default_profile_by_capability[ModelCapability.CHAT]
        == "chat.manual"
    )


def test_single_manual_chat_profile_becomes_effective_default() -> None:
    catalog = ModelCatalog.model_validate(
        {
            "profiles": [
                {
                    "profile_id": "chat.manual",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "manual"},
                },
                {
                    "profile_id": "embedding.manual",
                    "capability": "embedding",
                    "model": {"provider": "openai", "name": "embedding"},
                },
            ]
        }
    )
    assert catalog.default_profile_by_capability == {}
    policy = catalog.to_policy()
    assert policy.default_profile_by_capability[ModelCapability.CHAT] == "chat.manual"
    selection = ModelRoutingResolver(policy).resolve(
        ModelSelectionRequest(capability=ModelCapability.CHAT)
    )
    assert selection.profile_id == "chat.manual"


def test_multiple_manual_chat_profiles_still_need_a_default() -> None:
    profiles = [
        {
            "profile_id": f"chat.{name}",
            "capability": "chat",
            "model": {"provider": "openai", "name": name},
        }
        for name in ("first", "second")
    ]
    catalog = ModelCatalog.model_validate({"profiles": profiles})
    assert ModelCapability.CHAT not in catalog.to_policy().default_profile_by_capability
    with pytest.raises(ValueError, match="No default profile"):
        ModelRoutingResolver(catalog.to_policy()).resolve(
            ModelSelectionRequest(capability=ModelCapability.CHAT)
        )

    explicit = ModelCatalog.model_validate(
        {
            "profiles": profiles,
            "default_profile_by_capability": {"chat": "chat.second"},
        }
    )
    assert (
        explicit.to_policy().default_profile_by_capability[ModelCapability.CHAT]
        == "chat.second"
    )


def test_discovered_profiles_do_not_change_the_single_manual_default(
    monkeypatch,
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = ModelCatalog.model_validate(
        {
            "profiles": [
                {
                    "profile_id": "chat.manual",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "manual"},
                }
            ],
            "discovery": [
                {"source_id": "gateway", "base_url": "https://models.example/v1"}
            ],
        }
    ).resolve_discovery(transport=_transport({"data": [{"id": "new-chat"}]}))
    assert len(catalog.profiles) == 2
    assert (
        catalog.to_policy().default_profile_by_capability[ModelCapability.CHAT]
        == "chat.manual"
    )
    assert (
        _project_model_catalog_response(catalog).default_chat_profile_id
        == "chat.manual"
    )

    discovery_only = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "new-chat"}]})
    )
    assert ModelCapability.CHAT not in (
        discovery_only.to_policy().default_profile_by_capability
    )
    assert (
        _project_model_catalog_response(discovery_only).default_chat_profile_id is None
    )


def test_discovered_profile_cannot_be_pod_default(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    resolved = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    invalid = resolved.model_copy(
        update={
            "default_profile_by_capability": {
                ModelCapability.CHAT: resolved.profiles[0].profile_id
            }
        }
    )
    with pytest.raises(ValueError, match="manual profile"):
        invalid.to_policy()


def test_discovery_config_rejects_invalid_model_ids() -> None:
    with pytest.raises(ValidationError, match="include_model_ids"):
        _catalog(include_model_ids=["chat-a", "chat-a"])


def test_discovered_model_uses_existing_grant_and_drift_gates(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    catalog = _catalog().resolve_discovery(
        transport=_transport({"data": [{"id": "chat-a"}]})
    )
    profile = catalog.profiles[0]

    class Provider:
        def build_model(self, model_config, *, capability):
            return ToolFriendlyFakeChatModel(responses=[])

    def binding(usable_ids, selected_profile=None):
        return BoundRuntimeContext(
            runtime_context=RuntimeContext(
                team_id="team-a",
                user_id="user-a",
                chat_default_profile_id=selected_profile,
            ),
            portable_context=PortableContext(
                request_id="request-a",
                correlation_id="request-a",
                actor="user-a",
                tenant="default",
                environment=PortableEnvironment.DEV,
                team_id="team-a",
                user_id="user-a",
            ),
            usable_model_ids=usable_ids,
        )

    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(catalog.to_policy()), provider=Provider()
    )
    definition = cast(AgentDefinition, SimpleNamespace(agent_id="agent-a"))
    with pytest.raises(ValueError, match="No default profile"):
        factory.build_for_chat(definition=definition, binding=binding(()))
    model, selection = factory.build_for_chat(
        definition=definition,
        binding=binding((profile.capability_id,), selected_profile=profile.profile_id),
    )
    assert model is not None
    assert selection.profile_id == profile.profile_id
    with pytest.raises(TeamRoutingProfileDriftError):
        factory.build_for_chat(
            definition=definition,
            binding=binding(
                (profile.capability_id,),
                selected_profile="discovered.chat.gateway.removed",
            ),
        )


def test_confirmed_removed_team_default_uses_pod_manual_fallback(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    base = ModelCatalog.model_validate(
        {
            "discovery": [
                {"source_id": "gateway", "base_url": "https://models.example/v1"}
            ],
            "default_profile_by_capability": {"chat": "chat.manual"},
            "profiles": [
                {
                    "profile_id": "chat.manual",
                    "capability": "chat",
                    "model": {
                        "provider": "openai",
                        "name": "tested-chat",
                        "settings": {"base_url": "https://manual.example/v1"},
                    },
                }
            ],
        }
    )
    before = base.resolve_discovery(transport=_transport({"data": [{"id": "chat-a"}]}))
    after = base.resolve_discovery(transport=_transport({"data": [{"id": "chat-b"}]}))
    removed = next(
        p for p in before.profiles if p.profile_id.startswith("discovered.chat.")
    )

    class Provider:
        def build_model(self, model_config, *, capability):
            assert model_config.name == "tested-chat"
            return ToolFriendlyFakeChatModel(responses=[])

    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(after.to_policy()),
        provider=Provider(),
        catalog=after,
    )
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(
            team_id="team-a",
            user_id="user-a",
            chat_default_profile_id=removed.profile_id,
        ),
        portable_context=PortableContext(
            request_id="request-a",
            correlation_id="request-a",
            actor="user-a",
            tenant="default",
            environment=PortableEnvironment.DEV,
            team_id="team-a",
            user_id="user-a",
        ),
        usable_model_ids=(removed.capability_id,),
        confirmed_removed_chat_profiles={removed.profile_id: removed.capability_id},
    )
    definition = cast(AgentDefinition, SimpleNamespace(agent_id="agent-a"))
    _, selection = factory.build_for_chat(definition=definition, binding=binding)
    assert selection.source.value == "pod_fallback"
    assert selection.profile_id == "chat.manual"

    cached_factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(before.to_policy()),
        provider=Provider(),
        catalog=before,
    )
    _, cached_selection = cached_factory.build_for_chat(
        definition=definition,
        binding=binding.model_copy(
            update={
                "runtime_context": binding.runtime_context.model_copy(
                    update={"chat_profile_id": removed.profile_id}
                )
            }
        ),
    )
    assert cached_selection.source.value == "pod_fallback"

    overridden_catalog = before.model_copy(
        update={"agent_profile_overrides": {"agent-a": removed.profile_id}}
    )
    overridden_factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(overridden_catalog.to_policy()),
        provider=Provider(),
        catalog=overridden_catalog,
    )
    _, overridden_selection = overridden_factory.build_for_chat(
        definition=definition, binding=binding
    )
    assert overridden_selection.profile_id == "chat.manual"
    assert overridden_selection.source.value == "pod_fallback"

    with pytest.raises(TeamRoutingProfileDriftError):
        factory.build_for_chat(
            definition=definition,
            binding=binding.model_copy(update={"confirmed_removed_chat_profiles": {}}),
        )

    _, overridden = factory.build_for_chat(
        definition=definition,
        binding=binding.model_copy(
            update={"pod_chat_fallback_profile_id": "chat.manual"}
        ),
    )
    assert overridden.profile_id == "chat.manual"

    _, invalid_override = factory.build_for_chat(
        definition=definition,
        binding=binding.model_copy(
            update={"pod_chat_fallback_profile_id": "chat.missing"}
        ),
    )
    assert invalid_override.profile_id == "chat.manual"


def test_discovery_refresh_accepts_a_disappeared_agent_override(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-secret")
    base = ModelCatalog.model_validate(
        {
            "discovery": [
                {"source_id": "gateway", "base_url": "https://models.example/v1"}
            ],
            "profiles": [
                {
                    "profile_id": "chat.manual",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "manual"},
                }
            ],
        }
    )
    before = base.resolve_discovery(transport=_transport({"data": [{"id": "chat-a"}]}))
    removed_id = next(
        profile.profile_id
        for profile in before.profiles
        if profile.profile_id.startswith("discovered.chat.")
    )
    with_override = before.model_copy(
        update={"agent_profile_overrides": {"agent-a": removed_id}}
    )
    after = with_override.resolve_discovery(
        transport=_transport({"data": [{"id": "chat-b"}]})
    )
    resolver = ModelRoutingResolver(after.to_policy())
    assert resolver.agent_overrides_for(ModelCapability.CHAT) == {"agent-a": removed_id}
    assert removed_id not in {profile.profile_id for profile in after.profiles}


def test_admin_pod_default_replaces_yaml_only_at_default_level() -> None:
    catalog = ModelCatalog.model_validate(
        {
            "default_profile_by_capability": {"chat": "chat.yaml"},
            "profiles": [
                {
                    "profile_id": "chat.yaml",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "yaml-model"},
                },
                {
                    "profile_id": "chat.admin",
                    "capability": "chat",
                    "model": {"provider": "openai", "name": "admin-model"},
                },
            ],
        }
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(catalog.to_policy()), catalog=catalog
    )
    definition = cast(AgentDefinition, SimpleNamespace(agent_id="agent-a"))
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(team_id="team-a", user_id="user-a"),
        portable_context=PortableContext(
            request_id="request-a",
            correlation_id="request-a",
            actor="user-a",
            tenant="default",
            environment=PortableEnvironment.DEV,
            team_id="team-a",
            user_id="user-a",
        ),
        pod_chat_default_profile_id="chat.admin",
    )
    assert (
        factory.select(
            definition=definition, binding=binding, capability=ModelCapability.CHAT
        ).profile_id
        == "chat.admin"
    )
    assert (
        factory.select(
            definition=definition,
            binding=binding.model_copy(
                update={"pod_chat_default_profile_id": "chat.removed"}
            ),
            capability=ModelCapability.CHAT,
        ).profile_id
        == "chat.yaml"
    )
    removed_default = factory.select(
        definition=definition,
        binding=binding.model_copy(
            update={
                "pod_chat_default_profile_id": "chat.removed",
                "pod_chat_fallback_profile_id": "chat.admin",
                "confirmed_removed_chat_profiles": {
                    "chat.removed": "model__openai__removed"
                },
            }
        ),
        capability=ModelCapability.CHAT,
    )
    assert removed_default.profile_id == "chat.admin"
    assert removed_default.source.value == "pod_fallback"
    assert (
        factory.select(
            definition=definition,
            binding=binding.model_copy(
                update={
                    "runtime_context": binding.runtime_context.model_copy(
                        update={"chat_default_profile_id": "chat.yaml"}
                    )
                }
            ),
            capability=ModelCapability.CHAT,
        ).profile_id
        == "chat.yaml"
    )
