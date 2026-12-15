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

"""
Graph conformance, offline.

Runs the checks of `fred_agents.test_assistant.conformance` — the same ones
`graph check` runs live through the pod's HTTP API — against `Executor.stream`
with the in-process mock model, fake platform services and a shared in-memory
checkpointer. Every turn builds a fresh runtime, as another replica would.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fred_agents.test_assistant.conformance import CHECKS, Check, Event, TurnResult
from fred_agents.test_assistant.graph_agent import TestAssistantGraphAgent
from fred_agents.test_assistant.graph_state import TEST_ASSISTANT_AGENT_ID, TestInput
from fred_agents.test_assistant.mock_llm import MockChatModelFactory
from fred_core.store import VectorSearchHit
from fred_runtime.graph.graph_runtime import GraphRuntime
from fred_sdk.contracts.context import (
    AgentInvocationRequest,
    AgentInvocationResult,
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    PublishedArtifact,
    RuntimeContext,
    ToolInvocationRequest,
    ToolInvocationResult,
)
from fred_sdk.contracts.runtime import (
    AgentInvokerPort,
    ExecutionConfig,
    FinalRuntimeEvent,
    RuntimeServices,
    ToolInvokerPort,
)
from fred_sdk.contracts.ui_part_union import rebuild_ui_part_union
from fred_sdk.graph.runtime import GraphExecutionOutput
from fred_sdk.support.builtins import ChartPart
from langgraph.checkpoint.memory import InMemorySaver
from weaver_fixtures import active_turn, local_binding


class _FakeKnowledgeSearch(ToolInvokerPort):
    async def invoke(self, request: ToolInvocationRequest) -> ToolInvocationResult:
        return ToolInvocationResult(
            tool_ref=request.tool_ref,
            sources=(
                VectorSearchHit(
                    uid="doc-fred-1",
                    title="Fred Overview",
                    content="Fred is an agentic platform.",
                    score=0.9,
                ),
            ),
        )


class _InProcessAgentInvoker(AgentInvokerPort):
    """Runs the callee in this process, as LocalRegistryAgentInvoker does."""

    def __init__(self, services: RuntimeServices) -> None:
        self._services = services

    async def invoke(self, request: AgentInvocationRequest) -> AgentInvocationResult:
        runtime = GraphRuntime(
            definition=TestAssistantGraphAgent(),
            # Never the parent's checkpoint: a child does not resume its caller.
            services=RuntimeServices(
                chat_model_factory=self._services.chat_model_factory,
                checkpointer=InMemorySaver(),
            ),
        )
        # A local child runs in its parent's turn, under the parent's context.
        runtime.bind(_binding(session_id=str(request.context.session_id)))
        executor = await runtime.get_executor()
        final = [
            event
            async for event in executor.stream(
                TestInput(message=request.message),
                ExecutionConfig(session_id="s-delegate"),
            )
        ][-1]
        assert isinstance(final, FinalRuntimeEvent)
        return AgentInvocationResult(agent_id=request.agent_id, content=final.content)


def _binding(*, session_id: str) -> BoundRuntimeContext:
    return local_binding(
        TEST_ASSISTANT_AGENT_ID,
        runtime_context=RuntimeContext(
            session_id=session_id, user_id="u1", team_id="t1", ask_user=True
        ),
        portable_context=PortableContext(
            request_id="r1",
            correlation_id="c1",
            actor="u1",
            tenant="t1",
            environment=PortableEnvironment.DEV,
            session_id=session_id,
            user_id="u1",
            team_id="t1",
        ),
    )


class _ExecutorDriver:
    """conformance `Driver` over `Executor.stream`: one pod's worth of services."""

    def __init__(self) -> None:
        workspace = SimpleNamespace(
            bind=Mock(),
            write=AsyncMock(
                return_value=PublishedArtifact(
                    key="k1", file_name="test_assistant_answer.md", size=10
                )
            ),
        )
        base = RuntimeServices(
            chat_model_factory=MockChatModelFactory(), checkpointer=InMemorySaver()
        )
        self.services = RuntimeServices(
            chat_model_factory=base.chat_model_factory,
            checkpointer=base.checkpointer,
            tool_invoker=_FakeKnowledgeSearch(),
            workspace_fs=workspace,  # type: ignore[arg-type]
            agent_invoker=_InProcessAgentInvoker(base),
        )

    async def executor(self, session_id: str):
        runtime = GraphRuntime(
            definition=TestAssistantGraphAgent(),
            services=self.services,
        )
        runtime.bind(_binding(session_id=session_id))
        return await runtime.get_executor()

    async def send(self, session_id: str, message: str) -> TurnResult:
        return await self._turn(
            session_id, message, ExecutionConfig(session_id=session_id)
        )

    async def resume(
        self, session_id: str, request: Event, choice_id: str
    ) -> TurnResult:
        return await self._turn(
            session_id,
            "resume",
            ExecutionConfig(
                session_id=session_id,
                interrupt_id=request.get("interrupt_id"),
                resume_payload={"answer": choice_id, "choice_id": choice_id},
            ),
        )

    async def _turn(
        self, session_id: str, message: str, config: ExecutionConfig
    ) -> TurnResult:
        executor = await self.executor(session_id)
        try:
            with active_turn(_binding(session_id=session_id)):
                events = [
                    event.model_dump(mode="json")
                    async for event in executor.stream(
                        TestInput(message=message), config
                    )
                ]
        except RuntimeError as exc:
            return TurnResult(rejected=str(exc))
        return TurnResult(events=events)


@pytest.mark.asyncio
@pytest.mark.parametrize("check", CHECKS, ids=lambda check: check.name)
async def test_conformance(check: Check) -> None:
    failures = await check.run(_ExecutorDriver(), f"s-{check.name}")
    assert failures == [], f"{check.name}: {failures}"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("prompt", "resume_payload", "expected"),
    [
        ("hitl confirm", {"choice_id": "yes"}, "selected **yes**"),
        ("hitl choice", {"choice_id": "option_d"}, "another review"),
        ("hitl text", {"text": "Bonjour"}, "**Bonjour**"),
        (
            "hitl comment",
            {"choice_id": "short", "text": "Keep it brief"},
            "**Keep it brief**",
        ),
    ],
)
async def test_no_llm_hitl_examples_pause_and_resume(
    prompt: str, resume_payload: dict[str, str], expected: str
) -> None:
    driver = _ExecutorDriver()
    session = f"s-{prompt.replace(' ', '-')}"
    paused = await driver.send(session, prompt)
    awaiting = next(
        (event for event in paused.events if event.get("kind") == "awaiting_human"),
        None,
    )
    assert awaiting is not None, f"Expected HITL pause, got: {paused}"
    resumed = await driver._turn(
        session,
        "resume",
        ExecutionConfig(
            session_id=session,
            interrupt_id=awaiting.get("interrupt_id"),
            resume_payload=resume_payload,
        ),
    )
    assert resumed.rejected is None
    final = next(event for event in resumed.events if event.get("kind") == "final")
    assert expected in str(final.get("content"))


@pytest.mark.asyncio
async def test_invoke_returns_the_output_model() -> None:
    executor = await _ExecutorDriver().executor("s-invoke")
    output = await executor.invoke(
        TestInput(message="echo invoke"), ExecutionConfig(session_id="s-invoke")
    )
    assert isinstance(output, GraphExecutionOutput)
    assert output.content.startswith("Echo: echo invoke")


@pytest.mark.asyncio
async def test_chart_scenario_emits_returned_rows_as_typed_part() -> None:
    rebuild_ui_part_union((ChartPart,))
    try:
        result = await _ExecutorDriver().send("s-chart", "chart")
    finally:
        rebuild_ui_part_union(())
    final = next(event for event in result.events if event.get("kind") == "final")
    assert any(
        event.get("kind") == "tool_call" and event.get("tool_name") == "chart_render"
        for event in result.events
    )
    chart = final["ui_parts"][0]
    assert chart["type"] == "chart"
    assert chart["chart_type"] == "bar"
    assert chart["rows"] == [
        {"quarter": "Q1", "sales": 12},
        {"quarter": "Q2", "sales": 19},
        {"quarter": "Q3", "sales": 15},
    ]


@pytest.mark.asyncio
async def test_chart_part_survives_human_input_pause() -> None:
    rebuild_ui_part_union((ChartPart,))
    try:
        driver = _ExecutorDriver()
        paused = await driver.send("s-chart-hitl", "chart confirm")
        awaiting = next(
            event for event in paused.events if event.get("kind") == "awaiting_human"
        )
        assert awaiting["ui_parts"][0]["type"] == "chart"
        assert awaiting["ui_parts"][0]["rows"][1] == {"quarter": "Q2", "sales": 19}
        resumed = await driver.resume("s-chart-hitl", awaiting, "continue")
    finally:
        rebuild_ui_part_union(())
    assert any(event.get("kind") == "final" for event in resumed.events)


@pytest.mark.asyncio
async def test_geo_scenario_emits_points_and_zone_as_two_typed_maps() -> None:
    result = await _ExecutorDriver().send("s-geo", "geo")
    final = next(event for event in result.events if event.get("kind") == "final")

    assert final["content"].startswith("**Two maps below, in order:**")
    tool_calls = [
        event
        for event in result.events
        if event.get("kind") == "tool_call"
        and event.get("tool_name") == "geo_render_points"
    ]
    assert len(tool_calls) == 2
    assert len(final["ui_parts"]) == 2
    assert all(
        part["type"] == "geo" and part["geojson"]["type"] == "FeatureCollection"
        for part in final["ui_parts"]
    )
    features = final["ui_parts"][0]["geojson"]["features"]
    assert len(features) == 3
    assert {feature["geometry"]["type"] for feature in features} == {"Point"}
    assert {feature["properties"]["name"] for feature in features} == {
        "Paris",
        "Toulon",
        "Mediterranean Sea",
    }
    assert (
        next(
            feature for feature in features if feature["properties"]["name"] == "Paris"
        )["properties"]["description"]
        == "Capital of France"
    )

    zone_features = final["ui_parts"][1]["geojson"]["features"]
    assert len(zone_features) == 6
    assert [feature["geometry"]["type"] for feature in zone_features] == [
        "Point",
        "Point",
        "Point",
        "Point",
        "Point",
        "Polygon",
    ]
    assert [feature["geometry"]["coordinates"] for feature in zone_features[:5]] == [
        [5.900, 43.107],
        [5.935, 43.127],
        [5.970, 43.107],
        [5.952, 43.076],
        [5.915, 43.076],
    ]
    # The boundary orders the vertices counterclockwise, independently of
    # the marker order, and closes the zone without dropping a vertex.
    ring = zone_features[-1]["geometry"]["coordinates"][0]
    assert ring == [
        [5.952, 43.076],
        [5.970, 43.107],
        [5.935, 43.127],
        [5.900, 43.107],
        [5.915, 43.076],
        [5.952, 43.076],
    ]
    assert len({tuple(coordinates) for coordinates in ring[:-1]}) == 5


@pytest.mark.asyncio
async def test_markdown_scenario_keeps_maps_in_the_geo_scenario() -> None:
    result = await _ExecutorDriver().send("s-markdown", "markdown")
    final = next(event for event in result.events if event.get("kind") == "final")

    assert not final.get("ui_parts")
    assert "GeoJSON" not in final["content"]


def test_http_driver_forwards_the_chat_choice_not_team_overrides(monkeypatch) -> None:
    """The live driver sends what the frontend sends: prepare-execution's
    `chat_profile_id` is forwarded and the retired overrides are not."""

    import asyncio

    from fred_agents.test_assistant import conformance

    prep = {
        "chat_default_profile_id": "chat.team",
        "chat_profile_id": "chat.choice",
        "agent_profile_overrides": {"rico": "chat.legacy"},
    }
    response = Mock(json=Mock(return_value=prep), raise_for_status=Mock())
    client = AsyncMock()
    client.post.return_value = response
    client.__aenter__.return_value = client
    monkeypatch.setattr(conformance.httpx, "AsyncClient", Mock(return_value=client))
    driver = conformance.HttpDriver(
        base_url="http://pod",
        control_plane_url="http://cp",
        access_token="t",
        agent_instance_id="i",
        team_id="team",
    )

    context = asyncio.run(driver._prepared_context("s"))

    assert context["chat_profile_id"] == "chat.choice"
    assert context["chat_default_profile_id"] == "chat.team"
    assert "agent_profile_overrides" not in context
