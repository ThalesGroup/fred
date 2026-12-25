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

"""Admission: the one moment the person's credential is used.

What it leaves behind is the run record — the only thing that names the person
for the rest of the run — and a context with no credential in it at all. What it
refuses is a run it could not make a delegated call for.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Iterator, Sequence
from contextlib import asynccontextmanager, contextmanager, nullcontext
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import httpx
import httpx2
import jwt
import pytest
from conftest import StaticWorkloadTokens, install_delegation_runtime
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fred_core.kpi.noop_kpi_writer import NoOpKPIWriter
from fred_core.logs.log_setup import AUDIT_LOGGER_NAME
from fred_core.security import oidc
from fred_core.security.delegation import (
    GRANT_PARAM_AGENT,
    GRANT_PARAM_PERSON,
    GRANT_PARAM_RUN,
    DelegationConfig,
    initialize_delegation,
    preserved_delegation,
)
from fred_core.security.models import AuthorizationError, Resource
from fred_core.security.oidc import authenticate_request
from fred_core.security.structure import KeycloakUser
from fred_runtime.app import agent_app as agent_app_module
from fred_runtime.app import security as pod_security
from fred_runtime.app.config import AgentPodConfig
from fred_runtime.app.context import PodApplicationContext
from fred_runtime.app.dependencies import get_pod_container_from_app
from fred_runtime.common import mcp_utils
from fred_runtime.common.kf_base_client import KfBaseClient
from fred_runtime.common.outbound_credentials import (
    DelegatedCredentialProvider,
    DelegationRuntime,
    OutboundCredentialProvider,
    OutboundCredentials,
    RunRecord,
    get_delegation_runtime,
    set_delegation_runtime,
)
from fred_runtime.common.structures import AgentSettingsLike
from fred_runtime.model_routing.turn import TurnAuthority
from fred_runtime.runtime_context import (
    RuntimeConfig,
    set_runtime_context,
)
from fred_runtime.runtime_context import RuntimeContext as FredRuntimeContext
from fred_runtime.runtime_support.authority import (
    AuthorityLostError,
    DelegationUnavailableError,
    RunStopError,
)
from fred_runtime.runtime_support.run_scope import RunScope, terminal_stop_event
from fred_sdk.authoring import ReActAgent
from fred_sdk.contracts.context import (
    AgentInvocationRequest,
    BoundRuntimeContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.execution import RuntimeExecuteRequest
from fred_sdk.contracts.models import AgentTuning, MCPServerConfiguration, MCPServerRef
from test_agent_app import (
    StaticChatModelFactory,
    ToolFriendlyFakeChatModel,
    _build_test_config,
    _EchoAgent,
)
from test_delegation_receiver_integration import _NOW, _FixedDateTime, _Jwks
from weaver_fixtures import (
    INSTANCE_ID,
    SPACE_ID,
    active_turn,
    invocation_context,
    turn_binding,
)

pytestmark = pytest.mark.usefixtures("offline_pod_infrastructure")


PERSON_TOKEN = "person-bearer-token"
# The workload that asks this pod to run for someone it names, trusted through
# the delegation caller role on its token — never the pod's client.
CALLING_WORKLOAD = "campaign-worker"
CALLING_WORKLOAD_SUBJECT = "campaign-worker-service-account"
CAMPAIGN_CREATOR = "creator-1"
GRANT_ISSUER = "https://id.invalid/realms/fred"
GRANT_AUDIENCE = "fred-delegation"
# The pod's own login client: deliberately not the delegation audience.
LOGIN_CLIENT = "app"


class Container(PodApplicationContext):
    """Initialize pod state without starting services, with offline KPI and HTTP."""

    def __init__(self) -> None:
        super().__init__(
            AgentPodConfig.model_validate(
                {
                    "app": {"runtime_id": "test-admission"},
                    "security": {
                        "m2m": {
                            "enabled": False,
                            "realm_url": GRANT_ISSUER,
                            "client_id": LOGIN_CLIENT,
                        },
                        "user": {
                            "enabled": False,
                            "realm_url": GRANT_ISSUER,
                            "client_id": LOGIN_CLIENT,
                        },
                    },
                }
            )
        )
        self._kpi_writer = NoOpKPIWriter()
        self._control_plane_http_client = httpx.AsyncClient(
            transport=httpx.MockTransport(lambda _request: httpx.Response(503))
        )


def audited(container: Container, name: str) -> list[dict[str, object]]:
    """The audit events of one kind, read as the records they are written as."""
    return [
        dict(event)
        for event in container.audit_events_buffer
        if event["audit_event"] == name
    ]


@pytest.fixture(autouse=True)
def _no_delegation_between_tests():
    yield
    set_delegation_runtime(None)
    # Pods built here install a process-wide runtime context; later modules must not see it.
    set_runtime_context(None)


def install_delegation(*, token_provider: Any = "default") -> DelegationRuntime:
    return install_delegation_runtime(
        StaticWorkloadTokens() if token_provider == "default" else token_provider
    )


def execute_request(**overrides) -> RuntimeExecuteRequest:
    return RuntimeExecuteRequest(
        agent_instance_id=overrides.pop("agent_instance_id", "instance-1"),
        input="hello",
        session_id=overrides.pop("session_id", "session-1"),
        runtime_context=overrides.pop(
            "runtime_context",
            RuntimeContext(
                user_id="alice",
                team_id="team-1",
                space_id=SPACE_ID,
                access_token=PERSON_TOKEN,
                refresh_token="person-refresh-token",
            ),
        ),
        **overrides,
    )


def person(uid: str = "alice", roles: list[str] | None = None) -> KeycloakUser:
    return KeycloakUser(uid=uid, username=uid, roles=roles or ["reader"])


# ---------------------------------------------------------------------------
# The record admission writes
# ---------------------------------------------------------------------------


def test_admission_drops_the_persons_credential_once_the_record_exists():
    install_delegation()
    request = execute_request()

    agent_app_module._admission_credentials(request, person(), Container())

    assert request.runtime_context is not None
    assert request.runtime_context.access_token is None
    assert request.runtime_context.refresh_token is None
    assert request.runtime_context.access_token_expires_at is None


@pytest.mark.asyncio
async def test_the_grant_that_follows_admission_names_the_admitted_person():
    runtime = install_delegation()
    request = execute_request()

    provider = agent_app_module._admission_credentials(request, person(), Container())

    assert isinstance(provider, DelegatedCredentialProvider)
    record = runtime.records.get(provider.run_id)
    assert record is not None
    credentials = await provider.credentials()
    assert credentials.parameters[GRANT_PARAM_RUN] == record.run_id
    assert credentials.parameters[GRANT_PARAM_PERSON] == record.person_id == "alice"
    assert credentials.parameters[GRANT_PARAM_AGENT] == "instance-1"
    assert PERSON_TOKEN not in repr(credentials)
    assert (await provider.get_token_lease()).token == "workload-token"


@pytest.mark.asyncio
async def test_a_long_run_keeps_its_grant_after_the_pod_admits_another(monkeypatch):
    """A run has no time limit: an hour on, and after the same pod has admitted
    another run, its outbound calls still carry its grant."""
    install_delegation()
    clock = [1_000_000.0]
    monkeypatch.setattr(time, "time", lambda: clock[0])
    long_run = agent_app_module._admission_credentials(
        execute_request(), person(), Container()
    )
    assert isinstance(long_run, DelegatedCredentialProvider)

    clock[0] += 3600.0
    agent_app_module._admission_credentials(
        execute_request(session_id="session-2"), person("bob"), Container()
    )
    credentials = await long_run.credentials()

    assert (await long_run.get_token_lease()).token == "workload-token"
    assert credentials.parameters[GRANT_PARAM_PERSON] == "alice"
    assert credentials.parameters[GRANT_PARAM_RUN] == long_run.run_id


def test_admission_audit_keeps_identifiers_only_in_the_run_record():
    install_delegation()
    container = Container()

    provider = agent_app_module._admission_credentials(
        execute_request(), person(), container
    )

    assert isinstance(provider, DelegatedCredentialProvider)
    events = audited(container, "delegated_run_admitted")
    assert len(events) == 1
    assert events[0]["outcome"] == "accepted"
    assert events[0]["reason"] == "delegated_run_admitted"
    for canary in (
        provider.run_id,
        "alice",
        "team-1",
        "instance-1",
        PERSON_TOKEN,
    ):
        assert canary not in str(events[0])


# ---------------------------------------------------------------------------
# A run that never starts leaves nothing behind
# ---------------------------------------------------------------------------


async def authorize_and_resolve(
    monkeypatch,
    *,
    resolve,
    user: KeycloakUser | None = None,
    access_token: str = PERSON_TOKEN,
) -> Any:
    """Drive the pre-execution gate with everything before admission stubbed,
    so what the gate does with the record it wrote is what the test reads."""

    async def _passes(*args: Any, **kwargs: Any) -> None:
        return None

    monkeypatch.setattr(
        agent_app_module, "_validate_session_checkpoint_access", _passes
    )
    monkeypatch.setattr(agent_app_module, "_enforce_session_ownership", _passes)
    monkeypatch.setattr(agent_app_module, "_authorize_execution_or_raise", _passes)
    monkeypatch.setattr(agent_app_module, "_resolve_agent_instance", resolve)
    set_runtime_context(
        FredRuntimeContext(RuntimeConfig(knowledge_flow_url="http://kf.invalid/kf/v1"))
    )
    try:
        return await agent_app_module._authorize_and_resolve(
            execute_request(),
            authenticated_user=user or person(),
            container=Container(),
            registry={},
            access_token=access_token,
        )
    finally:
        set_runtime_context(None)


def resolved_target(
    team_id: str,
    *,
    request: agent_app_module._AgentExecuteRequest,
    credentials: DelegatedCredentialProvider,
) -> Any:
    definition = _Definition()
    # The real resolver binds private authority before returning the target.
    request._turn_authority = TurnAuthority(
        turn_binding(
            definition.agent_id,
            run=credentials.run_id,
            session=(request.context or {}).get("session_id"),
        ),
        None,
    )
    return agent_app_module._ResolvedExecutionTarget(
        definition=definition,
        effective_agent_id=definition.agent_id,
        team_id=team_id,
    )


@pytest.mark.asyncio
async def test_an_admitted_run_keeps_its_record_for_the_turn_to_use(monkeypatch):
    runtime = install_delegation()

    async def _resolve(**kwargs: Any) -> Any:
        return resolved_target(
            "team-1", request=kwargs["request"], credentials=kwargs["credentials"]
        )

    _, target = await authorize_and_resolve(monkeypatch, resolve=_resolve)

    assert len(runtime.records) == 1
    assert target.credential_provider is not None


@pytest.mark.asyncio
async def test_binding_and_execution_use_the_same_workload_provider(monkeypatch):
    """The person credential ends at local admission."""
    install_delegation()
    captured: dict[str, Any] = {}

    async def _resolve(**kwargs: Any) -> Any:
        captured["binding"] = kwargs["credentials"]
        return resolved_target(
            "team-1", request=kwargs["request"], credentials=kwargs["credentials"]
        )

    _, target = await authorize_and_resolve(monkeypatch, resolve=_resolve)

    assert target.credential_provider is captured["binding"]
    for provider in (captured["binding"], target.credential_provider):
        assert isinstance(provider, DelegatedCredentialProvider)
        assert (await provider.get_token_lease()).token == "workload-token"
        credentials = await provider.credentials()
        assert credentials.parameters[GRANT_PARAM_PERSON] == "alice"
        assert PERSON_TOKEN not in repr(credentials)


@pytest.mark.asyncio
async def test_a_refused_binding_call_leaves_no_record_behind(monkeypatch):
    runtime = install_delegation()

    async def _refuse(**kwargs: Any) -> Any:
        raise HTTPException(status_code=404, detail="Unknown agent instance.")

    with pytest.raises(HTTPException) as raised:
        await authorize_and_resolve(monkeypatch, resolve=_refuse)

    assert raised.value.status_code == 404
    assert len(runtime.records) == 0


@pytest.mark.asyncio
async def test_a_run_resolved_onto_another_team_leaves_no_record_behind(monkeypatch):
    runtime = install_delegation()

    async def _other_team(**kwargs: Any) -> Any:
        raise HTTPException(status_code=403, detail="Weaver runtime binding mismatch")

    with pytest.raises(HTTPException) as raised:
        await authorize_and_resolve(monkeypatch, resolve=_other_team)

    assert raised.value.status_code == 403
    assert len(runtime.records) == 0


# ---------------------------------------------------------------------------
# Flag off — unchanged
# ---------------------------------------------------------------------------


def test_with_the_flag_off_admission_hands_the_turn_no_provider():
    """Nothing is put between a client and the person's token: every outbound
    path keeps reading it live off the context, refresh and retry included."""
    set_delegation_runtime(DelegationRuntime(config=DelegationConfig()))
    request = execute_request()

    provider = agent_app_module._admission_credentials(request, person(), Container())

    assert provider is None
    assert request.runtime_context is not None
    assert request.runtime_context.access_token == PERSON_TOKEN


def test_with_no_delegation_installed_at_all_admission_is_unchanged():
    request = execute_request()

    provider = agent_app_module._admission_credentials(request, person(), Container())

    assert provider is None
    assert request.runtime_context is not None
    assert request.runtime_context.access_token == PERSON_TOKEN


class PersonAgentSettings:
    """The identity fields the shared client reads off an agent."""

    id = "agent-a"
    team_id: str | None = "team-1"
    tuning: AgentTuning | None = None
    active_mcp_servers: Sequence[MCPServerRef] = ()


class PersonAgentShim:
    """The agent-like object a flag-off client is bound to.

    Modelled on the runtime's own shims: the refresh hook is async, writes the
    new token onto the live runtime context in place, and returns it.
    """

    def __init__(self, token: str) -> None:
        self.runtime_context = RuntimeContext(
            session_id="session-1", user_id="alice", access_token=token
        )
        self.agent_settings: AgentSettingsLike = PersonAgentSettings()
        self.refreshes = 0

    async def refresh_user_access_token(self) -> str:
        self.refreshes += 1
        self.runtime_context.access_token = "refreshed-person-token"
        return "refreshed-person-token"


@pytest.mark.asyncio
async def test_with_the_flag_off_an_expired_token_is_still_refreshed_and_retried():
    """What handing the turn no provider is for: the client keeps the recovery
    it has always had — refresh in place, then retry with what it wrote."""
    set_runtime_context(
        FredRuntimeContext(RuntimeConfig(knowledge_flow_url="http://kf.invalid/kf/v1"))
    )
    shim = PersonAgentShim("expired-person-token")
    shim.runtime_context.access_token_expires_at = 0
    answers = [httpx.Response(401, text="expired"), httpx.Response(200, json={})]
    seen: list[str] = []

    def _handle(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["Authorization"])
        return answers[len(seen) - 1]

    try:
        credentials = agent_app_module._admission_credentials(
            execute_request(), person(), Container()
        )
        client = KfBaseClient(frozenset({"GET"}), agent=shim, credentials=credentials)
        client.client = httpx.AsyncClient(transport=httpx.MockTransport(_handle))

        response = await client._request_with_token_refresh(
            "GET", "/documents", phase_name="test"
        )
    finally:
        set_runtime_context(None)

    assert response.status_code == 200
    assert shim.refreshes == 1
    assert seen == [
        "Bearer expired-person-token",
        "Bearer refreshed-person-token",
    ]


# ---------------------------------------------------------------------------
# Fail closed
# ---------------------------------------------------------------------------


def test_a_missing_workload_client_fails_admission_and_writes_no_record():
    runtime = install_delegation(token_provider=None)

    with pytest.raises(HTTPException) as raised:
        agent_app_module._admission_credentials(
            execute_request(), person(), Container()
        )

    assert raised.value.status_code == 503
    assert "workload client" in str(raised.value.detail)
    assert len(runtime.records) == 0


def test_a_failed_admission_forwards_no_bearer():
    """The person's credential stays where it was: unused, and never handed to a
    downstream call as a fallback."""
    install_delegation(token_provider=None)
    request = execute_request()

    with pytest.raises(HTTPException):
        agent_app_module._admission_credentials(request, person(), Container())

    assert request.runtime_context is not None
    assert request.runtime_context.access_token == PERSON_TOKEN


def test_an_unauthenticated_caller_cannot_be_admitted_under_delegation():
    install_delegation()

    with pytest.raises(HTTPException) as raised:
        agent_app_module._admission_credentials(execute_request(), None, Container())

    assert raised.value.status_code == 503


def test_the_audit_names_only_the_refusal_outcome_and_reason():
    install_delegation(token_provider=None)
    container = Container()

    with pytest.raises(HTTPException):
        agent_app_module._admission_credentials(execute_request(), person(), container)

    events = audited(container, "delegation_unavailable")
    assert len(events) == 1
    assert events[0]["outcome"] == "rejected"
    assert events[0]["reason"] == "delegation_unavailable"
    for canary in ("alice", "instance-1", PERSON_TOKEN):
        assert canary not in str(events[0])


@pytest.mark.parametrize(
    ("uid", "instance"),
    [
        ("*", "instance-1"),
        ("alice#member", "instance-1"),
        ("alice", "instance-canary#member"),
    ],
    ids=["wildcard", "userset", "agent-userset"],
)
def test_a_value_no_grant_can_carry_starts_no_run(uid: str, instance: str):
    runtime = install_delegation()
    container = Container()
    request = execute_request(agent_instance_id=instance)

    with pytest.raises(HTTPException) as raised:
        agent_app_module._admission_credentials(request, person(uid), container)

    assert raised.value.status_code == 403
    assert raised.value.detail == "delegation_unavailable"
    assert len(runtime.records) == 0
    assert request.runtime_context is not None
    assert request.runtime_context.access_token == PERSON_TOKEN
    events = audited(container, "delegation_unavailable")
    assert [(e["outcome"], e["reason"]) for e in events] == [
        ("rejected", "invalid_parameters")
    ]
    assert "canary" not in str(events).lower()
    assert audited(container, "delegated_run_admitted") == []


@pytest.mark.asyncio
async def test_a_person_federated_without_import_is_admitted():
    runtime = install_delegation()
    container = Container()
    federated = "f:3b0c7e1a-directory:jdoe"

    provider = agent_app_module._admission_credentials(
        execute_request(), person(federated), container
    )

    assert isinstance(provider, DelegatedCredentialProvider)
    record = runtime.records.get(provider.run_id)
    assert record is not None
    assert record.person_id == federated
    credentials = await provider.credentials()
    assert credentials.parameters[GRANT_PARAM_PERSON] == federated
    assert len(audited(container, "delegated_run_admitted")) == 1
    assert audited(container, "delegation_unavailable") == []


# ---------------------------------------------------------------------------
# A service identity names no person
# ---------------------------------------------------------------------------

EVALUATOR_TOKEN = "evaluator-bearer-token"


def evaluator() -> KeycloakUser:
    return KeycloakUser(
        uid="evaluator-account",
        username="evaluator-account",
        roles=["service_agent"],
        client_id="evaluation",
    )


@pytest.mark.asyncio
async def test_a_service_identity_runs_on_its_own_bearer_under_delegation(
    monkeypatch,
):
    """Admission hands it no provider, so every outbound call, a tool server
    declared `delegated` included, carries its own bearer and no grant."""
    runtime = install_delegation()
    container = Container()
    request = execute_request(
        runtime_context=RuntimeContext(
            team_id="team-1", space_id=SPACE_ID, access_token=EVALUATOR_TOKEN
        )
    )

    class _Adapter:
        def __init__(self, client) -> None:
            self.client = client

        async def list_tools(self):
            return []

    monkeypatch.setattr(mcp_utils, "MCPAdapter", _Adapter)

    provider = agent_app_module._admission_credentials(request, evaluator(), container)
    assert request.runtime_context is not None
    adapters, _ = await mcp_utils.get_connected_mcp_client_for_agent(
        agent_id="agent-a",
        mcp_servers=[
            MCPServerConfiguration.model_validate(
                {
                    "id": "kf-mcp",
                    "name": "kf",
                    "transport": "streamable_http",
                    "url": "http://kf.invalid/mcp",
                    "enabled": True,
                    "auth_mode": "delegated",
                }
            )
        ],
        runtime_context=request.runtime_context,
        credentials=provider,
    )

    assert provider is None
    assert request.runtime_context.access_token == EVALUATOR_TOKEN
    assert len(runtime.records) == 0
    assert audited(container, "delegated_run_admitted") == []
    client = adapters[0].client
    assert isinstance(client, Client)
    transport = client.transport
    assert isinstance(transport, StreamableHttpTransport)
    assert transport.url == "http://kf.invalid/mcp"
    seen = []

    async def receive(request: httpx2.Request) -> httpx2.Response:
        seen.append(request.headers.get("Authorization"))
        return httpx2.Response(200)

    async with httpx2.AsyncClient(
        transport=httpx2.MockTransport(receive), auth=transport.auth
    ) as client:
        await client.get("http://kf.invalid/mcp")
    assert seen == [f"Bearer {EVALUATOR_TOKEN}"]


@pytest.mark.asyncio
async def test_a_service_identity_cannot_reach_weaver_resolution():
    runtime = install_delegation()
    with pytest.raises(HTTPException) as error:
        await agent_app_module._authorize_execution_or_raise(
            execute_request(), evaluator(), Container()
        )
    assert error.value.status_code == 403
    assert len(runtime.records) == 0


def test_a_service_identity_holding_the_caller_role_is_refused():
    """The delegation client holds the service role too: without a person it
    is refused, never run as the service identity it also is."""
    runtime = install_delegation()
    workload = evaluator().model_copy(
        update={"caller_roles": frozenset({"delegation_caller"})}
    )

    with preserved_delegation():
        initialize_delegation(DelegationConfig(act_for_people=True))
        with pytest.raises(HTTPException) as raised:
            agent_app_module._admission_credentials(
                execute_request(), workload, Container()
            )

    assert raised.value.status_code == 403
    assert raised.value.detail == "delegated_person_required"
    assert len(runtime.records) == 0


# ---------------------------------------------------------------------------
# A person who presented nothing, named by a workload that did
# ---------------------------------------------------------------------------


@pytest.fixture
def realm_key(monkeypatch: pytest.MonkeyPatch) -> rsa.RSAPrivateKey:
    """The realm key a pod verifies every bearer against, strict on issuer and
    audience."""
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(oidc, "KEYCLOAK_ENABLED", True)
    monkeypatch.setattr(oidc, "KEYCLOAK_URL", GRANT_ISSUER)
    monkeypatch.setattr(oidc, "_REALM_ISSUERS", frozenset({GRANT_ISSUER}))
    monkeypatch.setattr(oidc, "KEYCLOAK_CLIENT_ID", LOGIN_CLIENT)
    monkeypatch.setattr(oidc, "USER_AUDIENCE", LOGIN_CLIENT)
    monkeypatch.setattr(oidc, "USER_ISSUER", GRANT_ISSUER)
    monkeypatch.setattr(oidc, "USER_SECURITY_CONFIG", None)
    monkeypatch.setattr(oidc, "STRICT_ISSUER", True)
    monkeypatch.setattr(oidc, "STRICT_AUDIENCE", True)
    monkeypatch.setattr(oidc, "JWT_CACHE_ENABLED", False)
    monkeypatch.setattr(oidc, "_JWKS_CLIENT", _Jwks(private_key.public_key()))
    monkeypatch.setattr(jwt.api_jwt, "datetime", _FixedDateTime)
    return private_key


def workload_bearer(
    private_key: rsa.RSAPrivateKey, *, audience: str | list[str] = GRANT_AUDIENCE
) -> str:
    """A calling workload's bearer, signed by the realm key and carrying the
    delegation caller role."""
    return jwt.encode(
        {
            "sub": CALLING_WORKLOAD_SUBJECT,
            "azp": CALLING_WORKLOAD,
            "iss": GRANT_ISSUER,
            "aud": audience,
            "typ": "Bearer",
            "resource_access": {GRANT_AUDIENCE: {"roles": ["delegation_caller"]}},
            "iat": _NOW - 30,
            "exp": _NOW + 300,
        },
        private_key,
        algorithm="RS256",
        headers={"kid": "synthetic"},
    )


@pytest.fixture
def calling_workload_bearer(realm_key: rsa.RSAPrivateKey) -> Iterator[str]:
    """The bearer a pod verifies before it believes any grant beside it: signed
    by the realm key, addressed to the delegation audience and carrying the
    delegation caller role."""
    initialize_delegation(
        DelegationConfig(act_for_people=True, accept_delegated_calls=True),
        issuers=[GRANT_ISSUER],
        user_clients=[LOGIN_CLIENT],
    )
    try:
        yield workload_bearer(realm_key)
    finally:
        initialize_delegation(DelegationConfig())


def grant(run_id: str = "run-9") -> dict[str, str]:
    """The three parameters a calling workload puts beside its own bearer."""
    return {
        GRANT_PARAM_PERSON: CAMPAIGN_CREATOR,
        GRANT_PARAM_RUN: run_id,
        GRANT_PARAM_AGENT: "instance-1",
    }


def unattended_request() -> RuntimeExecuteRequest:
    """What a calling workload sends: a target and a team, and nothing of the
    person's — no session to continue and no credential to spend."""
    return execute_request(
        session_id=None,
        runtime_context=RuntimeContext(team_id="team-1", space_id=SPACE_ID),
    )


def installing_receiver():
    """A lifespan installing the engine for the request's account status check, as a
    service does once its delegation block is in place."""

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield

    return lifespan


def admit_through_a_route(
    bearer: str,
    *,
    request: RuntimeExecuteRequest,
    container: Container,
    parameters: dict[str, str],
) -> DelegatedCredentialProvider:
    """Admit one run the way an endpoint does, so the person admission sees is
    the one the receiver resolved from a verified bearer and nothing else."""
    app = FastAPI(lifespan=installing_receiver())
    admitted: list[Any] = []

    @app.post("/agents/execute")
    async def _execute(user=Depends(authenticate_request)) -> dict[str, str]:
        admitted.append(
            agent_app_module._admission_credentials(request, user, container)
        )
        return {"outcome": "admitted"}

    with TestClient(app) as client:
        response = client.post(
            "/agents/execute",
            params=parameters,
            headers={"Authorization": f"Bearer {bearer}"},
        )

    assert response.status_code == 200
    provider = admitted[0]
    assert isinstance(provider, DelegatedCredentialProvider)
    return provider


@pytest.mark.asyncio
async def test_a_grant_from_a_configured_workload_admits_the_person_it_names(
    calling_workload_bearer: str,
) -> None:
    """The request carries no session and no credential of the person's, and the
    run is still admitted: the grant beside the caller's bearer is the whole
    input, and what the run calls out with afterwards is the pod's own bearer."""
    runtime = install_delegation()

    provider = admit_through_a_route(
        calling_workload_bearer,
        request=unattended_request(),
        container=Container(),
        parameters=grant(),
    )

    record = runtime.records.get(provider.run_id)
    assert record is not None
    assert record.run_id == "run-9"
    assert record.person_id == CAMPAIGN_CREATOR
    assert record.agent_id == "instance-1"
    credentials = await provider.credentials()
    assert (await provider.get_token_lease()).token == "workload-token"
    assert calling_workload_bearer not in repr(credentials)
    assert credentials.parameters[GRANT_PARAM_PERSON] == CAMPAIGN_CREATOR


def test_a_grant_admission_audit_names_neither_the_person_nor_the_caller(
    calling_workload_bearer: str,
) -> None:
    install_delegation()
    container = Container()

    provider = admit_through_a_route(
        calling_workload_bearer,
        request=unattended_request(),
        container=container,
        parameters=grant(),
    )

    events = audited(container, "delegated_run_admitted")
    assert len(events) == 1
    assert events[0]["outcome"] == "accepted"
    assert events[0]["reason"] == "delegated_run_admitted"
    for canary in (
        provider.run_id,
        CAMPAIGN_CREATOR,
        CALLING_WORKLOAD,
        "instance-1",
        "team-1",
        calling_workload_bearer,
    ):
        assert canary not in str(events[0])


# ---------------------------------------------------------------------------
# Resolving the target: the binding lookup is the only control-plane call
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kind,selectable,case",
    [
        ("graph", False, "allowed"),
        ("react", False, "allowed"),
        ("graph", True, "allowed"),
        ("react", True, "allowed"),
        ("graph", False, "missing"),
        ("graph", False, "extra"),
        ("graph", False, "undeclared"),
    ],
)
async def test_included_mcp_metadata_admission_and_business_assembly(
    monkeypatch, kind, selectable, case
):
    from uuid import UUID

    from fred_runtime.capabilities import CapabilityRegistry
    from fred_sdk.authoring.knowledge_flow_mcp import MCP_SERVER_KNOWLEDGE_FLOW_TABULAR
    from fred_sdk.contracts.capability import CapabilityManifest, EmptyModel
    from fred_sdk.contracts.capability.mcp import (
        McpCapability,
        McpPromptGroup,
        McpServerConfig,
    )
    from fred_sdk.contracts.managed_mcp import (
        McpBinding,
        McpConnectionBinding,
        McpTabularBinding,
    )
    from fred_sdk.contracts.models import (
        GraphAgentDefinition,
        GraphDefinition,
        GraphNodeDefinition,
        StoredCapabilityConfig,
    )
    from fred_sdk.contracts.runtime import RuntimeServices

    owner = MCP_SERVER_KNOWLEDGE_FLOW_TABULAR

    class IncludedGraph(GraphAgentDefinition):
        agent_id: str = "test.included_tabular_graph"
        role: str = "Included SQL"
        description: str = "Fixed workflow"

        def build_graph(self):
            return GraphDefinition(
                state_model_name="EmptyModel",
                entry_node="query",
                nodes=(GraphNodeDefinition(node_id="query", title="Query"),),
            )

        def input_model(self):
            return EmptyModel

        def state_model(self):
            return EmptyModel

        def output_model(self):
            return EmptyModel

        def build_initial_state(self, input_model, binding):
            return EmptyModel()

        def node_handlers(self):
            return {}

        def build_output(self, state):
            return EmptyModel()

    class BusinessContribution(McpCapability):
        manifest = CapabilityManifest(
            id=owner,
            version="1",
            name="Tabular",
            description="Tabular",
            icon="table",
        )

        def prompt_group(self):
            return McpPromptGroup(
                server_id=owner,
                title="Tabular",
                agent_instructions="Inspect the schema before querying.",
            )

    definition = (IncludedGraph() if kind == "graph" else _Definition()).model_copy(
        update={
            "supports_capabilities": selectable,
            "default_mcp_servers": ()
            if case == "undeclared"
            else (MCPServerRef(id=owner),),
        }
    )
    definitions = {definition.agent_id: definition}
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: FredRuntimeContext(
            RuntimeConfig(
                knowledge_flow_url="https://kf.invalid", service_name="test-pod"
            )
        ),
    )
    capabilities = CapabilityRegistry()
    capabilities.register(BusinessContribution())
    app = FastAPI()
    app.state.capability_registry = capabilities
    app.include_router(agent_app_module._build_agent_router(definitions, False, 5000))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://pod"
    ) as client:
        metadata = (await client.get("/agents/templates")).json()[0]
    assert metadata["supports_managed_mcp"] is True
    assert metadata["supports_capabilities"] is selectable
    assert metadata["default_capability_ids"] == (
        [] if case == "undeclared" else [owner]
    )
    assert [entry["id"] for entry in metadata["available_capabilities"]] == (
        [] if case == "undeclared" else [owner]
    )

    offer = owner
    admitted = McpTabularBinding(url="https://kf.invalid/mcp/tabular")
    bindings: list[McpBinding] = [] if case == "missing" else [admitted]
    if case == "extra":
        bindings.append(
            McpConnectionBinding.model_validate(
                dict(
                    connection_id=str(UUID(int=906)),
                    capability_id=f"managed-mcp:{UUID(int=906)}",
                    revision=1,
                    display_name="External",
                    configuration=dict(
                        url="https://external.invalid/mcp",
                        authentication={"kind": "none"},
                    ),
                    tools=[
                        dict(
                            name="query",
                            description=None,
                            input_schema={"type": "object"},
                            output_schema=None,
                            annotations=None,
                        )
                    ],
                )
            )
        )
    configuration = AgentTuning(
        role=definition.role,
        description=definition.description,
        selected_capability_ids=[value.capability_id for value in bindings],
        capability_config={
            offer: StoredCapabilityConfig(
                schema_version="1",
                config={"chat_options.attach_files": True},
            )
        },
    )
    facts = turn_binding(
        definition.agent_id, run="run-9", tuning=configuration.model_dump(mode="json")
    ).model_copy(update={"mcp_bindings": tuple(bindings)})
    provider = delegated_provider(
        install_delegation(),
        RunRecord(run_id="run-9", person_id="alice", agent_id=INSTANCE_ID),
    )
    request = agent_app_module._AgentExecuteRequest(
        agent_instance_id=INSTANCE_ID,
        message="hello",
        context={"user_id": "alice", "space_id": SPACE_ID},
        turn_options={offer: {}},
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json=facts.model_dump(mode="json"))
        )
    ) as client:

        async def resolve():
            return await agent_app_module._resolve_agent_instance(
                request=request,
                registry=definitions,
                access_token=None,
                control_plane_url="http://control-plane.invalid",
                http_client=client,
                credentials=provider,
            )

        if case != "allowed":
            with pytest.raises(HTTPException) as error:
                await resolve()
            assert error.value.status_code == 409
            assert error.value.detail == "mcp_included_dependency_mismatch"
            return
        target = await resolve()
    assert [ref.id for ref in target.definition.default_mcp_servers] == [owner]
    assert request._turn_authority is not None
    assert request._turn_authority.binding.mcp_bindings == tuple(bindings)
    assert request.turn_options == {owner: {}}
    assert target.tuning is not None
    assert target.tuning.capability_config[owner].config == {
        "chat_options.attach_files": True
    }
    assert agent_app_module._effective_capability_ids(
        target.tuning, target.definition, capabilities
    ) == [owner]
    block = agent_app_module._build_capability_block(
        capabilities,
        target.tuning,
        definition=target.definition,
        services=RuntimeServices(),
        user_id="alice",
        session_id=None,
        space_id=SPACE_ID,
        team_id=None,
        agent_instance_id=INSTANCE_ID,
    )
    assert block is not None
    assert (
        block.mcp_prompt_groups[0].agent_instructions
        == "Inspect the schema before querying."
    )
    assert (
        capabilities.capability(owner)
        .chat_controls(
            McpServerConfig.model_validate(
                target.tuning.capability_config[owner].config
            )
        )[0]
        .widget
        == "attach_files"
    )


@pytest.mark.asyncio
async def test_a_delegated_managed_run_resolves_its_binding_with_one_grant_post(
    monkeypatch,
):
    """The single execution admission carries the workload bearer and grant."""
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: FredRuntimeContext(
            RuntimeConfig(
                knowledge_flow_url="https://kf.invalid", service_name="test-pod"
            )
        ),
    )
    runtime = install_delegation()
    definition = _Definition()
    provider = delegated_provider(
        runtime,
        RunRecord(run_id="run-9", person_id="alice", agent_id=INSTANCE_ID),
    )
    sent: list[httpx.Request] = []

    def _control_plane(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(
            200,
            json=turn_binding(definition.agent_id, run="run-9").model_dump(mode="json"),
        )

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_control_plane)
    ) as client:
        target = await agent_app_module._resolve_agent_instance(
            request=agent_app_module._AgentExecuteRequest(
                agent_instance_id=INSTANCE_ID,
                message="hello",
                context={
                    "user_id": "alice",
                    "space_id": SPACE_ID,
                    "model_choice": {"source_id": "a", "upstream_model_id": "first"},
                    "reasoning": True,
                },
            ),
            registry={definition.agent_id: definition},
            access_token=None,
            control_plane_url="http://control-plane.invalid/control-plane/v1",
            http_client=client,
            credentials=provider,
        )

    assert [(request.method, request.url.path) for request in sent] == [
        (
            "POST",
            f"/control-plane/v1/spaces/{SPACE_ID}/agent-instances/{INSTANCE_ID}/runtime",
        )
    ]
    assert dict(sent[0].url.params) == {
        GRANT_PARAM_PERSON: "alice",
        GRANT_PARAM_RUN: "run-9",
        GRANT_PARAM_AGENT: INSTANCE_ID,
        "model_source_id": "a",
        "model_upstream_id": "first",
        "reasoning": "true",
        "resume": "false",
    }
    assert sent[0].headers["Authorization"] == "Bearer workload-token"
    assert target.effective_agent_id == INSTANCE_ID


@pytest.mark.asyncio
async def test_a_delegated_direct_run_is_refused_without_a_control_plane_call():
    runtime = install_delegation()
    definition = _Definition()
    provider = delegated_provider(
        runtime,
        RunRecord(run_id="run-9", person_id="alice", agent_id=definition.agent_id),
    )
    sent: list[httpx.Request] = []

    def _control_plane(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(503)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_control_plane)
    ) as client:
        with pytest.raises(HTTPException) as error:
            await agent_app_module._resolve_agent_instance(
                request=agent_app_module._AgentExecuteRequest(
                    agent_id=definition.agent_id, message="hello"
                ),
                registry={definition.agent_id: definition},
                access_token=None,
                control_plane_url="http://control-plane.invalid/control-plane/v1",
                http_client=client,
                credentials=provider,
            )

    assert sent == []
    assert error.value.status_code == 403


def test_a_role_holder_naming_nobody_is_refused_where_grants_are_not_believed(
    realm_key: rsa.RSAPrivateKey,
) -> None:
    """A pod that acts for people but believes no grant still reads the caller
    role off a verified bearer, so a workload naming nobody cannot run as itself."""
    runtime = install_delegation()
    container = Container()
    app = FastAPI(lifespan=installing_receiver())

    @app.post("/agents/execute")
    async def _execute(user=Depends(authenticate_request)) -> dict[str, str]:
        agent_app_module._admission_credentials(unattended_request(), user, container)
        return {"outcome": "admitted"}

    # Also addressed to the pod's own client: the delegation audience alone is
    # accepted only where grants are believed.
    bearer = workload_bearer(realm_key, audience=[LOGIN_CLIENT, GRANT_AUDIENCE])
    with preserved_delegation():
        initialize_delegation(
            DelegationConfig(act_for_people=True),
            issuers=[GRANT_ISSUER],
            user_clients=[LOGIN_CLIENT],
        )
        with TestClient(app) as client:
            response = client.post(
                "/agents/execute", headers={"Authorization": f"Bearer {bearer}"}
            )

    assert response.status_code == 403
    assert response.json()["detail"] == "delegated_person_required"
    assert len(runtime.records) == 0


# ---------------------------------------------------------------------------
# The turn the record admits
# ---------------------------------------------------------------------------


class _NullExecutor:
    async def stream(self, *args: object, **kwargs: object):
        return
        yield  # pragma: no cover - makes this an async generator  # pyright: ignore[reportUnreachable]


class _RecordingRuntime:
    instances: list["_RecordingRuntime"] = []

    def __init__(self, *, definition, services, capability_block) -> None:
        type(self).instances.append(self)

    def bind(self, binding: object) -> None:
        pass

    async def activate(self) -> None:
        pass

    async def get_executor(self) -> _NullExecutor:
        return _NullExecutor()

    async def dispose(self) -> None:
        pass


class _Definition(ReActAgent):
    """A real authored agent: the execution path declares its definitions, and
    every runtime these tests drive is replaced before one is executed."""

    agent_id: str = "rags.sample.echo"
    role: str = "Echo"
    description: str = "Echoes what it is given."
    system_prompt_template: str = "Echo the user briefly."


def delegated_provider(runtime: DelegationRuntime, record: RunRecord):
    runtime.records.admit(record)
    return runtime.provider_for(run_id=record.run_id, agent_id=record.agent_id)


async def run_one_turn(
    monkeypatch, *, credential_provider, context: dict, runtime_cls=None, **kwargs
):
    """Drive the turn generator far enough to capture what it binds."""
    bindings: list[Any] = []
    _RecordingRuntime.instances.clear()
    selected = runtime_cls or _RecordingRuntime
    monkeypatch.setattr(agent_app_module, "ReActRuntime", selected)
    monkeypatch.setattr(agent_app_module, "DeepAgentRuntime", selected)
    monkeypatch.setattr(
        agent_app_module,
        "_build_capability_block",
        lambda *args, **kwargs: None,
    )

    def _capture_services(definition, binding, **service_kwargs):
        bindings.append(binding)
        from fred_sdk.contracts.runtime import RuntimeServices

        return RuntimeServices()

    monkeypatch.setattr(agent_app_module, "_build_runtime_services", _capture_services)
    monkeypatch.setattr(
        agent_app_module, "_build_conversation_filesystem", lambda _: None
    )

    request = agent_app_module._AgentExecuteRequest.model_construct(
        agent_id="rags.sample.echo",
        agent_instance_id=INSTANCE_ID,
        message="hello",
        context={"space_id": SPACE_ID, **context},
        resume_payload=None,
        interrupt_id=None,
        invocation_turns=(),
    )
    owner = kwargs.get("owns_run_record", False)
    if owner:
        request._turn_authority = TurnAuthority(
            turn_binding(_Definition().agent_id), None
        )
    with nullcontext() if owner else active_turn(_Definition().agent_id):
        payloads = [
            payload
            async for payload in agent_app_module._iterate_runtime_event_payloads(
                _Definition(),
                request,
                credential_provider=credential_provider,
                **kwargs,
            )
        ]
    return bindings[0], payloads


@pytest.mark.asyncio
async def test_a_delegated_turn_carries_no_person_token_anywhere_in_its_context(
    monkeypatch,
):
    runtime = install_delegation()
    provider = delegated_provider(
        runtime, RunRecord(run_id="run-7", person_id="alice", agent_id="agent-a")
    )

    binding, _ = await run_one_turn(
        monkeypatch,
        credential_provider=provider,
        context={
            "user_id": "alice",
            "access_token": PERSON_TOKEN,
            "refresh_token": "person-refresh-token",
        },
        access_token=PERSON_TOKEN,
    )

    assert binding.runtime_context.access_token is None
    assert binding.runtime_context.refresh_token is None
    assert PERSON_TOKEN not in str(binding.runtime_context.model_dump())


@pytest.mark.asyncio
async def test_a_turn_with_the_flag_off_still_carries_the_persons_token(monkeypatch):
    binding, _ = await run_one_turn(
        monkeypatch,
        credential_provider=None,
        context={"user_id": "alice", "access_token": PERSON_TOKEN},
        access_token=PERSON_TOKEN,
    )

    assert binding.runtime_context.access_token == PERSON_TOKEN


@pytest.mark.asyncio
async def test_the_owning_turn_releases_its_run_record(monkeypatch):
    runtime = install_delegation()
    provider = delegated_provider(
        runtime, RunRecord(run_id="run-7", person_id="alice", agent_id="agent-a")
    )

    await run_one_turn(
        monkeypatch,
        credential_provider=provider,
        context={"user_id": "alice"},
        owns_run_record=True,
    )

    assert runtime.records.get("run-7") is None


@pytest.mark.asyncio
async def test_a_child_turn_never_releases_the_run_it_shares(monkeypatch):
    runtime = install_delegation()
    provider = delegated_provider(
        runtime, RunRecord(run_id="run-7", person_id="alice", agent_id="agent-a")
    )

    await run_one_turn(
        monkeypatch,
        credential_provider=provider.for_agent("child"),
        context={"user_id": "alice"},
    )

    assert runtime.records.get("run-7") is not None


@pytest.mark.asyncio
async def test_a_run_stopped_by_the_platform_ends_with_a_machine_readable_reason(
    monkeypatch,
):
    """A tool server that cannot be activated under delegation ends the run with
    a reason a client can act on, and a message with nothing upstream in it."""
    runtime = install_delegation()
    provider = delegated_provider(
        runtime, RunRecord(run_id="run-7", person_id="alice", agent_id="agent-a")
    )

    class _RefusingRuntime(_RecordingRuntime):
        async def activate(self) -> None:
            raise DelegationUnavailableError(
                "A tool server this agent uses cannot be activated under delegation."
            )

    _, payloads = await run_one_turn(
        monkeypatch,
        credential_provider=provider,
        context={"user_id": "alice"},
        runtime_cls=_RefusingRuntime,
        owns_run_record=True,
    )

    assert payloads[-1]["kind"] == "execution_error"
    assert payloads[-1]["reason"] == "delegation_unavailable"
    # The sentence is the platform's own, and it is the one the engines emit for
    # this reason: a run stopped at activation reads the same as one stopped
    # mid-turn. The refusal's own detail stays off the event entirely.
    assert payloads[-1]["message"] == (
        "This run was stopped because delegated access is unavailable."
    )
    assert (
        payloads[-1]["message"]
        == terminal_stop_event(DelegationUnavailableError()).message
    )
    assert "tool server" not in payloads[-1]["message"]


@pytest.mark.asyncio
async def test_an_ordinary_crash_still_carries_no_reason(monkeypatch):
    class _CrashingRuntime(_RecordingRuntime):
        async def activate(self) -> None:
            raise RuntimeError("something else broke")

    _, payloads = await run_one_turn(
        monkeypatch,
        credential_provider=None,
        context={"user_id": "alice"},
        runtime_cls=_CrashingRuntime,
    )

    assert payloads[-1]["kind"] == "execution_error"
    assert payloads[-1]["reason"] is None


# ---------------------------------------------------------------------------
# Children and team members
# ---------------------------------------------------------------------------


class SpyProvider(OutboundCredentialProvider):
    """A provider whose derived children are recorded, so a fan-out can be read
    back agent by agent."""

    delegated = True

    def __init__(self, run_id: str = "run-7", agent_id: str = "parent") -> None:
        self.run_id = run_id
        self._agent_id = agent_id
        self.children: list["SpyProvider"] = []

    @property
    def agent_id(self) -> str:
        return self._agent_id

    async def credentials(self, *, override_token: str | None = None):
        return OutboundCredentials(
            parameters={
                GRANT_PARAM_PERSON: "alice",
                GRANT_PARAM_RUN: self.run_id,
                GRANT_PARAM_AGENT: self._agent_id,
            },
            delegated=True,
        )

    def for_agent(self, agent_id: str) -> "SpyProvider":
        child = SpyProvider(run_id=self.run_id, agent_id=agent_id)
        self.children.append(child)
        return child


def invoker(registry: dict[str, Any], provider: OutboundCredentialProvider):
    return agent_app_module.LocalRegistryAgentInvoker(
        execute=lambda *args, **kwargs: (
            agent_app_module._iterate_runtime_event_payloads(*args, **kwargs)
        ),
        registry=registry,
        access_token=None,
        credentials=provider,
    )


def invocation(agent_id: str) -> AgentInvocationRequest:
    return AgentInvocationRequest(
        agent_id=agent_id,
        message="do your part",
        context=invocation_context(
            request_id="r-1",
            correlation_id="c-1",
            actor="alice",
            tenant="default",
            environment=PortableEnvironment.DEV,
            user_id="alice",
            team_id="team-1",
        ),
    )


@pytest.mark.asyncio
async def test_concurrent_children_name_the_admitted_template_on_the_shared_run(
    monkeypatch,
):
    with active_turn("member-1"):
        registry = {"member-1": _Definition() for index in range(1, 4)}
        provider = SpyProvider()
        captured: list[Any] = []

        async def _fake_iterate(definition, request, **kwargs):
            captured.append(kwargs["credential_provider"])
            yield {"kind": "final", "content": "done"}

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        await asyncio.gather(
            *(
                invoker(registry, provider).invoke(invocation("member-1"))
                for index in range(1, 4)
            )
        )

        grants = [await child.credentials() for child in captured]
        assert sorted(grant.parameters[GRANT_PARAM_AGENT] for grant in grants) == [
            "member-1",
            "member-1",
            "member-1",
        ]
        assert {grant.parameters[GRANT_PARAM_RUN] for grant in grants} == {"run-7"}
        assert {grant.parameters[GRANT_PARAM_PERSON] for grant in grants} == {"alice"}


@pytest.mark.asyncio
async def test_a_child_is_handed_the_provider_and_not_a_credential(monkeypatch):
    """The workload token rotates after the child has started; the child's
    next request must carry the change, which a copied string could not."""
    with active_turn("member-1"):
        tokens = StaticWorkloadTokens("workload-token")
        runtime = install_delegation(token_provider=tokens)
        provider = delegated_provider(
            runtime, RunRecord(run_id="run-7", person_id="alice", agent_id="parent")
        )
        captured: list[Any] = []
        started = asyncio.Event()
        release = asyncio.Event()

        async def _fake_iterate(definition, request, **kwargs):
            child = kwargs["credential_provider"]
            captured.append(child)
            before = await child.get_token_lease()
            started.set()
            await release.wait()
            after = await child.get_token_lease()
            captured.append((before.token, after.token))
            yield {"kind": "final", "content": "done"}

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        running = asyncio.create_task(
            invoker({"member-1": _Definition()}, provider).invoke(
                invocation("member-1")
            )
        )
        await started.wait()
        tokens.token = "workload-token-2"
        release.set()
        await running

        assert isinstance(captured[0], DelegatedCredentialProvider)
        assert (await captured[0].credentials()).parameters[GRANT_PARAM_AGENT] == (
            "member-1"
        )
        assert captured[1] == ("workload-token", "workload-token-2")


@pytest.mark.asyncio
async def test_cancelling_the_run_cancels_every_member(monkeypatch):
    with active_turn("member-1"):
        registry = {"member-1": _Definition() for index in range(1, 4)}
        provider = SpyProvider()
        running = asyncio.Event()
        cancelled: list[str] = []

        async def _fake_iterate(definition, request, **kwargs):
            agent_id = kwargs["credential_provider"].agent_id
            try:
                running.set()
                await asyncio.Event().wait()
                yield {"kind": "final", "content": "unreachable"}
            except asyncio.CancelledError:
                cancelled.append(agent_id)
                raise

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        fan_out = asyncio.gather(
            *(
                invoker(registry, provider).invoke(invocation("member-1"))
                for index in range(1, 4)
            )
        )
        await running.wait()
        await asyncio.sleep(0)
        fan_out.cancel()
        with pytest.raises(asyncio.CancelledError):
            await fan_out

        assert sorted(cancelled) == ["member-1"] * 3


@pytest.mark.asyncio
async def test_with_the_flag_off_a_child_reads_the_updated_person_bearer(
    monkeypatch, tmp_path
):
    with active_turn("member-1"):
        captured: list[OutboundCredentials] = []
        runtime_context = RuntimeContext(
            user_id="alice",
            team_id="team-1",
            space_id=SPACE_ID,
            agent_instance_id=INSTANCE_ID,
            access_token="person-token-1",
        )
        binding = BoundRuntimeContext(
            runtime_context=runtime_context,
            portable_context=invocation("member-1").context,
        )

        async def _fake_iterate(definition, request, **kwargs):
            captured.append(await kwargs["credential_provider"].credentials())
            yield {"kind": "final", "content": "done"}

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        monkeypatch.setattr(
            agent_app_module,
            "_build_chat_model_factory",
            lambda config: StaticChatModelFactory(
                ToolFriendlyFakeChatModel(responses=[])
            ),
        )
        definition = _EchoAgent()
        app = agent_app_module.create_agent_app(
            registry={"member-1": definition}, config=_build_test_config(tmp_path)
        )
        with TestClient(app):
            services = agent_app_module._build_runtime_services(
                definition,
                binding,
                registry={"member-1": definition},
                access_token="person-token-1",
            )
            assert services.agent_invoker is not None
            await services.agent_invoker.invoke(invocation("member-1"))
            runtime_context.access_token = "person-token-2"
            await services.agent_invoker.invoke(invocation("member-1"))

        assert [item.authorization for item in captured] == [
            "Bearer person-token-1",
            "Bearer person-token-2",
        ]
        assert all(item.parameters == {} for item in captured)


@pytest.mark.asyncio
async def test_the_run_cancels_an_in_process_child_still_working(monkeypatch):
    """A child that runs inline cannot be cancelled: the run ends while the
    child keeps calling out under an authority the platform has given up."""
    with active_turn("member-1"):
        started = asyncio.Event()
        cancelled: list[str] = []

        async def _fake_iterate(definition, request, **kwargs):
            try:
                started.set()
                await asyncio.Event().wait()
                yield {"kind": "final", "content": "unreachable"}
            except asyncio.CancelledError:
                cancelled.append(kwargs["credential_provider"].agent_id)
                raise

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        with RunScope.open() as scope:
            running = asyncio.create_task(
                invoker({"member-1": _Definition()}, SpyProvider()).invoke(
                    invocation("member-1")
                )
            )
            await started.wait()
            scope.cancel_children()
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(running, timeout=3)

        assert cancelled == ["member-1"]


@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("authority_lost", AuthorityLostError),
        ("cancelled", RunStopError),
        ("delegation_unavailable", DelegationUnavailableError),
    ],
)
@pytest.mark.asyncio
async def test_a_stopped_child_ends_the_parent_on_the_same_reason(
    monkeypatch, reason, expected
):
    """The parent ends typed, on the child's reason — the child's own sentence
    is never handed back as though it were an answer."""
    with active_turn("member-1"):

        async def _fake_iterate(definition, request, **kwargs):
            yield {
                "kind": "execution_error",
                "message": "the child's own sentence",
                "reason": reason,
            }

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        with pytest.raises(RunStopError) as raised:
            await invoker({"member-1": _Definition()}, SpyProvider()).invoke(
                invocation("member-1")
            )

        assert type(raised.value) is expected
        assert raised.value.reason == reason
        assert "the child's own sentence" not in str(raised.value)


@pytest.mark.asyncio
async def test_a_child_failing_on_its_own_is_still_an_error_result(monkeypatch):
    """Only a platform stop ends the parent; an ordinary child failure is still
    something the caller reports back to its model."""
    with active_turn("member-1"):

        async def _fake_iterate(definition, request, **kwargs):
            yield {"kind": "execution_error", "message": "the child could not answer"}

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        result = await invoker({"member-1": _Definition()}, SpyProvider()).invoke(
            invocation("member-1")
        )

        assert result.is_error is True
        assert result.content == "the child could not answer"


@pytest.mark.asyncio
async def test_a_run_starts_as_many_children_at_once_as_its_turn_asks_for(
    monkeypatch,
):
    """No child is refused or held back for being one too many: twelve
    members asked for at once all run at once."""
    with active_turn("member-1"):
        members = 12
        registry = {"member-1": _Definition() for index in range(1, members + 1)}
        provider = SpyProvider()
        running: list[str] = []
        release = asyncio.Event()

        async def _fake_iterate(definition, request, **kwargs):
            running.append(kwargs["credential_provider"].agent_id)
            await release.wait()
            yield {"kind": "final", "content": "done"}

        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
        )

        with RunScope.open():
            fan_out = asyncio.gather(
                *(
                    invoker(registry, provider).invoke(invocation("member-1"))
                    for index in range(1, members + 1)
                )
            )
            for _ in range(200):
                if len(running) == members:
                    break
                await asyncio.sleep(0)

            assert len(running) == members

            release.set()
            results = await asyncio.wait_for(fan_out, timeout=3)

        assert [result.is_error for result in results] == [False] * members


@pytest.mark.asyncio
async def test_a_failure_of_its_own_never_repeats_the_grant(monkeypatch, caplog):
    """An ordinary crash reaches the client as an event: whatever it says about
    the request it failed on, the person it named is not part of it."""
    from fred_core.logs.processors import install_context_capture

    install_context_capture()

    class _CrashingRuntime(_RecordingRuntime):
        async def activate(self) -> None:
            raise RuntimeError(
                "Server error '500' for url "
                "'http://kf.invalid/documents?person=alice&run=run-7&agent=agent-a'"
            )

    runtime = install_delegation()
    provider = delegated_provider(
        runtime, RunRecord(run_id="run-7", person_id="alice", agent_id="agent-a")
    )
    with caplog.at_level(logging.DEBUG, logger=agent_app_module.__name__):
        _, payloads = await run_one_turn(
            monkeypatch,
            credential_provider=provider,
            context={"user_id": "alice"},
            runtime_cls=_CrashingRuntime,
        )

    assert payloads[-1]["kind"] == "execution_error"
    assert "could not initialize" in payloads[-1]["message"]
    reference = payloads[-1]["support_error_ref"]
    assert payloads[-1]["message"].endswith(
        f"Contact support with reference {reference}."
    )
    assert reference in caplog.text
    assert "RuntimeError" in caplog.text
    assert "activate" in caplog.text
    assert "person=alice" not in payloads[-1]["message"]
    assert "run-7" not in payloads[-1]["message"]
    # Admitted opaque identity is diagnostic metadata; exception text and the
    # client-facing failure still cannot repeat URLs, credentials or content.
    emitted = caplog.text
    for canary in ("alice", "run-7", "agent-a", "kf.invalid/documents"):
        assert canary not in emitted
    completed = next(r for r in caplog.records if r.msg == "Agent execution completed")
    assert getattr(completed, "_fred_snapshot").values["user_id"] == "alice"


# ---------------------------------------------------------------------------
# Routes that serve only the person's own credential
# ---------------------------------------------------------------------------


@pytest.fixture
def _restore_security() -> Iterator[None]:
    enabled = oidc.KEYCLOAK_ENABLED
    yield
    oidc.KEYCLOAK_ENABLED = enabled
    initialize_delegation(DelegationConfig())
    set_delegation_runtime(None)


def _own_credential_app(monkeypatch, tmp_path):
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(ToolFriendlyFakeChatModel(responses=[])),
    )
    monkeypatch.setattr(
        oidc,
        "decode_jwt",
        lambda token: KeycloakUser(
            uid="owner-a" if token == "owner-token" else "workload-subject",
            username="synthetic",
            roles=[] if token == "owner-token" else ["service_agent"],
            client_id="browser" if token == "owner-token" else "runtime-client",
            token_issuer="https://issuer.test/realms/fred",
            token_audiences=frozenset({"fred-delegation"}),
            token_type="Bearer",
            caller_roles=(
                frozenset()
                if token == "owner-token"
                else frozenset({"delegation_caller"})
            ),
        ),
    )
    app = agent_app_module.create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=_build_test_config(
            tmp_path,
            user_security_enabled=True,
            act_for_people=True,
            accept_delegated_calls=True,
        ),
    )
    install_delegation_runtime(StaticWorkloadTokens())
    monkeypatch.setattr(agent_app_module, "_authorize_execution_or_raise", AsyncMock())
    return app


def _enable_workload_delegation() -> None:
    initialize_delegation(
        DelegationConfig(act_for_people=True, accept_delegated_calls=True),
        issuers=["https://issuer.test/realms/fred"],
        user_clients=["browser"],
    )


@pytest.mark.parametrize(
    ("method", "path", "request_kwargs"),
    [
        ("GET", "/pod/v1/agents/sessions", {}),
        ("GET", "/pod/v1/agents/sessions/session-a/messages", {}),
        ("DELETE", "/pod/v1/agents/sessions/session-a", {}),
        ("GET", "/pod/v1/agents/checkpoints", {}),
        ("GET", "/pod/v1/agents/checkpoints/session-a", {}),
        ("DELETE", "/pod/v1/agents/checkpoints/session-a", {}),
        ("GET", "/pod/v1/agents/kpi-turns", {}),
        ("GET", "/pod/v1/agents/audit-events", {}),
        (
            "POST",
            "/pod/v1/agents/capabilities/demo_echo/validate-config",
            {"data": {"config": "{}"}},
        ),
        (
            "POST",
            "/pod/v1/agents/capabilities/chat-controls",
            {"json": {"items": []}},
        ),
        (
            "POST",
            "/v1/chat/completions",
            {
                "json": {
                    "model": "rags.sample.echo",
                    "messages": [{"role": "user", "content": "hello"}],
                }
            },
        ),
    ],
)
def test_retained_own_credential_routes_reject_asserted_subject(
    monkeypatch,
    tmp_path,
    _restore_security,
    method: str,
    path: str,
    request_kwargs: dict,
) -> None:
    app = _own_credential_app(monkeypatch, tmp_path)

    with TestClient(app) as client:
        _enable_workload_delegation()
        response = client.request(
            method,
            path,
            params={"person": "owner-a", "run": "run-a", "agent": "rags.sample.echo"},
            headers={"Authorization": "Bearer workload-token"},
            **request_kwargs,
        )

    assert response.status_code == 403
    assert response.json()["detail"] == "requires_own_credential"


# ---------------------------------------------------------------------------
# A refused team permission at managed admission
# ---------------------------------------------------------------------------

REFUSED_PERSON = "person-canary"
REFUSED_TEAM = "team-canary"
REFUSED_INSTANCE = "instance-canary"
REFUSED_SESSION = "session-canary"
REFUSED_RUN = "run-canary"
REFUSED_CANARIES = (
    REFUSED_PERSON,
    REFUSED_TEAM,
    REFUSED_INSTANCE,
    REFUSED_SESSION,
    REFUSED_RUN,
)


@contextmanager
def audit_log() -> Iterator[list[logging.LogRecord]]:
    """Every record written to the audit logger, which never reaches caplog."""
    records: list[logging.LogRecord] = []

    class _Capture(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    audit_logger = logging.getLogger(AUDIT_LOGGER_NAME)
    handler, level = _Capture(), audit_logger.level
    audit_logger.addHandler(handler)
    audit_logger.setLevel(logging.DEBUG)
    try:
        yield records
    finally:
        audit_logger.removeHandler(handler)
        audit_logger.setLevel(level)


def audit_text(records: list[logging.LogRecord]) -> str:
    return repr([{**vars(record), "text": record.getMessage()} for record in records])


def refuse_team_permission(user: Any, permission: Any, team_id: str) -> None:
    """Denies the way the engine does, with the team in the message."""
    raise AuthorizationError(
        user.uid,
        permission.value,
        Resource.TEAM,
        f"Not authorized to {permission.value} team {team_id}",
        actor_uid=user.uid,
        subject_type=Resource.USER,
        subject_id=user.uid,
    )


def refusing_pod(
    monkeypatch,
    tmp_path,
    *,
    act_for_people: bool,
    accept_delegated_calls: bool,
    refusal: Any = None,
    terms_error: HTTPException | None = None,
):
    """A pod with independently controllable permission and terms decisions."""
    if terms_error is not None:
        monkeypatch.setattr(
            pod_security, "_require_accepted", AsyncMock(side_effect=terms_error)
        )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(ToolFriendlyFakeChatModel(responses=[])),
    )
    monkeypatch.setattr(
        oidc,
        "decode_jwt",
        lambda token: (
            KeycloakUser(
                uid=REFUSED_PERSON, username="synthetic", roles=[], client_id="browser"
            )
            if token == PERSON_TOKEN
            else KeycloakUser(
                uid="workload-subject",
                username="synthetic",
                roles=["service_agent"],
                client_id="runtime-client",
                token_issuer="https://issuer.test/realms/fred",
                token_audiences=frozenset({"fred-delegation"}),
                token_type="Bearer",
                caller_roles=frozenset({"delegation_caller"}),
            )
        ),
    )
    engine = SimpleNamespace(
        get_client=AsyncMock(),
        close=AsyncMock(),
        requires_active_accounts=act_for_people,
        enabled=True,
        validate_account_status_model=AsyncMock(),
        require_active_account=AsyncMock(),
        check_user_team_permission_or_raise=AsyncMock(side_effect=refusal),
    )
    app = agent_app_module.create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=_build_test_config(
            tmp_path,
            user_security_enabled=True,
            act_for_people=act_for_people,
            accept_delegated_calls=accept_delegated_calls,
        ),
    )
    return app, engine


def refused_execution(
    monkeypatch, app, *, accept_delegated_calls: bool
) -> tuple[Any, list[logging.LogRecord], list[dict[str, object]]]:
    """Post one managed run and return the response, the audit log and the pod view."""
    admissions: list[Any] = []
    admit = agent_app_module._admission_credentials

    def _spy(*args: Any) -> Any:
        admissions.append(args)
        return admit(*args)

    monkeypatch.setattr(agent_app_module, "_admission_credentials", _spy)
    with TestClient(app) as client:
        grant: dict[str, str] = {}
        bearer = PERSON_TOKEN
        if accept_delegated_calls:
            _enable_workload_delegation()
            grant = {
                GRANT_PARAM_PERSON: REFUSED_PERSON,
                GRANT_PARAM_RUN: REFUSED_RUN,
                GRANT_PARAM_AGENT: REFUSED_INSTANCE,
            }
            bearer = "workload-token"
        with audit_log() as records:
            response = client.post(
                "/pod/v1/agents/execute",
                params=grant,
                json={
                    "agent_instance_id": REFUSED_INSTANCE,
                    "input": "hello",
                    "session_id": REFUSED_SESSION,
                    "runtime_context": {"team_id": REFUSED_TEAM},
                },
                headers={"Authorization": f"Bearer {bearer}"},
            )
        pod_view = [
            dict(event) for event in get_pod_container_from_app(app).audit_events_buffer
        ]
    delegation = get_delegation_runtime()
    assert admissions == []
    assert delegation is not None and len(delegation.records) == 0
    return response, records, pod_view


@pytest.mark.parametrize(
    ("act_for_people", "accept_delegated_calls"),
    [(False, False), (True, False), (True, True)],
    ids=["delegation-off", "act-for-people", "accept-delegated-calls"],
)
def test_missing_canonical_space_is_refused_before_permission_resolution(
    monkeypatch,
    tmp_path,
    _restore_security,
    act_for_people: bool,
    accept_delegated_calls: bool,
) -> None:
    app, engine = refusing_pod(
        monkeypatch,
        tmp_path,
        act_for_people=act_for_people,
        accept_delegated_calls=accept_delegated_calls,
        refusal=refuse_team_permission,
    )

    response, records, pod_view = refused_execution(
        monkeypatch, app, accept_delegated_calls=accept_delegated_calls
    )

    assert response.status_code == 422
    errors = response.json()["detail"]
    assert len(errors) == 1
    assert errors[0]["type"] == "value_error"
    assert "runtime_context.space_id is required" in errors[0]["msg"]
    assert not [r for r in records if getattr(r, "audit_event", None) == "rebac_denied"]
    assert not [e for e in pod_view if e["audit_event"] == "rebac_denied"]
    for canary in REFUSED_CANARIES:
        assert canary not in audit_text(records)
        assert canary not in repr(pod_view)


@pytest.mark.parametrize(
    ("unavailable", "status_code", "cause"),
    [(False, 403, "user_not_accept_gcu"), (True, 503, "terms_acceptance_unavailable")],
    ids=["refused", "unavailable"],
)
def test_a_terms_decision_at_managed_admission_is_not_a_permission_audit(
    monkeypatch,
    tmp_path,
    _restore_security,
    unavailable: bool,
    status_code: int,
    cause: str,
) -> None:
    app, engine = refusing_pod(
        monkeypatch,
        tmp_path,
        act_for_people=True,
        accept_delegated_calls=False,
        terms_error=HTTPException(status_code, cause),
    )

    response, records, pod_view = refused_execution(
        monkeypatch, app, accept_delegated_calls=False
    )

    assert response.status_code == status_code
    assert response.json()["detail"] == cause
    terms = cast(AsyncMock, pod_security._require_accepted)
    assert terms.await_args is not None
    assert terms.await_args.args[1].uid == REFUSED_PERSON
    assert not [r for r in records if getattr(r, "audit_event", None) == "rebac_denied"]
    assert not [e for e in pod_view if e["audit_event"] == "rebac_denied"]


@pytest.mark.parametrize(
    ("fields", "outcome", "reason"),
    [
        (
            {"outcome": "rejected", "reason": "permission_refused"},
            "rejected",
            "permission_refused",
        ),
        (
            {
                "outcome": "Rejected",
                "reason": f"Not authorized to use team {REFUSED_TEAM}",
                "user_id": REFUSED_PERSON,
            },
            "rejected",
            "rebac_denied",
        ),
    ],
    ids=["codes-kept", "free-text-replaced"],
)
def test_under_delegation_an_audit_event_keeps_only_bounded_codes(
    fields: dict[str, object], outcome: str, reason: str
) -> None:
    install_delegation()
    container = Container()

    with audit_log() as records:
        agent_app_module._emit_audit_event(
            container, "warning", "rebac_denied", **fields
        )

    assert [
        {key: value for key, value in event.items() if key != "ts"}
        for event in container.audit_events_buffer
    ] == [{"audit_event": "rebac_denied", "outcome": outcome, "reason": reason}]
    assert [(vars(r)["outcome"], vars(r)["reason"]) for r in records] == [
        (outcome, reason)
    ]
    assert REFUSED_TEAM not in audit_text(records)
    assert REFUSED_PERSON not in audit_text(records)
