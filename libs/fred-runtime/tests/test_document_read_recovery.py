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

"""A mistaken document identifier must not revoke a live delegated run."""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence

import httpx
import pytest
from conftest import MockIdentityProvider, admitted_provider
from fred_runtime.common.outbound_credentials import DelegatedCredentialProvider
from fred_runtime.integrations.v2_runtime.adapters import (
    DocumentMarkdownAdapter,
    DocumentSimilarityAdapter,
)
from fred_runtime.runtime_context import RuntimeConfig, set_runtime_context
from fred_runtime.runtime_context import RuntimeContext as FredRuntimeContext
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.models import AgentTuning, MCPServerRef
from fred_sdk.contracts.runtime import DocumentPortCallError

UID = "test-document-uid"
NAME = "02-technical-requirements.md"
MARKER = "private-upstream-detail"


class _Settings:
    id = "agent-a"
    team_id: str | None = "team-1"
    tuning: AgentTuning | None = None
    active_mcp_servers: Sequence[MCPServerRef] = ()


@pytest.fixture(autouse=True)
def _runtime_context() -> Iterator[None]:
    set_runtime_context(
        FredRuntimeContext(RuntimeConfig(knowledge_flow_url="http://kf.invalid/kf/v1"))
    )
    yield
    set_runtime_context(None)


def _binding(session_id: str = "s-1") -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=RuntimeContext(
            user_id="alice", session_id=session_id, team_id="team-1"
        ),
        portable_context=PortableContext(
            request_id="r-1",
            correlation_id="c-1",
            actor="alice",
            tenant="team-1",
            environment=PortableEnvironment.DEV,
        ),
    )


def _reader(
    provider: DelegatedCredentialProvider, session_id: str = "s-1"
) -> DocumentMarkdownAdapter:
    return DocumentMarkdownAdapter(
        binding=_binding(session_id), settings=_Settings(), credentials=provider
    )


@pytest.mark.asyncio
async def test_wrong_name_can_be_corrected_without_token_renewal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    iam = MockIdentityProvider(monkeypatch)
    provider = admitted_provider(iam.provider)
    reader = _reader(provider)
    seen: list[httpx.Request] = []

    def receive(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path.endswith("/" + UID):
            return httpx.Response(200, json={"content": "Authorized document text"})
        return httpx.Response(
            403,
            headers={"X-Fred-Denial-Cause": "permission_refused"},
            text=MARKER,
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        reader._client.client = client
        for incorrect in (NAME, "another-inaccessible-opaque-id"):
            with pytest.raises(DocumentPortCallError) as failure:
                await reader.fetch_markdown(incorrect)
            assert failure.value.status_code == 403
            assert MARKER not in str(failure.value)
        result = await reader.fetch_markdown(UID)

    assert result.text == "Authorized document text"
    assert len(seen) == 3  # Each explicit call made exactly one request.
    assert iam.issued == ["workload-token-1"]
    for request in seen:
        assert request.headers["authorization"] == "Bearer workload-token-1"
        assert request.url.params["person"] == "alice"
        assert request.url.params["run"] == "run-7"
    assert provider.record.run_id == "run-7"


@pytest.mark.asyncio
async def test_fork_document_requests_keep_the_attachment_session_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    iam = MockIdentityProvider(monkeypatch)
    session_id = "fork-8990d456-8fd5-5818-882c-79ab6a187b6c"
    reader = _reader(admitted_provider(iam.provider), session_id)
    seen: list[httpx.Request] = []

    def receive(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(404)

    document_client = reader._client
    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        document_client.client = client
        for read in (
            document_client.fetch_markdown(document_uid=UID),
            document_client.summarize(document_uid=UID),
            document_client.extract(document_uid=UID, instruction="Find the date"),
        ):
            with pytest.raises(httpx.HTTPStatusError):
                await read
    assert len(seen) == 3
    assert all(request.headers["X-Fred-Session-Id"] == session_id for request in seen)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "cause", "requests"),
    [
        (503, "account_status_unavailable", 1),
        (401, "permission_refused", 2),
    ],
)
async def test_document_reader_preserves_terminal_authority_refusals(
    monkeypatch: pytest.MonkeyPatch, status: int, cause: str | None, requests: int
) -> None:
    iam = MockIdentityProvider(monkeypatch, "workload-token-1", "workload-token-2")
    reader = _reader(admitted_provider(iam.provider))
    seen: list[httpx.Request] = []

    def receive(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            status,
            headers={"X-Fred-Denial-Cause": cause} if cause is not None else {},
            text=MARKER,
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        reader._client.client = client
        with pytest.raises(AuthorityLostError) as failure:
            await reader.fetch_markdown(UID)
    assert MARKER not in str(failure.value)
    assert len(seen) == requests


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "document_uid",
    [
        "../raw_content/denied",
        "doc/artifact/secret",
        "%2e%2e%2fraw_content%2fdenied",
        "doc%2fartifact%2fsecret",
        "doc?query=value",
        "doc#fragment",
        "doc\\artifact\\secret",
        ".",
        "..",
        "",
    ],
)
async def test_document_403_is_an_ordinary_failure_regardless_of_identifier(
    monkeypatch: pytest.MonkeyPatch, document_uid: str
) -> None:
    iam = MockIdentityProvider(monkeypatch)
    reader = _reader(admitted_provider(iam.provider))
    seen: list[httpx.Request] = []

    def receive(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            403,
            headers={"X-Fred-Denial-Cause": "permission_refused"},
            text=MARKER,
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        reader._client.client = client
        with pytest.raises(DocumentPortCallError) as failure:
            await reader.fetch_markdown(document_uid)
    assert failure.value.status_code == 403
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_raw_content_403_stays_an_http_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    iam = MockIdentityProvider(monkeypatch)
    reader = _reader(admitted_provider(iam.provider))
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                403,
                headers={"X-Fred-Denial-Cause": "permission_refused"},
                text=MARKER,
            )
        )
    ) as client:
        reader._client.client = client
        with pytest.raises(httpx.HTTPStatusError) as failure:
            await reader._client.fetch_raw_content(document_uid=UID)
    assert failure.value.response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "cause", ["permission_refused", "account_suspended", "delegation_not_allowed", None]
)
async def test_similarity_search_403_allows_the_next_tool_call(
    monkeypatch: pytest.MonkeyPatch, cause: str | None
) -> None:
    iam = MockIdentityProvider(monkeypatch)
    adapter = DocumentSimilarityAdapter(
        binding=_binding(),
        settings=_Settings(),
        credentials=admitted_provider(iam.provider),
    )
    requests: list[httpx.Request] = []

    def receive(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if len(requests) == 1:
            return httpx.Response(
                403,
                headers={"X-Fred-Denial-Cause": cause} if cause else {},
                text=MARKER,
            )
        return httpx.Response(200, json=[])

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        adapter._search_client.client = client
        with pytest.raises(DocumentPortCallError) as failure:
            await adapter.find_similar("query", document_uids=[UID])
        assert failure.value.status_code == 403
        assert MARKER not in str(failure.value)
        assert len(requests) == 1
        assert (
            await adapter.find_similar("query", document_uids=["available-document"])
        ).hits == ()
        assert [json.loads(request.content)["run"] for request in requests] == [
            "run-7",
            "run-7",
        ]
