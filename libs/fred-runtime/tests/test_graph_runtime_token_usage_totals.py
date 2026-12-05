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
Regression test for the Graph-engine token-usage undercount (TRACE-01
follow-up) — the same bug as react_runtime.py's, at the node level: a node
that calls the model more than once before invoking a tool must report the
*sum* of those calls as its contribution to the turn total, not just the
last one. `last_model_metadata` (what the executor folds into the turn
total) must carry that sum.

Graph nodes carry no per-step token figure at all (#2403): the marginal
measurement the ReAct runtime uses relies on one context growing across
consecutive calls, which a graph's independent nodes do not share. Reporting
an unmeasurable number there would be worse than reporting none.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import pytest
from fred_runtime.graph.node_context import NodeContext
from fred_runtime.runtime_support.content_policy import ContentPolicyError
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.runtime import (
    RuntimeEvent,
    RuntimeServices,
    ToolCallRuntimeEvent,
)
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    HumanMessage,
    SystemMessage,
)
from langchain_core.outputs import ChatGenerationChunk
from langchain_core.runnables import Runnable, RunnableLambda
from langchain_core.tools import tool as lc_tool
from pydantic import BaseModel
from weaver_fixtures import active_turn, in_turn, local_binding


def _binding() -> BoundRuntimeContext:
    return local_binding(
        "graph-agent",
        runtime_context=RuntimeContext(session_id="s", user_id="u", team_id="t"),
        portable_context=PortableContext(
            request_id="r",
            correlation_id="c",
            actor="u",
            tenant="t",
            environment=PortableEnvironment.DEV,
            session_id="s",
            user_id="u",
            team_id="t",
        ),
    )


def _node_context(
    runtime_tools: dict,
    events: list[RuntimeEvent] | None = None,
    model: FakeListChatModel | None = None,
) -> NodeContext:
    return NodeContext(
        binding=_binding(),
        services=RuntimeServices(),
        model=model,
        graph_agent_id="graph-agent",
        node_id="node-1",
        allowed_tool_refs=frozenset(),
        runtime_tools=runtime_tools,
        tuning_values={},
        sink=events.append if events is not None else (lambda _event: None),
    )


@lc_tool("noop_probe")
async def _noop_probe(x: str) -> str:
    """A tool whose only job is to let invoke_runtime_tool run."""
    return x


def test_last_model_metadata_sums_every_call_the_node_made() -> None:
    ctx = _node_context({})

    ctx.record_model_metadata(
        model_name="gpt-4o",
        token_usage={"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
        finish_reason=None,
    )
    ctx.record_model_metadata(
        model_name="gpt-4o",
        token_usage={"input_tokens": 5, "output_tokens": 1, "total_tokens": 6},
        finish_reason="stop",
    )

    model_name, token_usage, finish_reason = ctx.last_model_metadata

    # The bug: this used to equal just {"input_tokens": 5, ...} (the second
    # call alone), silently dropping the first call's 120 tokens.
    assert token_usage == {
        "input_tokens": 105,
        "output_tokens": 21,
        "total_tokens": 126,
        "cache_read_tokens": 0,
        "cache_creation_tokens": 0,
    }
    assert model_name == "gpt-4o"
    assert finish_reason == "stop"


@pytest.mark.asyncio
async def test_run_keeps_known_usage_across_nodes_after_authority_closes() -> None:
    with active_turn("graph-agent") as authority:
        for _ in range(2):
            _node_context({}).record_model_metadata(
                model_name="provider-alias",
                token_usage={
                    "input_tokens": 10,
                    "output_tokens": 2,
                    "cache_read_tokens": 3,
                    "cache_creation_tokens": 1,
                },
                finish_reason=None,
            )
    assert authority.model_usage[authority.binding.inference.selection.key].model_dump(
        exclude={"total_tokens"}
    ) == {
        "input_tokens": 20,
        "output_tokens": 4,
        "cache_read_tokens": 6,
        "cache_creation_tokens": 2,
    }


@pytest.mark.parametrize(
    "display_name", [None, "Parc Eolien · production_par_eolienne"]
)
def test_graph_tool_call_event_carries_no_token_figure(display_name) -> None:
    """
    A graph node's tool row must not resurrect the old per-step display
    (#2403). The node's model calls still feed the turn's billed total —
    that is asserted above — but nothing per-step is claimed.
    """

    events: list[RuntimeEvent] = []
    runtime_tool = _noop_probe.model_copy(
        update={"metadata": {"mcp_display_name": display_name}}
    )
    ctx = _node_context({"noop_probe": runtime_tool}, events=events)

    ctx.record_model_metadata(
        model_name="gpt-4o",
        token_usage={"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
        finish_reason=None,
    )

    asyncio.run(in_turn(_binding(), ctx.invoke_runtime_tool("noop_probe", {"x": "y"})))

    (event,) = [e for e in events if isinstance(e, ToolCallRuntimeEvent)]
    assert not hasattr(event, "token_usage")
    assert event.tool_name == "noop_probe"
    assert event.display_name == display_name
    # The node still contributes its usage to the turn total.
    assert ctx.last_model_metadata[1] == {
        "input_tokens": 100,
        "output_tokens": 20,
        "total_tokens": 120,
        "cache_read_tokens": 0,
        "cache_creation_tokens": 0,
    }


class _Route(BaseModel):
    route: str


class _StructuredModel(FakeListChatModel):
    """Answers structured calls the way LangChain's `include_raw=True` does."""

    def with_structured_output(  # type: ignore[override]
        self, schema: Any, *, include_raw: bool = False, **kwargs: Any
    ) -> Runnable[Any, Any]:
        raw = AIMessage(
            content='{"route": "search"}',
            usage_metadata={"input_tokens": 40, "output_tokens": 5, "total_tokens": 45},
        )
        parsed = _Route(route="search")
        return RunnableLambda(
            lambda _messages: (
                {"raw": raw, "parsed": parsed, "parsing_error": None}
                if include_raw
                else parsed
            )
        )


def test_structured_model_call_counts_toward_the_turn_total() -> None:
    ctx = _node_context({}, model=_StructuredModel(responses=[""]))

    routed = asyncio.run(
        ctx.invoke_structured_model(_Route, [HumanMessage(content="where?")])
    )

    assert routed == _Route(route="search")
    assert ctx.last_model_metadata[1] == {
        "input_tokens": 40,
        "output_tokens": 5,
        "total_tokens": 45,
        "cache_read_tokens": 0,
        "cache_creation_tokens": 0,
    }


@pytest.mark.parametrize("structured", [False, True])
def test_graph_model_apis_compose_the_admitted_common_prompt(structured):
    captured = []

    class Recording(_StructuredModel):
        async def _astream(self, messages, *args, **kwargs):
            captured.append(messages)
            async for chunk in super()._astream(messages, *args, **kwargs):
                yield chunk

        def with_structured_output(self, *args, **kwargs):
            result = super().with_structured_output(*args, **kwargs)
            return (
                RunnableLambda(lambda messages: captured.append(messages) or messages)
                | result
            )

    ctx = _node_context({}, model=Recording(responses=["done"]))
    ctx.binding = ctx.binding.model_copy(update={"platform_prompt": "ORG POLICY"})
    messages = [SystemMessage(content="NODE RULES"), HumanMessage(content="Question")]
    call = (
        ctx.invoke_structured_model(_Route, messages)
        if structured
        else ctx.invoke_model(messages)
    )
    asyncio.run(in_turn(ctx.binding, call))
    sent = captured[0]
    assert len([m for m in sent if isinstance(m, SystemMessage)]) == 1
    prompt = sent[0].content
    assert prompt.index("ORG POLICY") < prompt.index("NODE RULES")
    assert "<platform_prompt>" in prompt and "<agent_instructions>" in prompt
    assert messages[0].content == "NODE RULES"
    assert sent[-1] == messages[-1]


class _FilteredModel(_StructuredModel):
    async def _astream(
        self, *args: Any, **kwargs: Any
    ) -> AsyncIterator[ChatGenerationChunk]:
        yield ChatGenerationChunk(message=AIMessageChunk(content="provisional"))
        yield ChatGenerationChunk(
            message=AIMessageChunk(
                content="filtered",
                response_metadata={"finish_reason": "content_filter"},
            )
        )

    def with_structured_output(  # type: ignore[override]
        self, schema: Any, *, include_raw: bool = False, **kwargs: Any
    ) -> Runnable[Any, Any]:
        raw = AIMessage(
            content="",
            response_metadata={"finish_reason": "content_filter"},
        )
        return RunnableLambda(
            lambda _: {"raw": raw, "parsed": None, "parsing_error": ValueError("empty")}
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("structured", [False, True])
async def test_graph_model_path_stops_before_consuming_filtered_content(structured):
    events: list[RuntimeEvent] = []
    ctx = _node_context(
        {},
        events=events,
        model=_FilteredModel(
            responses=["unused"], metadata={"fred_model_provider": "openai"}
        ),
    )
    messages: list[BaseMessage] = [HumanMessage(content="synthetic")]
    with pytest.raises(ContentPolicyError) as caught:
        if structured:
            await ctx.invoke_structured_model(_Route, messages)
        else:
            await ctx.invoke_model(messages)
    assert caught.value.notice.kind == "output_filtered"
    assert all(getattr(event, "delta", "") != "filtered" for event in events)
