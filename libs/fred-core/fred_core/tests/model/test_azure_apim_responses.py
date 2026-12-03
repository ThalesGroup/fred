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

import httpx
import pytest
from azure import identity as azure_identity
from fred_core.common import ModelConfiguration
from fred_core.model import factory
from langchain_openai import AzureChatOpenAI


@pytest.mark.parametrize("use_responses_api", [None, False, True])
@pytest.mark.parametrize("use_env", [False, True])
def test_azure_apim_selects_endpoint_for_chat_api(
    monkeypatch: pytest.MonkeyPatch, use_responses_api: bool | None, use_env: bool
) -> None:
    monkeypatch.setenv("AZURE_APIM_SUBSCRIPTION_KEY", "test-subscription")
    monkeypatch.setenv("AZURE_AD_CLIENT_SECRET", "test-secret")
    model_name = "gpt-6-astra" if use_responses_api else "gpt-6-sol"
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/chat/completions")
        requests.append(request)
        return httpx.Response(
            200,
            json={
                "id": "test-response",
                "object": "chat.completion",
                "created": 0,
                "model": model_name,
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": "ok"},
                        "finish_reason": "stop",
                    }
                ],
            },
        )

    sync_client = httpx.Client(transport=httpx.MockTransport(respond))
    async_client = httpx.AsyncClient()
    monkeypatch.setattr(
        factory,
        "get_shared_stack",
        lambda *_args, **_kwargs: (
            SimpleNamespace(timeout=httpx.Timeout(30)),
            sync_client,
            async_client,
        ),
    )
    settings = {
        "azure_tenant_id": "${AZURE_TENANT_ID}" if use_env else "test-tenant",
        "azure_ad_client_id": "${AZURE_AD_CLIENT_ID}" if use_env else "test-client",
        "azure_ad_client_scope": "${AZURE_AD_CLIENT_SCOPE}"
        if use_env
        else "api://test/.default",
        "azure_apim_base_url": "https://apim.example.test",
        "azure_apim_resource_path": "/ai-models/openai",
        "azure_openai_api_version": "2024-06-01",
        "stream_usage": False,
        "temperature": None,
    }
    if use_responses_api is not None:
        settings["use_responses_api"] = use_responses_api
    monkeypatch.setenv("AZURE_TENANT_ID", "test-tenant")
    monkeypatch.setenv("AZURE_AD_CLIENT_ID", "test-client")
    monkeypatch.setenv("AZURE_AD_CLIENT_SCOPE", "api://test/.default")
    credentials = []

    class FakeCredential:
        def __init__(self, *, tenant_id: str, client_id: str, client_secret: str):
            credentials.append((tenant_id, client_id, client_secret))

        def get_token(self, scope: str) -> SimpleNamespace:
            assert scope == "api://test/.default"
            return SimpleNamespace(token=scope)

    monkeypatch.setattr(azure_identity, "ClientSecretCredential", FakeCredential)

    try:
        model = factory.get_model(
            ModelConfiguration(
                provider="azure-apim", name=model_name, settings=settings
            )
        )
        assert isinstance(model, AzureChatOpenAI)
        assert model.model_name == model_name
        if use_responses_api:
            assert model.root_client.base_url.path == "/ai-models/openai/v1/"
        else:
            assert (
                model.root_client.base_url.path
                == f"/ai-models/openai/deployments/{model_name}/"
            )
            with_tools = model.bind_tools(
                [
                    {
                        "type": "function",
                        "function": {
                            "name": "lookup",
                            "description": "Look up a value.",
                            "parameters": {"type": "object", "properties": {}},
                        },
                    }
                ]
            )
            assert with_tools.invoke("hello", stream=False).content == "ok"
            assert str(requests[0].url) == (
                "https://apim.example.test/ai-models/openai/deployments/"
                f"{model_name}/chat/completions?api-version=2024-06-01"
            )
        assert model.use_responses_api is (use_responses_api is True)
        assert credentials == [("test-tenant", "test-client", "test-secret")]
    finally:
        sync_client.close()
        asyncio.run(async_client.aclose())


def test_azure_apim_embeddings_resolve_environment_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AZURE_APIM_SUBSCRIPTION_KEY", "test-subscription")
    monkeypatch.setenv("AZURE_AD_CLIENT_SECRET", "test-secret")
    monkeypatch.setenv("AZURE_TENANT_ID", "test-tenant")
    monkeypatch.setenv("AZURE_AD_CLIENT_ID", "test-client")
    monkeypatch.setenv("AZURE_AD_CLIENT_SCOPE", "api://test/.default")
    monkeypatch.setattr(
        factory,
        "get_shared_stack",
        lambda *_args, **_kwargs: (
            SimpleNamespace(timeout=httpx.Timeout(30)),
            object(),
            object(),
        ),
    )
    credentials = []

    class FakeCredential:
        def __init__(self, *, tenant_id: str, client_id: str, client_secret: str):
            credentials.append((tenant_id, client_id, client_secret))

        def get_token(self, scope: str) -> SimpleNamespace:
            assert scope == "api://test/.default"
            return SimpleNamespace(token=scope)

    monkeypatch.setattr(azure_identity, "ClientSecretCredential", FakeCredential)
    monkeypatch.setattr(factory, "AzureOpenAIEmbeddings", SimpleNamespace)
    settings = {
        "azure_tenant_id": "${AZURE_TENANT_ID}",
        "azure_ad_client_id": "${AZURE_AD_CLIENT_ID}",
        "azure_ad_client_scope": "${AZURE_AD_CLIENT_SCOPE}",
        "azure_apim_base_url": "https://apim.example.test",
        "azure_apim_resource_path": "/ai-models/openai",
        "azure_openai_api_version": "2024-06-01",
    }

    result = factory.get_embeddings(
        ModelConfiguration(
            provider="azure-apim", name="test-embeddings", settings=settings
        )
    )

    assert credentials == [("test-tenant", "test-client", "test-secret")]
    assert getattr(result, "azure_endpoint").startswith("https://apim.example.test/")
    assert getattr(result, "azure_ad_token_provider")() == "api://test/.default"
