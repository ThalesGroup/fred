# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Agent delegation (#3799): a callee runs isolated, bounded and depth 1."""

import asyncio
import dataclasses
import json
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from conftest import MockIdentityProvider
from fred_core.history.history_schema import (
    ToolFailure,
    ToolFailureCode,
    make_user_text,
)
from fred_core.history.postgres_history_store import (
    PostgresHistoryStore,
    create_history_schema,
)
from fred_core.security.delegation import DelegationConfig
from fred_core.store import VectorSearchHit
from fred_runtime.app import agent_app, agent_delegation
from fred_runtime.app.agent_delegation import (
    ANSWER_CHAR_LIMIT,
    AgentDelegationService,
    CalleeRefused,
    CalleeRequest,
    child_session_id,
)
from fred_runtime.app.conversation_trace import _ACTIVE_CAPTURE
from fred_runtime.app.conversation_trace_otel import _TRACE_SEED
from fred_runtime.common.outbound_credentials import (
    DelegatedCredentialProvider,
    DelegationRuntime,
    RunRecord,
)
from fred_runtime.react.middleware.frame import build_react_platform_middleware_frame
from fred_runtime.react.middleware.hitl import DeepChildHitlMiddleware
from fred_runtime.react.react_stream_adapter import merge_sources
from fred_runtime.runtime_context import (
    RuntimeConfig,
    RuntimeContext,
    set_runtime_context,
)
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.run_scope import (
    RunScope,
    enter_nested_run,
    in_nested_run,
)
from fred_runtime.runtime_support.tool_approval import GatedToolCall
from fred_runtime.runtime_support.tool_capture import active_tool_capture
from fred_runtime.runtime_support.tool_execution import (
    describe_failure,
    result_failure,
)
from fred_sdk.authoring import ReActAgent
from fred_sdk.contracts.agent_delegation import DelegationBrief
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    FailureReason,
    Mention,
    PortableContext,
    PortableEnvironment,
)
from fred_sdk.contracts.context import RuntimeContext as TurnContext
from fred_sdk.contracts.models import ToolApprovalPolicy
from sqlalchemy.ext.asyncio import create_async_engine
from weaver_fixtures import INSTANCE_ID, SPACE_ID, active_turn

PERSON = "alice"
CALLER = INSTANCE_ID
CALLEE = "00000000-0000-0000-0000-0000000000c1"
PARENT_SESSION = "00000000-0000-0000-0000-0000000000a1"
BRIEF = DelegationBrief(objective="Check clause 4.", expected_output="A verdict.")


def reduce_payloads(payloads, **kwargs):
    reducer = agent_delegation.CalleeResultReducer()
    for payload in payloads:
        reducer.accept(payload)
    return reducer.result(**kwargs)


def stream_runner(runner):
    async def stream(request):
        for payload in await runner(request):
            yield payload

    return stream


async def collect_runner(request, **kwargs):
    return [
        payload async for payload in agent_app._run_delegated_callee(request, **kwargs)
    ]


class Pod:
    """A caller turn of `alice` with a live delegated run record and a fake CP."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, *, cp_status: int = 201):
        identity = MockIdentityProvider(monkeypatch, *(["workload"] * 20))
        self.delegation = DelegationRuntime(
            config=DelegationConfig(act_for_people=True),
            token_provider=identity.provider,
        )
        self.delegation.records.admit(
            RunRecord(run_id="run", person_id=PERSON, agent_id=CALLER)
        )
        self.credentials = DelegatedCredentialProvider(
            runtime=self.delegation, run_id="run", agent_id=CALLER
        )
        self.requests: list[httpx.Request] = []
        self.cp_status = cp_status
        self.client = httpx.AsyncClient(transport=httpx.MockTransport(self._cp))
        context = RuntimeContext(
            RuntimeConfig(
                knowledge_flow_url="https://kf.invalid",
                service_name="pod",
                control_plane_url="https://cp.invalid/api",
                control_plane_http_client=self.client,
            )
        )
        monkeypatch.setattr(agent_delegation, "get_runtime_context", lambda: context)
        self.binding = cast(
            BoundRuntimeContext,
            SimpleNamespace(
                runtime_context=SimpleNamespace(
                    session_id=PARENT_SESSION,
                    space_id=SPACE_ID,
                    exchange_id="exchange-1",
                    user_id=PERSON,
                    language="fr",
                    agent_instance_id=CALLER,
                )
            ),
        )

    def _cp(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path.endswith("/profiles"):
            # Like Control Plane, only the requested agents come back; all of
            # them when none is named.
            wanted = json.loads(request.content)["agent_instance_ids"]
            return httpx.Response(
                200,
                json=[
                    item
                    for item in self.profiles
                    # A malformed item without an id still comes back.
                    if not wanted or item.get("agent_instance_id") in {*wanted, None}
                ],
            )
        if self.cp_text is not None:
            return httpx.Response(self.cp_status, text=self.cp_text)
        if self.cp_status == 409:
            return httpx.Response(409, json=self.cp_conflict)
        return httpx.Response(
            self.cp_status,
            json={
                "agent_display_name": self.callee_name,
                "session_id": "x",
                "agent_space_id": self.callee_space,
            },
        )

    # The callee's own space, as Control Plane records it on the child.
    callee_space = SPACE_ID
    callee_name: object = "Legal"
    # A refused child conversation's problem body.
    cp_conflict: object = {"code": "agent_capability_pending"}
    # A child-conversation body that is not JSON.
    cp_text: str | None = None

    profiles: list[dict[str, Any]] = [
        {
            "agent_instance_id": CALLEE,
            "display_name": "Legal",
            "description": None,
            "runtime_id": "pod",
        },
        {
            "agent_instance_id": "other",
            "display_name": "Elsewhere",
            "description": None,
            "runtime_id": "another-pod",
        },
        {
            "agent_instance_id": CALLER,
            "display_name": "Writer",
            "description": None,
            "runtime_id": "pod",
        },
    ]

    def port(self, runner, **kwargs: Any):
        return AgentDelegationService(stream_runner(runner), **kwargs).bind(
            self.binding, self.credentials
        )


def final(content: str, **extra: Any) -> list[dict[str, Any]]:
    return [{"kind": "final", "content": content, **extra}]


@pytest.mark.asyncio
async def test_a_callee_runs_in_its_own_scope_detached_from_the_caller_trace(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)
    seen: dict[str, Any] = {}

    async def runner(request: CalleeRequest) -> list[dict[str, Any]]:
        seen["scope"] = RunScope.current()
        seen["nested"] = in_nested_run()
        seen["capture"] = _ACTIVE_CAPTURE.get()
        seen["tool"] = active_tool_capture.get()
        seen["seed"] = _TRACE_SEED.get()
        seen["request"] = request
        seen["task"] = asyncio.current_task()
        # The callee opens its own scope instead of joining the caller's.
        with RunScope.open() as own:
            seen["own"] = own
        return final("Clause 4 is fine.", sources=[{"uid": "d1", "title": "Contract"}])

    with RunScope.open() as caller_scope:
        _ACTIVE_CAPTURE.set(cast(Any, "caller-capture"))
        active_tool_capture.set(cast(Any, "caller-tool"))
        _TRACE_SEED.set("caller-seed")
        result = await pod.port(runner).delegate(
            agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
        )
        # The caller's own context is untouched by the callee's reset.
        assert _ACTIVE_CAPTURE.get() == "caller-capture"
        assert _TRACE_SEED.get() == "caller-seed"
        assert not in_nested_run()
        assert RunScope.current() is caller_scope

    assert seen["scope"] is None and seen["own"] is not caller_scope
    assert seen["nested"] is True
    assert (seen["capture"], seen["tool"], seen["seed"]) == (None, None, None)
    request = seen["request"]
    assert isinstance(request.credentials, DelegatedCredentialProvider)
    assert request.credentials.run_id == "run"
    assert request.credentials.agent_id == CALLEE
    # The runtime names the caller and the user's language in the brief it sends.
    assert request.message.startswith("Writer, another agent of your space, asks you")
    assert "Answer in the user's language (fr)." in request.message
    assert "Request:\nCheck clause 4." in request.message
    assert result.status == "done"
    assert result.answer == "Clause 4 is fine."
    assert result.agent_name == "Legal"
    # A hit the callee never read is not cited.
    assert result.sources == ()
    assert result.child_session_id == child_session_id(
        PARENT_SESSION, "exchange-1", "call-1"
    )
    # The child conversation is opened for the caller agent, idempotent per call.
    create = pod.requests[0]
    assert create.url.path.endswith(f"/sessions/{PARENT_SESSION}/children")
    assert create.url.params["agent"] == CALLER
    assert create.url.params["person"] == PERSON
    body = json.loads(create.content)
    assert body["parent_exchange_id"] == "exchange-1"
    assert body["session_id"] == result.child_session_id
    assert body["agent_instance_id"] == CALLEE
    # A callee of the same space is admitted there.
    assert (request.space_id, request.agent_space_id) == (SPACE_ID, SPACE_ID)


@pytest.mark.asyncio
async def test_a_team_callee_is_admitted_in_its_own_space_for_a_project_conversation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)
    team = "00000000-0000-0000-0000-0000000000f1"
    pod.callee_space = team
    seen: dict[str, CalleeRequest] = {}

    async def runner(request: CalleeRequest) -> list[dict[str, Any]]:
        seen["request"] = request
        return final("Done.")

    with RunScope.open():
        result = await pod.port(runner).delegate(
            agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
        )
    assert result.status == "done"
    request = seen["request"]
    # The child conversation stays in the caller's space; the callee works in its own.
    assert pod.requests[0].url.path.startswith(f"/api/spaces/{SPACE_ID}/sessions/")
    assert (request.space_id, request.agent_space_id) == (SPACE_ID, team)
    assert request.message.startswith("Writer, another agent of another space, asks")


@pytest.mark.asyncio
async def test_ending_the_caller_run_cancels_the_callee(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("INFO")
    pod = Pod(monkeypatch)
    started, cancelled = asyncio.Event(), asyncio.Event()

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return []

    with RunScope.open() as caller_scope:
        call = asyncio.create_task(
            pod.port(runner).delegate(
                agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
            )
        )
        await started.wait()
        caller_scope.cancel_children()
        with pytest.raises(asyncio.CancelledError):
            await call
    assert cancelled.is_set()
    cancelled_logs = [
        message for message in caplog.messages if "reason=cancelled" in message
    ]
    assert len(cancelled_logs) == 1
    assert f"parent_session_id={PARENT_SESSION}" in cancelled_logs[0]
    assert f"callee_agent_id={CALLEE}" in cancelled_logs[0]
    assert BRIEF.objective not in cancelled_logs[0]


@pytest.mark.parametrize(
    ("outcome", "status", "reason"),
    [
        (CalleeRefused("busy", "callee_busy"), "busy", "callee_busy"),
        (
            CalleeRefused("failed", "agent_configuration_changed"),
            "failed",
            "agent_configuration_changed",
        ),
        (TimeoutError(), "timed_out", "timeout"),
        (AuthorityLostError(), "failed", "authority_lost"),
        (RuntimeError("boom"), "failed", "callee_error"),
        (
            [{"kind": "execution_error", "reason": "cancelled", "message": "x"}],
            "failed",
            "cancelled",
        ),
        (
            [{"kind": "awaiting_human", "request": {"question": "Which contract?"}}],
            "needs_input",
            "human_input_required",
        ),
    ],
)
@pytest.mark.asyncio
async def test_every_callee_stop_is_a_result_and_never_ends_the_caller(
    monkeypatch: pytest.MonkeyPatch, outcome: Any, status: str, reason: str | None
) -> None:
    pod = Pod(monkeypatch)

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    with RunScope.open():
        result = await pod.port(runner).delegate(
            agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
        )
    assert (result.status, result.reason) == (status, reason)
    if status == "needs_input":
        assert result.answer == "Which contract?"
    record = pod.delegation.records.get("run")
    assert record is not None and not record.terminal


@pytest.mark.asyncio
async def test_a_long_answer_is_capped_and_flagged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        return final("x" * (ANSWER_CHAR_LIMIT + 10))

    result = await pod.port(runner).delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
    )
    assert result.truncated and len(result.answer) == ANSWER_CHAR_LIMIT


@pytest.mark.asyncio
async def test_a_refused_child_conversation_is_a_failed_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch, cp_status=409)

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        raise AssertionError("no callee may run without its conversation")

    result = await pod.port(runner).delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
    )
    assert (result.status, result.reason) == ("failed", "agent_capability_pending")


@pytest.mark.parametrize(
    ("problem", "reason"),
    [
        # Control Plane holds the limit per user message, across resumes.
        ({"code": "call_limit_reached"}, "call_limit_reached"),
        ({"code": 7}, "callee_unavailable"),
        ({"code": ""}, "callee_unavailable"),
        ({}, "callee_unavailable"),
    ],
)
@pytest.mark.asyncio
async def test_a_conflict_reason_is_its_code_only_when_it_is_one(
    monkeypatch: pytest.MonkeyPatch, problem: object, reason: str
) -> None:
    pod = Pod(monkeypatch, cp_status=409)
    pod.cp_conflict = problem

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        raise AssertionError("no callee may run without its conversation")

    result = await pod.port(runner).delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
    )
    assert (result.status, result.reason) == ("failed", reason)


@pytest.mark.parametrize(
    ("cp_status", "reason"),
    [
        (404, "agent_not_callable"),
        (403, "callee_unavailable"),
        (500, "callee_unavailable"),
    ],
)
@pytest.mark.asyncio
async def test_an_out_of_reach_callee_is_not_callable_rather_than_unavailable(
    monkeypatch: pytest.MonkeyPatch, cp_status: int, reason: str
) -> None:
    pod = Pod(monkeypatch, cp_status=cp_status)

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        raise AssertionError("no callee may run without its conversation")

    result = await pod.port(runner).delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
    )
    assert (result.status, result.reason) == ("failed", reason)


@pytest.mark.asyncio
async def test_a_callee_name_that_is_not_text_is_unknown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)
    pod.callee_name = {"en": "Legal"}

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        return final("ok")

    result = await pod.port(runner).delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
    )
    assert (result.status, result.agent_name) == ("done", None)


@pytest.mark.parametrize("cp_status", [201, 409])
@pytest.mark.asyncio
async def test_a_child_conversation_answer_that_is_not_json_is_a_failed_result(
    monkeypatch: pytest.MonkeyPatch, cp_status: int
) -> None:
    pod = Pod(monkeypatch, cp_status=cp_status)
    pod.cp_text = "<html>"

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        raise AssertionError("no callee may run without its conversation")

    result = await pod.port(runner).delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="call-1"
    )
    assert (result.status, result.reason) == ("failed", "callee_unavailable")


def test_the_child_title_is_the_objective_on_one_line_cut_at_a_word() -> None:
    assert agent_delegation.child_title("  Check\n\nclause\t4.  ") == "Check clause 4."
    long = "word " * 40
    title = agent_delegation.child_title(long)
    assert len(title) <= 120 and title.endswith("word")
    assert agent_delegation.child_title("x" * 200) == "x" * 120
    # Plain text: no Markdown marks, file names keep their underscores.
    assert (
        agent_delegation.child_title(
            '- Relire **"[QA] Fiche"**\n## Puis `vérifier` a_b'
        )
        == 'Relire "[QA] Fiche" Puis vérifier a_b'
    )


@pytest.mark.asyncio
async def test_parallel_calls_all_name_the_caller(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)
    messages: list[str] = []

    async def runner(request: CalleeRequest) -> list[dict[str, Any]]:
        messages.append(request.message)
        return final("ok")

    port = pod.port(runner)
    read_profiles = port.profiles

    async def slow_profiles(ids: list[str]) -> Any:
        # Control Plane answers over the network: the other call runs meanwhile.
        await asyncio.sleep(0.01)
        return await read_profiles(ids)

    monkeypatch.setattr(port, "profiles", slow_profiles)
    await asyncio.gather(
        *(
            port.delegate(agent_instance_id=CALLEE, brief=BRIEF, call_id=f"c{i}")
            for i in range(2)
        )
    )
    # The second call waits for the name the first one is reading.
    assert len(messages) == 2
    assert all(message.startswith("Writer, ") for message in messages)


@pytest.mark.parametrize("turn_start_read", [True, False])
@pytest.mark.asyncio
async def test_a_turn_reads_profiles_once_whatever_its_calls(
    monkeypatch: pytest.MonkeyPatch, turn_start_read: bool
) -> None:
    pod = Pod(monkeypatch)
    messages: list[str] = []

    async def runner(request: CalleeRequest) -> list[dict[str, Any]]:
        messages.append(request.message)
        return final("ok")

    port = pod.port(runner)
    if turn_start_read:
        # The capability's turn-start read: the caller is not among the callees.
        profiles = await port.profiles([CALLEE])
        assert [p.agent_instance_id for p in profiles] == [CALLEE]
    await asyncio.gather(
        *(
            port.delegate(agent_instance_id=CALLEE, brief=BRIEF, call_id=f"c{i}")
            for i in range(3)
        )
    )
    reads = [r for r in pod.requests if r.url.path.endswith("/profiles")]
    assert len(reads) == 1
    assert len(messages) == 3
    assert all(message.startswith("Writer, ") for message in messages)


@pytest.mark.asyncio
async def test_a_turn_makes_at_most_three_calls_two_at_a_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)
    running = 0
    peak = 0

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.01)
        running -= 1
        return final("ok")

    port = pod.port(runner)
    results = await asyncio.gather(
        *(
            port.delegate(agent_instance_id=CALLEE, brief=BRIEF, call_id=f"c{i}")
            for i in range(4)
        )
    )
    assert peak == 2
    assert [r.status for r in results].count("done") == 3
    assert [r.reason for r in results].count("call_limit_reached") == 1


@pytest.mark.asyncio
async def test_a_saturated_pod_answers_busy_instead_of_queueing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)
    release = asyncio.Event()

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        await release.wait()
        return final("ok")

    service = AgentDelegationService(stream_runner(runner), max_nested_runs=1)
    first_turn = service.bind(pod.binding, pod.credentials)
    second_turn = service.bind(pod.binding, pod.credentials)
    first = asyncio.create_task(
        first_turn.delegate(agent_instance_id=CALLEE, brief=BRIEF, call_id="a")
    )
    await asyncio.sleep(0.01)
    busy = await second_turn.delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="b"
    )
    release.set()
    assert (busy.status, busy.reason) == ("busy", "pod_saturated")
    assert (await first).status == "done"
    # The slot is released: the pod accepts the next call.
    again = await second_turn.delegate(
        agent_instance_id=CALLEE, brief=BRIEF, call_id="c"
    )
    assert again.status == "done"


@pytest.mark.asyncio
async def test_profiles_offer_only_callees_this_runtime_can_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        return []

    profiles = await pod.port(runner).profiles([CALLEE, "other"])
    assert [p.agent_instance_id for p in profiles] == [CALLEE]
    # A malformed item is skipped; the others are still offered.
    pod.profiles = [
        {"display_name": "No id", "runtime_id": "pod"},
        {"agent_instance_id": "nameless", "runtime_id": "pod"},
        {"agent_instance_id": "odd", "display_name": 3, "runtime_id": "pod"},
        *pod.profiles[:1],
        {
            "agent_instance_id": "described",
            "display_name": "Described",
            "description": ["not", "text"],
            "runtime_id": "pod",
        },
    ]
    profiles = await pod.port(runner).profiles([CALLEE, "nameless", "odd", "described"])
    assert [(p.agent_instance_id, p.description) for p in profiles] == [
        (CALLEE, None),
        ("described", None),
    ]
    assert pod.requests[0].url.params["agent"] == CALLER


@pytest.mark.asyncio
async def test_available_agents_are_every_runnable_one_but_the_caller_read_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)

    async def runner(_request: CalleeRequest) -> list[dict[str, Any]]:
        return []

    port = pod.port(runner)
    for _ in range(2):
        available = await port.available()
        assert [p.agent_instance_id for p in available] == [CALLEE]
    reads = [r for r in pod.requests if r.url.path.endswith("/profiles")]
    assert len(reads) == 1
    assert json.loads(reads[0].content) == {"agent_instance_ids": []}


@pytest.mark.asyncio
async def test_a_callee_never_ends_or_releases_the_caller_run_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pod = Pod(monkeypatch)

    async def callee() -> None:
        enter_nested_run()
        agent_app._mark_run_terminal(pod.credentials)
        agent_app._discard_run_record(pod.credentials)

    await asyncio.create_task(callee())
    record = pod.delegation.records.get("run")
    assert record is not None and not record.terminal


class _Template(ReActAgent):
    agent_id: str = "template"
    role: str = "Assistant"
    description: str = "Example"
    system_prompt_template: str = "Answer."


def _binding() -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=TurnContext(
            user_id=PERSON, session_id="s", space_id=SPACE_ID, agent_instance_id=CALLER
        ),
        portable_context=PortableContext(
            request_id="r",
            correlation_id="c",
            actor=PERSON,
            tenant=SPACE_ID,
            environment=PortableEnvironment.DEV,
        ),
    )


@pytest.mark.asyncio
async def test_only_a_top_level_run_is_offered_delegation(
    restore_pod_security: None,
) -> None:
    port = object()
    set_runtime_context(
        RuntimeContext(
            RuntimeConfig(
                knowledge_flow_url="https://kf.invalid",
                agent_delegation_factory=lambda _binding, _credentials: cast(Any, port),
            )
        )
    )
    definition = _Template()

    def services() -> object:
        with active_turn(definition.agent_id, session="s"):
            return agent_app._build_runtime_services(
                definition, _binding()
            ).agent_delegation

    async def nested() -> object:
        enter_nested_run()
        return services()

    assert services() is port
    assert await asyncio.create_task(nested()) is None


@pytest.mark.asyncio
async def test_a_callee_frame_hides_gated_tools_instead_of_asking_a_human() -> None:
    def frame() -> list[Any]:
        return build_react_platform_middleware_frame(
            binding=_binding(),
            approval_policy=ToolApprovalPolicy(),
            available_tool_names=(),
            tracer=None,
            kpi=None,
            max_history_messages=None,
        )

    async def nested() -> list[Any]:
        enter_nested_run()
        return frame()

    assert not any(isinstance(m, DeepChildHitlMiddleware) for m in frame())
    assert any(
        isinstance(m, DeepChildHitlMiddleware)
        for m in await asyncio.create_task(nested())
    )


@pytest.mark.asyncio
async def test_the_runner_maps_admission_refusals_and_reads_the_callee_stream(
    monkeypatch: pytest.MonkeyPatch, restore_pod_security: None
) -> None:
    from fastapi import HTTPException

    request = CalleeRequest(
        agent_instance_id=CALLEE,
        session_id="child",
        user_id=PERSON,
        space_id=SPACE_ID,
        message="brief",
        language=None,
        credentials=cast(Any, None),
    )
    container = cast(Any, SimpleNamespace(get_control_plane_http_client=lambda: None))
    set_runtime_context(
        RuntimeContext(RuntimeConfig(knowledge_flow_url="https://kf.invalid"))
    )

    async def refuse(**_kwargs: Any) -> Any:
        raise HTTPException(
            status_code=409, detail={"code": "agent_configuration_changed"}
        )

    monkeypatch.setattr(agent_app, "_resolve_agent_instance", refuse)
    with pytest.raises(CalleeRefused) as refused:
        await collect_runner(
            request, container=container, registry={}, capability_registry=None
        )
    assert (refused.value.status, refused.value.reason) == (
        "failed",
        "agent_configuration_changed",
    )

    async def resolve(**_kwargs: Any) -> Any:
        return SimpleNamespace(
            definition=_Template(),
            tuning=None,
            team_settings={},
            platform_prompt="",
            trace_eligible=None,
        )

    async def busy(*_args: Any) -> None:
        raise HTTPException(status_code=409, detail={"code": "conversation_busy"})

    monkeypatch.setattr(agent_app, "_resolve_agent_instance", resolve)
    monkeypatch.setattr(agent_app, "_take_active_turn", busy)
    with pytest.raises(CalleeRefused) as refused:
        await collect_runner(
            request, container=container, registry={}, capability_registry=None
        )
    assert (refused.value.status, refused.value.reason) == ("busy", "callee_busy")

    async def take(*_args: Any) -> None:
        return None

    async def claim(*_args: Any) -> bool:
        return True

    async def stream(*_args: Any, **kwargs: Any):
        assert kwargs["prewritten_initial"] is True
        yield {"kind": "final", "content": "ok"}

    monkeypatch.setattr(agent_app, "_take_active_turn", take)
    monkeypatch.setattr(agent_app, "_claim_initial_opening", claim)
    monkeypatch.setattr(agent_app, "_execute_turn", stream)
    payloads = await collect_runner(
        request, container=container, registry={}, capability_registry=None
    )
    assert payloads == [{"kind": "final", "content": "ok"}]

    # A callee of an ancestor space runs in the caller's space, which holds its
    # conversation: it is admitted there, not in its own team.
    admitted: dict[str, Any] = {}

    async def resolve_in(**kwargs: Any) -> Any:
        admitted.update(kwargs["request"].context)
        return await resolve()

    monkeypatch.setattr(agent_app, "_resolve_agent_instance", resolve_in)
    team = "00000000-0000-0000-0000-0000000000f1"
    await collect_runner(
        dataclasses.replace(request, agent_space_id=team),
        container=container,
        registry={},
        capability_registry=None,
    )
    assert (admitted["space_id"], admitted["session_id"]) == (
        request.space_id,
        "child",
    )


@pytest.mark.asyncio
async def test_a_resume_keeps_the_mentions_of_its_stored_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        await create_history_schema(engine)
        store = PostgresHistoryStore(engine)
        mentioned = [Mention(kind="agent", id=CALLEE)]
        await store.save(
            PARENT_SESSION,
            [
                make_user_text(
                    PARENT_SESSION, "exchange-1", 0, "Ask Legal", mentions=mentioned
                ),
                make_user_text(PARENT_SESSION, "exchange-2", 1, "Later"),
            ],
            PERSON,
        )
        context = RuntimeContext(
            RuntimeConfig(
                knowledge_flow_url="https://kf.invalid",
                service_name="pod",
                history_store=store,
            )
        )
        monkeypatch.setattr(agent_app, "get_runtime_context", lambda: context)

        def resume(*client_mentions: Mention) -> agent_app._AgentExecuteRequest:
            return agent_app._AgentExecuteRequest(
                agent_instance_id=CALLER,
                resume_payload={"approved": True},
                context={
                    "session_id": PARENT_SESSION,
                    "user_id": PERSON,
                    "mentions": [m.model_dump() for m in client_mentions],
                },
            )

        async def mentions(
            request: agent_app._AgentExecuteRequest, exchange_id: str
        ) -> list[Mention] | None:
            return await agent_app._run_mentions(
                request, request.context or {}, exchange_id
            )

        # The resume sends no mentions: the stored message's still apply.
        assert await mentions(resume(), "exchange-1") == mentioned
        # A client-sent mention on resume cannot widen the stored set.
        widened = resume(*mentioned, Mention(kind="agent", id="other"))
        assert await mentions(widened, "exchange-1") == mentioned
        assert await mentions(resume(*mentioned), "exchange-2") is None
        # A new message reads its own.
        sent = agent_app._AgentExecuteRequest(
            agent_instance_id=CALLER,
            message="Ask Legal",
            context={"mentions": [m.model_dump() for m in mentioned]},
        )
        assert await mentions(sent, "exchange-3") == mentioned
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_the_turn_port_reads_the_mentions_of_its_own_message() -> None:
    # Only agent mentions; the capability intersects them with its allowlist.
    binding = _binding()
    service = AgentDelegationService(cast(Any, None))
    assert service.bind(binding, None).mentioned_agent_ids == ()
    mentioned = binding.model_copy(
        update={
            "runtime_context": binding.runtime_context.model_copy(
                update={
                    "mentions": [
                        Mention.model_validate(
                            {
                                "kind": "agent",
                                "id": CALLER,
                                "occurrences": [
                                    {"name": "Misleading label", "draft_offset": 99}
                                ],
                            }
                        ),
                        Mention(kind="wiki_page", id="page"),
                        Mention(kind="agent", id="other"),
                    ]
                }
            )
        }
    )
    assert service.bind(mentioned, None).mentioned_agent_ids == (CALLER, "other")


def test_the_brief_carries_context_and_reads_without_a_known_caller() -> None:
    brief = DelegationBrief(
        objective="Check clause 4.",
        context="The user pasted: clause 4 ...",
        expected_output="A verdict.",
    )
    message = agent_delegation.callee_message(brief)
    assert message.startswith("Another agent of your space asks you")
    assert "goes back to that agent" in message
    assert "Context:\nThe user pasted: clause 4 ..." in message
    assert "Answer in the user's language" not in message
    # The request comes last, right before the expected output.
    assert message.index("Context:") < message.index("Request:")
    assert message.index("Request:") < message.index("Expected output:")


def test_the_brief_names_documents_and_sends_the_callee_to_its_tools_first() -> None:
    brief = DelegationBrief(
        objective="What do you think of this image?",
        documents="images-stats-1.png (uid 42)",
        expected_output="An opinion.",
    )
    message = agent_delegation.callee_message(brief)
    assert "Documents:\nimages-stats-1.png (uid 42)" in message
    assert message.index("Documents:") < message.index("Request:")
    assert message.index("Request:") < message.index("Expected output:")
    assert "When your tools can find or check" in message
    assert "only after reading it" in message
    # A callee has no delegate tool, whatever its own instructions say.
    assert "You cannot call other agents in this conversation" in message
    assert "which agent could provide it" in message


@pytest.mark.parametrize(
    ("category", "reason"),
    [
        ("http_429", "callee_rate_limited"),
        ("timeout_or_connection", "callee_connection_failed"),
        ("http_5xx", "callee_failed"),
        (None, "callee_failed"),
    ],
)
def test_a_transient_callee_failure_keeps_its_cause(category, reason) -> None:
    payloads: list[dict[str, Any]] = [
        {
            "kind": "execution_error",
            "message": "The model provider is busy.",
            "trace_failure_category": category,
        }
    ]
    result = reduce_payloads(
        payloads, agent_instance_id=CALLEE, agent_name="Astra", session_id="c"
    )
    assert (result.status, result.reason) == ("failed", reason)


def test_sources_are_only_the_documents_the_callee_read() -> None:
    payloads: list[dict[str, Any]] = [
        {"kind": "tool_call", "call_id": "t1", "arguments": {"max_chars": 100}},
        {"kind": "tool_result", "call_id": "t1", "content": "tree"},
        {"kind": "tool_call", "call_id": "t2", "arguments": {"document_uid": "img"}},
        {"kind": "tool_result", "call_id": "t2", "content": "A bar chart."},
        {"kind": "tool_call", "call_id": "t3", "arguments": {"document_uid": "gone"}},
        {"kind": "tool_result", "call_id": "t3", "failure": {"code": "not_found"}},
        {"kind": "tool_call", "call_id": "t4", "arguments": {"query": "prices"}},
        {
            "kind": "tool_result",
            "call_id": "t4",
            "sources": [
                {"uid": "img", "title": "images-stats-1.png", "page": 1},
                {"uid": "pdf", "title": "Report", "page": 3},
                {"uid": "pdf", "title": "Report", "page": 3},
            ],
        },
        *final("A bar chart of souvenir prices."),
    ]
    result = reduce_payloads(
        payloads, agent_instance_id=CALLEE, agent_name="Astra", session_id="child"
    )
    # "pdf" was only a search hit: a candidate, not cited. A hit names "img".
    assert [(s.uid, s.title, s.page) for s in result.sources] == [
        ("img", "images-stats-1.png", None),
    ]
    # Nothing read, nothing cited, however many hits.
    searched_only = [payloads[6], payloads[7], *final("Nothing about prices.")]
    assert (
        reduce_payloads(
            searched_only, agent_instance_id=CALLEE, agent_name="Astra", session_id="c"
        ).sources
        == ()
    )


@pytest.mark.asyncio
async def test_a_callee_calling_a_gated_tool_reads_why_it_did_not_run() -> None:
    def gate() -> DeepChildHitlMiddleware:
        return DeepChildHitlMiddleware(
            binding=_binding(),
            approval_policy=ToolApprovalPolicy(),
            available_tool_names=(),
        )

    async def nested() -> DeepChildHitlMiddleware:
        enter_nested_run()
        return gate()

    call = GatedToolCall(
        tool_call_id="t1", tool_name="wiki_submit_proposal", tool_args={}, question=None
    )
    (message,) = (await asyncio.create_task(nested()))._resolve_approval([call])[
        "messages"
    ]
    assert "needs a person's approval" in message.content
    assert "say what you prepared" in message.content
    # Typed, so the callee's event and history carry this text, not a generic one.
    # The person reads why it did not run, not "declined by the user".
    failure = result_failure(message)
    assert failure is not None
    assert failure == ToolFailure(
        code=ToolFailureCode.not_approved,
        reason=FailureReason.approval_unavailable,
    )
    assert "an agent called by another agent" in (
        describe_failure(failure, "en").message or ""
    )
    assert message.artifact.blocks[0].text == message.content
    # A native Deep child keeps its untyped refusal, handing the call back.
    (native,) = gate()._resolve_approval([call])["messages"]
    assert "Ask the parent agent" in native.content
    assert native.artifact is None
    assert native.status == "error"


def test_a_delegated_citation_names_a_document_once() -> None:
    def hit(uid: str, title: str, content: str = "", rank: int = 1) -> VectorSearchHit:
        return VectorSearchHit(
            content=content, uid=uid, title=title, score=1.0, rank=rank
        )

    passage = hit("orion", "[QA] Fiche client Orion", "Client since 2019.")
    merged = merge_sources((passage,), (hit("orion", "[QA] Fiche client Orion.md"),))
    assert merged == (passage,)
    # Two calls naming the same document: the first name stays.
    first = hit("doc", "Report")
    assert merge_sources((first,), (hit("doc", "Report.pdf", rank=2),)) == (first,)
    # A passage replaces a bare citation of its document.
    assert merge_sources((first,), (hit("doc", "Report", "p. 3"),)) == (
        hit("doc", "Report", "p. 3"),
    )


def test_progressive_projection_bounds_all_retained_metadata():
    reducer = agent_delegation.CalleeResultReducer()
    for i in range(1000):
        reducer.accept(
            {
                "kind": "tool_call",
                "call_id": str(i),
                "arguments": {"document_uid": f"d{i}", "private": "x" * 5000},
            }
        )
        reducer.accept(
            {
                "kind": "tool_result",
                "call_id": str(i),
                "sources": [{"uid": f"d{i}", "title": "t" * 2000}],
                "content": "private" * 5000,
            }
        )
        reducer.accept({"kind": "assistant_delta", "delta": "x" * 5000})
    for i in range(1000):
        reducer.accept(
            {
                "kind": "tool_call",
                "call_id": str(i),
                "arguments": {"document_uid": f"pending{i}"},
            }
        )
    reducer.accept({"kind": "final", "content": "a" * (ANSWER_CHAR_LIMIT + 5000)})
    assert len(reducer.arguments) == agent_delegation.MAX_SOURCE_CANDIDATES
    assert len(reducer.titles) <= agent_delegation.MAX_SOURCE_CANDIDATES
    assert len(reducer.read) == agent_delegation.MAX_SOURCES
    assert all(len(value) <= 1024 for value in reducer.titles.values())
    result = reducer.result(
        agent_instance_id=CALLEE, agent_name=None, session_id="child"
    )
    assert len(result.answer) == ANSWER_CHAR_LIMIT and result.truncated
    assert len(result.sources) == agent_delegation.MAX_SOURCES
    assert result.sources[0].uid == "d0"


def test_failed_and_uncorrelated_reads_never_become_sources():
    reducer = agent_delegation.CalleeResultReducer()
    reducer.accept(
        {"kind": "tool_call", "call_id": "bad", "arguments": {"document_uid": "d1"}}
    )
    reducer.accept(
        {"kind": "tool_result", "call_id": "bad", "failure": {"code": "not_found"}}
    )
    reducer.accept(
        {"kind": "tool_result", "call_id": "bad", "sources": [{"uid": "d1"}]}
    )
    reducer.accept(
        {
            "kind": "tool_call",
            "call_id": "oversize",
            "arguments": {"document_uid": "u" * 2000},
        }
    )
    reducer.accept({"kind": "tool_result", "call_id": "oversize"})
    assert not reducer.read and not reducer.arguments
