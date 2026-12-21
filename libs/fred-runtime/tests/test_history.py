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
Offline tests for the conversation history store integration in fred-runtime.

Why this file exists:
- ``_write_turn_history`` maps RuntimeEvent payloads to ChatMessage rows;
  the mapping must be verified without a running database
- ``GET /sessions/{session_id}/messages`` must return 503 when the pod has no
  history store configured, and [] for a session with no rows
- ``PostgresHistoryStore`` must satisfy ``HistoryStorePort`` structurally so
  that runtime injection is valid

All tests are offline — no external services required.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest
from conftest import (
    StaticChatModelFactory,
    ToolFriendlyFakeChatModel,
    migrate_test_config,
)
from fastapi.testclient import TestClient
from fred_core.history.history_schema import (
    Channel,
    ChatMessage,
    Role,
    TextPart,
)
from fred_runtime.app import AgentPodConfig, create_agent_app
from fred_runtime.app import agent_app as agent_app_module
from fred_runtime.app.agent_app import _write_turn_history
from fred_runtime.app.dependencies import get_pod_container_from_app
from fred_runtime.runtime_context import RuntimeConfig, RuntimeContext
from fred_sdk.authoring import ReActAgent, tool
from fred_sdk.authoring.api import ToolContext
from fred_sdk.contracts.models import ReActAgentDefinition
from fred_sdk.contracts.runtime import HistoryStorePort
from langchain_core.messages import AIMessage


@tool("noop.ping", description="Return pong.")
async def _noop_ping(ctx: ToolContext) -> str:
    """Return pong — used only to give the test agent a real authored tool."""
    return "pong"


class _PingAgent(ReActAgent):
    """
    Minimal authored agent used by history endpoint tests.

    Why this exists:
    - create_agent_app needs at least one agent in the registry; this provides
      a throwaway agent that never executes in these tests
    """

    agent_id: str = "test.history.ping"
    role: str = "Ping"
    description: str = "Test ping agent."
    system_prompt_template: str = "Ping."
    tools = (_noop_ping,)


def _build_config(tmp_path) -> AgentPodConfig:
    """Build a minimal offline pod config backed by SQLite."""
    config = AgentPodConfig.model_validate(
        {
            "app": {
                "runtime_id": "test-pod",
                "name": "Test Pod",
                "base_url": "/pod/v1",
                "port": 8000,
                "log_level": "info",
            },
            "security": {
                "m2m": {
                    "enabled": False,
                    "realm_url": "http://localhost:8080/realms/fred",
                    "client_id": "test",
                },
                "user": {
                    "enabled": False,
                    "realm_url": "http://localhost:8080/realms/fred",
                    "client_id": "test",
                },
                "authorized_origins": [],
            },
            "ai": {"knowledge_flow_url": "http://localhost:8111/knowledge-flow/v1"},
            "observability": {
                "kpi": {
                    "log": {"enabled": True},
                    "prometheus": {"enabled": False},
                    "opensearch": {"enabled": False},
                }
            },
            "storage": {"postgres": {"sqlite_path": str(tmp_path / "hist.sqlite3")}},
            "platform": {"control_plane_url": None},
        }
    )
    # The pod refuses to start against an unmigrated database (#2290) —
    # create the Alembic-owned schema first, as the deploy migration job does.
    return migrate_test_config(config)


def _make_app(monkeypatch, tmp_path):
    """
    Create a test pod app with a scripted fake chat model.

    Why this helper exists:
    - history endpoint tests need a live FastAPI app so the lifespan wires
      the runtime context, but they do not need to exercise the chat model

    How to use it:
    - call before ``with TestClient(app) as client:``
    """
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="pong")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    definition = _PingAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    return create_agent_app(registry=registry, config=_build_config(tmp_path))


# ---------------------------------------------------------------------------
# Test 1: _write_turn_history maps a ReAct turn to the correct ChatMessage rows
# ---------------------------------------------------------------------------


def test_write_turn_history_maps_react_turn_to_chat_messages() -> None:
    """
    _write_turn_history must produce four ChatMessage rows for a single ReAct
    turn that contains a user request, one tool call, one tool result, and a
    final assistant answer.

    Why this test exists:
    - the event-to-message mapping is the core logic of durable history; getting
      role, channel, rank, and part type wrong silently corrupts the history view
    - offline: history_store is an AsyncMock — no DB required

    How to use it:
    - run via ``make test`` in fred-runtime
    """
    from fred_core.history.history_schema import Channel, Role

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    payloads = [
        {
            "kind": "tool_call",
            "call_id": "c1",
            "tool_name": "demo.echo",
            "arguments": {"text": "hi"},
            "model_call_usage": {
                "input_tokens": 20672,
                "output_tokens": 679,
                "model_call_id": "response-1",
                "tool_call_count": 2,
            },
        },
        {
            "kind": "tool_result",
            "call_id": "c1",
            "content": "echo:hi",
            "is_error": False,
        },
        {
            "kind": "final",
            "content": "Done.",
            "model_name": "gpt-4o",
            "token_usage": {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
            "model_call_usage": {
                "input_tokens": 103991,
                "output_tokens": 2956,
                "tool_call_count": 0,
            },
            "context_tokens": 9,
            "finish_reason": "stop",
        },
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="hi",
            payloads=payloads,
            history_store=store,
        )
    )

    store.save.assert_awaited_once()
    messages = store.save.call_args.kwargs["messages"]

    assert len(messages) == 4, f"expected 4 messages, got {len(messages)}"

    # Row 0 — user message
    assert messages[0].role == Role.user
    assert messages[0].channel == Channel.final
    assert messages[0].parts[0].text == "hi"
    assert messages[0].rank == 0

    # Row 1 — tool call record
    assert messages[1].role == Role.assistant
    assert messages[1].channel == Channel.tool_call
    assert messages[1].parts[0].name == "demo.echo"
    assert messages[1].rank == 1
    # #2403: a tool-call row carries no token figure at all. The former
    # `token_usage` here was the deciding model call's whole prompt, which the
    # trace rendered as if the tool had consumed it.
    assert messages[1].metadata.token_usage is None
    restored = ChatMessage.model_validate_json(messages[1].model_dump_json())
    assert "model_call_usage" not in restored.metadata.model_dump()
    assert "model_call_usage" not in messages[3].metadata.model_dump()
    assert messages[3].metadata.token_usage is not None
    assert messages[3].metadata.token_usage.total_tokens == 15
    # Row 2 — tool result record
    assert messages[2].role == Role.tool
    assert messages[2].channel == Channel.tool_result
    assert messages[2].parts[0].content == "echo:hi"
    assert messages[2].rank == 2

    # Row 3 — final assistant answer
    assert messages[3].role == Role.assistant
    assert messages[3].channel == Channel.final
    assert messages[3].parts[0].text == "Done."
    assert messages[3].metadata.model == "gpt-4o"
    assert messages[3].rank == 3
    # The anchor a reloaded conversation needs to recompute each turn's
    # marginal cost the same way the live stream did (#2403).
    assert messages[3].metadata.context_tokens == 9


def test_write_turn_history_persists_ui_parts_of_the_turn() -> None:
    """
    The turn's chat parts must reach storage, on the final row's metadata.

    Why this test exists:
    - every capability card is a ``ui_part``; they used to live only in the live
      SSE stream, so a reload showed a conversation with every card missing
    - entries with no ``type`` cannot be dispatched by any renderer, so they must
      not reach storage (RUNTIME-EXECUTION-CONTRACT.md §8.59)

    How to use it:
    - run via ``make test`` in fred-runtime
    """
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    deck = {
        "type": "ppt_preview",
        "preview_id": "p1",
        "title": "Q3 review",
        "pdf_download_url": "/fs/download/p1.pdf",
        "version": "v1",
    }
    payloads = [
        {
            "kind": "final",
            "content": "Here is your deck.",
            "ui_parts": [deck, "not-a-part", {"no": "type"}],
        },
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="make me a deck",
            payloads=payloads,
            history_store=store,
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    final = messages[-1]

    assert final.metadata.ui_parts == [deck], (
        "the final row must carry the turn's parts, entries with no type dropped"
    )


def test_write_turn_history_persists_a_turn_whose_only_output_is_a_card() -> None:
    """
    A final event with no text and no model name must still leave its row.

    Why this test exists:
    - the terminal-row guard was ``final_content or final_model``; a turn that
      answers with a card alone wrote nothing, so the card was lost exactly as it
      was before parts were persisted
    """
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    card = {"type": "ppt_preview", "preview_id": "p1", "title": "Q3 review"}

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="make me a deck",
            payloads=[{"kind": "final", "content": "", "ui_parts": [card]}],
            history_store=store,
        )
    )

    final = store.save.call_args.kwargs["messages"][-1]
    assert final.metadata.ui_parts == [card]


def test_write_turn_history_leaves_ui_parts_empty_when_the_turn_had_none() -> None:
    """
    A turn with no chat part must not invent one.

    Why this test exists:
    - the field defaults to an empty list; a ``None`` or a ``[None]`` reaching
      storage would break every consumer that iterates it
    """
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="hi",
            payloads=[{"kind": "final", "content": "Hello."}],
            history_store=store,
        )
    )

    final = store.save.call_args.kwargs["messages"][-1]
    assert final.metadata.ui_parts == []


def test_write_turn_history_stores_the_turn_attachments_next_to_skills() -> None:
    """
    The files sent with a turn are kept on its user row for display.

    Why this test exists:
    - the transcript reads them back from ``metadata.extras.attachments``
      after a reload, beside the turn's skill selections
    """
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="Summarise these",
            skill_invocations=[{"name": "review"}],
            attachments=[
                {
                    "attachment_id": "a-1",
                    "name": "brief.pdf",
                    "mime": "application/pdf",
                },
                {"attachment_id": "a-2", "name": "notes.txt"},
            ],
            payloads=[{"kind": "final", "content": "Done."}],
            history_store=store,
        )
    )

    user = store.save.call_args.kwargs["messages"][0]
    assert user.metadata.extras["skill_invocations"] == [{"name": "review"}]
    assert user.metadata.extras["attachments"] == [
        {"attachment_id": "a-1", "name": "brief.pdf", "mime": "application/pdf"},
        {"attachment_id": "a-2", "name": "notes.txt", "mime": None},
    ]


def test_write_turn_history_records_an_empty_attachment_list() -> None:
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="No files yet",
            attachments=[],
            payloads=[{"kind": "final", "content": "Done."}],
            history_store=store,
        )
    )

    user = store.save.call_args.kwargs["messages"][0]
    assert user.metadata.extras["attachments"] == []


def test_write_turn_history_does_not_duplicate_a_pending_steered_user_row() -> None:
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=4)
    store.save = AsyncMock()

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="Follow-up",
            pending_message_id="m1",
            attachments=[{"attachment_id": "a-1", "name": "brief.pdf"}],
            payloads=[{"kind": "final", "content": "Done."}],
            history_store=store,
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    assert all(message.role != Role.user for message in messages)


def test_write_turn_history_skips_save_when_no_content() -> None:
    """
    _write_turn_history must not call save() when there is no request message
    and no mappable payloads — avoids writing empty rows to the history table.

    Why this test exists:
    - status-only event sequences (e.g. a turn with only status events) must not
      produce ghost rows in the history store
    """
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message=None,
            payloads=[],
            history_store=store,
        )
    )

    store.save.assert_not_awaited()


def test_write_turn_history_preserves_pause_metadata_without_final() -> None:
    from fred_core.history.history_schema import Channel

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()
    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="find a guide",
            payloads=[
                {
                    "kind": "awaiting_human",
                    "request": {
                        "question": "Continue?",
                        "stage": "agent_question",
                        "occurrence_id": "question-1",
                    },
                    "sources": [
                        {
                            "uid": "source-1",
                            "title": "Guide",
                            "content": "Evidence",
                            "score": 1.0,
                        }
                    ],
                    "ui_parts": [
                        {"type": "link", "href": "https://example.test/guide"}
                    ],
                    "model_name": "test-model",
                    "token_usage": {
                        "input_tokens": 230,
                        "output_tokens": 30,
                        "total_tokens": 260,
                    },
                    "context_tokens": 130,
                }
            ],
            history_store=store,
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    assert len(messages) == 3
    metadata = messages[1]
    assert metadata.channel == Channel.system_note
    assert metadata.parts == []
    assert metadata.metadata.extras == {"pause_metadata": True}
    assert metadata.metadata.sources[0].uid == "source-1"
    assert metadata.metadata.ui_parts[0]["type"] == "link"
    assert metadata.metadata.model == "test-model"
    assert metadata.metadata.token_usage.total_tokens == 260
    assert metadata.metadata.context_tokens == 130
    assert messages[2].channel == Channel.hitl_request


def test_write_turn_history_handles_awaiting_human_and_node_error() -> None:
    """
    _write_turn_history must map awaiting_human and node_error payloads to
    system-role ChatMessage rows with the correct channels.

    Why this test exists:
    - HITL pauses and node errors are distinct runtime events; they must be
      persisted so the history view reflects the full agent execution trace
    - awaiting_human now uses Channel.hitl_request and stores the full choices
      list (HitlRequestPart) rather than a flat system_note text
    """
    from fred_core.history.history_schema import Channel, HitlRequestPart, Role

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=5)
    store.save = AsyncMock()

    payloads = [
        {
            "kind": "awaiting_human",
            "request": {
                "question": "Approve deployment?",
                "stage": "tool_approval",
                "metadata": {
                    "approval_sibling_call_ids": '["read-1"]',
                    "unrelated": "not stored",
                },
                "title": "Confirm",
                "choices": [
                    {"id": "yes", "label": "Yes, deploy"},
                    {"id": "no", "label": "No, abort"},
                ],
                # Resume identity + gated calls (2026-08): must survive into
                # history too, or a page reload while this gate is still open
                # can show a card but never actually answer it (#refresh-hitl).
                "interrupt_id": "int-42",
                "occurrence_id": "call-1",
                "pending_calls": [
                    {
                        "tool_call_id": "call-1",
                        "tool_name": "extract_from_document",
                        "args_preview": '{"document_uid": "u1"}',
                    }
                ],
            },
        },
        {
            "kind": "node_error",
            "node_id": "search",
            "error_message": "timeout",
            "routed_to": "fallback",
        },
        {
            "kind": "final",
            "content": "Handled gracefully.",
        },
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s2",
            user_id="bob",
            request_message="deploy",
            payloads=payloads,
            history_store=store,
        )
    )

    store.save.assert_awaited_once()
    messages = store.save.call_args.kwargs["messages"]

    # user + awaiting_human + node_error + final = 4 rows
    assert len(messages) == 4

    assert messages[0].role == Role.user
    assert messages[0].rank == 5  # base_rank returned by next_rank mock

    # awaiting_human → hitl_request channel with full structured HitlRequestPart
    assert messages[1].role == Role.system
    assert messages[1].channel == Channel.hitl_request
    hitl_part = messages[1].parts[0]
    assert isinstance(hitl_part, HitlRequestPart)
    assert hitl_part.question == "Approve deployment?"
    assert len(hitl_part.choices) == 2
    assert hitl_part.choices[0].id == "yes"
    assert hitl_part.choices[1].label == "No, abort"

    # Resume identity survives too (#refresh-hitl) — without it, the frontend
    # can reconstruct a readable card after a reload but never resume it.
    assert hitl_part.interrupt_id == "int-42"
    assert hitl_part.occurrence_id == "call-1"
    assert len(hitl_part.pending_calls) == 1
    assert hitl_part.pending_calls[0].tool_call_id == "call-1"
    assert hitl_part.pending_calls[0].tool_name == "extract_from_document"
    assert messages[1].metadata.extras == {"approval_sibling_call_ids": '["read-1"]'}

    assert messages[2].role == Role.system
    assert messages[2].channel == Channel.error
    assert "timeout" in messages[2].parts[0].text

    assert messages[3].role == Role.assistant
    assert messages[3].channel == Channel.final


def test_write_turn_history_records_choice_text_and_occurrence_separately() -> None:
    from fred_core.history.history_schema import Channel, HitlResponsePart

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    asyncio.run(
        _write_turn_history(
            session_id="s-choice-comment",
            user_id="alice",
            request_message=None,
            payloads=[],
            history_store=store,
            occurrence_id="tool-call-2",
            resume_payload={
                "answer": "proceed",
                "choice_id": "proceed",
                "text": "Use the reviewed values",
            },
        )
    )

    store.save.assert_awaited_once()
    response = store.save.call_args.kwargs["messages"][0]
    assert response.channel == Channel.hitl_response
    part = response.parts[0]
    assert isinstance(part, HitlResponsePart)
    assert part.choice_id == "proceed"
    assert part.text == "Use the reviewed values"
    assert part.occurrence_id == "tool-call-2"


def test_write_turn_history_records_new_free_text_without_choice_id() -> None:
    from fred_core.history.history_schema import HitlResponsePart

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    asyncio.run(
        _write_turn_history(
            session_id="s-free-text",
            user_id="alice",
            request_message=None,
            payloads=[],
            history_store=store,
            occurrence_id="tool-call-3",
            resume_payload={"answer": "My typed answer"},
        )
    )

    part = store.save.call_args.kwargs["messages"][0].parts[0]
    assert isinstance(part, HitlResponsePart)
    assert part.choice_id is None
    assert part.text == "My typed answer"


def test_write_turn_history_skips_a_pause_the_previous_run_already_surfaced() -> None:
    """
    A resumed run re-raises every sibling pause still waiting, so the same
    ``awaiting_human`` event reaches history a second time. Writing it again
    makes the reloaded conversation render that question — and its answer —
    twice, because pairing binds one response to every row of its occurrence.
    """
    from fred_core.history.history_schema import Channel

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    payloads = [
        {
            "kind": "awaiting_human",
            "request": {"question": "Second?", "occurrence_id": "ask-2"},
            "token_usage": {
                "input_tokens": 100,
                "output_tokens": 20,
                "total_tokens": 120,
            },
        },
        {
            "kind": "awaiting_human",
            "request": {"question": "Third?", "occurrence_id": "ask-3"},
        },
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s-siblings",
            user_id="alice",
            request_message=None,
            payloads=payloads,
            history_store=store,
            occurrence_id="ask-1",
            resume_payload={"answer": "one"},
            previously_pending_occurrence_ids=("ask-1", "ask-2"),
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    # Re-emitted ask-2 keeps this stream's usage without duplicating its
    # question; only ask-3 gets a new request row.
    assert [m.channel for m in messages] == [
        Channel.hitl_response,
        Channel.system_note,
        Channel.hitl_request,
    ]
    assert messages[1].metadata.token_usage.total_tokens == 120
    assert messages[2].parts[0].occurrence_id == "ask-3"
    assert [m.rank for m in messages] == [0, 1, 2]


def test_legacy_hitl_response_choice_id_remains_readable() -> None:
    from fred_core.history.history_schema import HitlResponsePart

    part = HitlResponsePart.model_validate(
        {"type": "hitl_response", "choice_id": "legacy typed answer"}
    )

    assert part.choice_id == "legacy typed answer"
    assert part.text is None
    assert part.occurrence_id is None


def test_write_turn_history_persists_reasoning_blocks() -> None:
    """
    A closed reasoning block must produce one ``Channel.thought`` row carrying
    the accumulated text and the extras the chat UI renders from.

    Why this test exists:
    - reasoning was streamed to the UI but never persisted, so a page reload
      erased the whole trace (RFC AGENT-THINKING-API §C.9 — surfacing was
      specified, storage never was)
    - the envelope must match what `useChatSse.ts` emits live, because
      `traceUtils.thoughtExtras()` reads streamed and reloaded rows through one
      path; a divergence here is invisible in tests but breaks the reload view
    """
    from fred_core.history.history_schema import Channel, Role

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    payloads = [
        {
            "kind": "thought_start",
            "thought_id": "t1",
            "phase": "planning",
            "title": "Model reasoning",
            "source": "model_native",
        },
        {"kind": "thought_delta", "thought_id": "t1", "delta": "I need the "},
        {"kind": "thought_delta", "thought_id": "t1", "delta": "contract term."},
        {
            "kind": "tool_call",
            "call_id": "c1",
            "tool_name": "knowledge_search",
            "arguments": {"query": "delay"},
        },
        {"kind": "tool_result", "call_id": "c1", "content": "Article 4.2"},
        {
            "kind": "thought_end",
            "thought_id": "t1",
            "conclusion": "Found it",
            "duration_ms": 16400,
        },
        {"kind": "final", "content": "Three weeks."},
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s3",
            user_id="carol",
            request_message="what is the delay?",
            payloads=payloads,
            history_store=store,
        )
    )

    store.save.assert_awaited_once()
    messages = store.save.call_args.kwargs["messages"]

    thoughts = [m for m in messages if m.channel == Channel.thought]
    assert len(thoughts) == 1, f"expected one thought row, got {len(thoughts)}"
    thought = thoughts[0]

    assert thought.role == Role.assistant
    assert thought.parts[0].text == "I need the contract term."

    extras = thought.metadata.extras
    assert extras["thought_id"] == "t1"
    assert extras["phase"] == "planning"
    assert extras["title"] == "Model reasoning"
    assert extras["source"] == "model_native"
    assert extras["conclusion"] == "Found it"
    assert extras["duration_ms"] == 16400
    # A persisted block is complete — the live-only "still running" flag must
    # never be stored, or the reloaded trace pulses forever.
    assert "streaming_delta" not in extras

    # The block closes only at the first answer delta, so it ends *after* the
    # tool rows — but it must rank *before* them, as it did in the live stream.
    tool_call_rank = next(m.rank for m in messages if m.channel == Channel.tool_call)
    assert thought.rank < tool_call_rank


def test_write_turn_history_retains_progress_between_tool_rounds() -> None:
    from fred_core.history.history_schema import Channel
    from fred_runtime.react.react_runtime import ASSISTANT_PROGRESS_THOUGHT_TITLE

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()
    payloads = []
    for index, content in enumerate(
        ("I will read the file.", "The file is ready. I will check it.")
    ):
        thought_id = f"progress-{index}"
        call_id = f"call-{index}"
        payloads.extend(
            [
                {
                    "kind": "thought_start",
                    "thought_id": thought_id,
                    "phase": "planning",
                    "title": ASSISTANT_PROGRESS_THOUGHT_TITLE,
                    "source": "model_native",
                },
                {"kind": "thought_delta", "thought_id": thought_id, "delta": content},
                {"kind": "thought_end", "thought_id": thought_id},
                {
                    "kind": "tool_call",
                    "call_id": call_id,
                    "tool_name": "read_query",
                    "arguments": {},
                },
                {"kind": "tool_result", "call_id": call_id, "content": "ok"},
            ]
        )
    payloads.append({"kind": "final", "content": "Here is the answer."})

    asyncio.run(
        _write_turn_history(
            session_id="s3",
            user_id="carol",
            request_message="Read it",
            payloads=payloads,
            history_store=store,
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    progress = [message for message in messages if message.channel == Channel.thought]
    calls = [message for message in messages if message.channel == Channel.tool_call]
    finals = [
        message
        for message in messages
        if message.channel == Channel.final and message.role.value == "assistant"
    ]
    assert [message.parts[0].text for message in progress] == [
        "I will read the file.",
        "The file is ready. I will check it.",
    ]
    assert all(
        message.metadata.extras["title"] == ASSISTANT_PROGRESS_THOUGHT_TITLE
        for message in progress
    )
    assert progress[0].rank < calls[0].rank < progress[1].rank < calls[1].rank
    assert len({message.exchange_id for message in (*progress, *calls, *finals)}) == 1
    assert [message.parts[0].text for message in finals] == ["Here is the answer."]


def test_write_turn_history_reserves_directly_persisted_steering_rows() -> None:
    from fred_core.history.history_schema import Role

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()
    asyncio.run(
        _write_turn_history(
            session_id="steered",
            user_id="user",
            request_message="original",
            payloads=[
                {
                    "kind": "tool_call",
                    "call_id": "c1",
                    "tool_name": "search",
                    "arguments": {},
                },
                {"kind": "tool_result", "call_id": "c1", "content": "found"},
                {
                    "kind": "steered_user_message",
                    "message_id": "m1",
                    "content": "new direction",
                },
                {"kind": "final", "content": "updated"},
            ],
            history_store=store,
        )
    )
    messages = store.save.call_args.kwargs["messages"]
    assert [message.role for message in messages] == [
        Role.user,
        Role.assistant,
        Role.tool,
        Role.assistant,
    ]
    assert [message.rank for message in messages] == [0, 1, 2, 4]


def test_write_turn_history_skips_synthetic_tool_use_thoughts() -> None:
    """
    ``tool_use`` blocks must not be persisted.

    Why this test exists:
    - the runtime opens one around every tool call (RFC Amendment A, Layer 1),
      and the chat UI has hidden them since Amendment B because the tool
      call/result combo row already conveys the same information
    - persisting them would add up to `max_tool_calls_per_turn` (12) empty rows
      per turn, and they would render as reasoning cards the live view never showed
    """
    from fred_core.history.history_schema import Channel

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    payloads = [
        {
            "kind": "thought_start",
            "thought_id": "tu1",
            "phase": "tool_use",
            "title": "Calling knowledge_search",
            "source": "authored",
        },
        {
            "kind": "tool_call",
            "call_id": "c1",
            "tool_name": "knowledge_search",
            "arguments": {},
        },
        {"kind": "tool_result", "call_id": "c1", "content": "ok"},
        {"kind": "thought_end", "thought_id": "tu1", "conclusion": "Done"},
        {"kind": "final", "content": "Answered."},
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s4",
            user_id="dave",
            request_message="q",
            payloads=payloads,
            history_store=store,
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    assert [m for m in messages if m.channel == Channel.thought] == []
    # The skipped block must not consume a rank either — user, call, result, final.
    assert [m.rank for m in messages] == [0, 1, 2, 3]


def test_write_turn_history_persists_thought_left_open_by_a_truncated_turn() -> None:
    """
    A reasoning block the stream never closed must still be persisted.

    Why this test exists:
    - a crashed node or a dropped connection ends the turn without THOUGHT_END,
      and the live UI closes such blocks itself on `final` (`useChatSse.ts`)
    - without this flush, reasoning the user watched would vanish on reload
      precisely on the turns where it is most useful to inspect
    """
    from fred_core.history.history_schema import Channel

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    payloads = [
        {
            "kind": "thought_start",
            "thought_id": "t9",
            "phase": "planning",
            "title": None,
            "source": "model_native",
        },
        {"kind": "thought_delta", "thought_id": "t9", "delta": "half a thought"},
        {"kind": "node_error", "error_message": "boom"},
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s5",
            user_id="erin",
            request_message="q",
            payloads=payloads,
            history_store=store,
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    thoughts = [m for m in messages if m.channel == Channel.thought]
    assert len(thoughts) == 1
    assert thoughts[0].parts[0].text == "half a thought"
    assert thoughts[0].metadata.extras["conclusion"] is None


def test_write_turn_history_drops_empty_reasoning_blocks() -> None:
    """
    A block that carries neither text nor conclusion must produce no row.

    Why this test exists:
    - an empty ``Channel.thought`` row renders as a blank reasoning card, which
      reads as a rendering bug rather than as "the model said nothing here"
    """
    from fred_core.history.history_schema import Channel

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    store.save = AsyncMock()

    payloads = [
        {
            "kind": "thought_start",
            "thought_id": "t0",
            "phase": "synthesis",
            "title": None,
            "source": "model_native",
        },
        {"kind": "thought_end", "thought_id": "t0"},
        {"kind": "final", "content": "Answer."},
    ]

    asyncio.run(
        _write_turn_history(
            session_id="s6",
            user_id="frank",
            request_message="q",
            payloads=payloads,
            history_store=store,
        )
    )

    messages = store.save.call_args.kwargs["messages"]
    assert [m for m in messages if m.channel == Channel.thought] == []


# ---------------------------------------------------------------------------
# Test 2: HistoryStorePort protocol compliance
# ---------------------------------------------------------------------------


def test_postgres_history_store_satisfies_history_store_port() -> None:
    """
    PostgresHistoryStore must expose all methods declared by HistoryStorePort.

    Why this test exists:
    - ``HistoryStorePort`` is a ``Protocol``; structural compliance is verified
      here before any integration test exercises the real database
    - if the port evolves and the implementation is not updated, this test fails
      fast without requiring a live DB

    How to use it:
    - offline: inspects ``dir(PostgresHistoryStore)`` — no DB required
    """
    from fred_core.history.postgres_history_store import PostgresHistoryStore

    required = {
        "save",
        "get",
        "list_sessions",
        "delete_session",
        "session_belongs_to_user",
    }

    # Implementation must have all required methods.
    impl_attrs = set(dir(PostgresHistoryStore))
    missing_from_impl = required - impl_attrs
    assert not missing_from_impl, (
        f"PostgresHistoryStore is missing HistoryStorePort methods: {missing_from_impl}"
    )

    # Port itself must declare all required methods.
    port_attrs = set(dir(HistoryStorePort))
    missing_from_port = required - port_attrs
    assert not missing_from_port, (
        f"HistoryStorePort is missing expected method declarations: {missing_from_port}"
    )


# ---------------------------------------------------------------------------
# Test 3: GET /sessions/{id}/messages returns 503 when no store configured
# ---------------------------------------------------------------------------


def test_get_session_messages_returns_503_when_history_store_not_configured(
    monkeypatch, tmp_path
) -> None:
    """
    GET /agents/sessions/{session_id}/messages must return HTTP 503 when the
    pod runtime has no history store configured.

    Why this test exists:
    - a pod without persistent storage must fail loudly rather than silently
      returning an empty list — 503 signals a configuration gap, not data absence

    How to use it:
    - offline: the runtime context is monkeypatched inside the live TestClient
      to present history_store=None to the endpoint handler
    """
    app = _make_app(monkeypatch, tmp_path)
    no_store_ctx = RuntimeContext(
        RuntimeConfig(knowledge_flow_url="http://localhost:8111/knowledge-flow/v1")
    )

    with TestClient(app) as client:
        # Replace the runtime context after lifespan so the endpoint sees
        # history_store=None.
        monkeypatch.setattr(
            agent_app_module, "get_runtime_context", lambda: no_store_ctx
        )
        response = client.get("/pod/v1/agents/sessions/session-abc/messages")

    assert response.status_code == 503


# ---------------------------------------------------------------------------
# Test 4: GET /sessions/{id}/messages returns [] for an empty session
# ---------------------------------------------------------------------------


def test_get_session_messages_returns_empty_list_for_unknown_session(
    monkeypatch, tmp_path
) -> None:
    """
    GET /agents/sessions/{session_id}/messages must return an empty JSON array
    when the history store contains no rows for the given session.

    Why this test exists:
    - the UI must handle new or empty sessions without an error response
    - this verifies the endpoint serializes an empty list correctly (not null,
      not 404, not 503)

    How to use it:
    - offline: a mock history store returning [] is injected via a patched
      runtime context; no DB required
    """
    app = _make_app(monkeypatch, tmp_path)

    mock_store = AsyncMock()
    mock_store.get = AsyncMock(return_value=[])

    mock_ctx = RuntimeContext(
        RuntimeConfig(
            knowledge_flow_url="http://localhost:8111/knowledge-flow/v1",
            history_store=mock_store,
        )
    )

    with TestClient(app) as client:
        monkeypatch.setattr(agent_app_module, "get_runtime_context", lambda: mock_ctx)
        response = client.get("/pod/v1/agents/sessions/session-new/messages")

    assert response.status_code == 200
    assert response.json() == []
    # In dev mode (security disabled) caller_uid is None — user_id=None is passed
    # so the store returns all rows for the session (no ownership filter applied).
    mock_store.get.assert_awaited_once_with(session_id="session-new", user_id=None)


# ---------------------------------------------------------------------------
# Test 5 — Session endpoint user isolation (security behaviour)
# ---------------------------------------------------------------------------


def _make_app_with_user(monkeypatch, tmp_path, user_uid: str):
    """
    Build a test app where _authenticated_user is overridden to return a fixed
    KeycloakUser.  Used to verify ownership enforcement without real Keycloak.
    """
    from fred_core.security.structure import KeycloakUser

    fake_user = KeycloakUser(uid=user_uid, username=user_uid, roles=[])

    # Patch _make_user_dependency before create_routes() runs so the closure
    # produced by create_agent_app picks up our fake-user factory.
    monkeypatch.setattr(
        agent_app_module,
        "_make_user_dependency",
        lambda _fn, _enabled: lambda: fake_user,
    )
    return _make_app(monkeypatch, tmp_path), fake_user


def test_list_sessions_uses_jwt_uid_not_query_param(monkeypatch, tmp_path) -> None:
    """
    GET /agents/sessions must use the JWT-extracted uid, ignoring any user_id
    query parameter supplied by the caller.

    Why this test exists:
    - the old implementation accepted user_id as a caller-supplied query param,
      allowing any authenticated user to list another user's sessions
    - after the fix, the JWT uid is always used when security is enabled
    - this test verifies that a user_id query param is silently ignored when the
      caller is authenticated

    How to use it:
    - offline: _make_user_dependency is monkeypatched to inject a fixed user
    """
    app, fake_user = _make_app_with_user(monkeypatch, tmp_path, "alice-uid")

    mock_store = AsyncMock()
    mock_store.list_sessions = AsyncMock(return_value=["s-alice-1", "s-alice-2"])
    mock_ctx = RuntimeContext(
        RuntimeConfig(
            knowledge_flow_url="http://localhost:8111/knowledge-flow/v1",
            history_store=mock_store,
        )
    )

    with TestClient(app) as client:
        monkeypatch.setattr(agent_app_module, "get_runtime_context", lambda: mock_ctx)
        # Pass a different user_id in the query string — must be ignored.
        response = client.get("/pod/v1/agents/sessions?user_id=liam-uid")

    assert response.status_code == 200
    # Store must have been called with alice's uid, not liam's.
    mock_store.list_sessions.assert_awaited_once_with(user_id="alice-uid")


def test_get_session_messages_passes_caller_uid_to_store(monkeypatch, tmp_path) -> None:
    """
    GET /sessions/{id}/messages must pass the JWT uid as user_id to the history
    store so only the caller's rows are returned.

    Why this test exists:
    - verifies that cross-user message history access is blocked at the store call
      level — a user cannot read another user's conversation by knowing a session_id
    """
    app, fake_user = _make_app_with_user(monkeypatch, tmp_path, "alice-uid")

    mock_store = AsyncMock()
    mock_store.get = AsyncMock(return_value=[])
    cp = AsyncMock()
    mock_ctx = RuntimeContext(
        RuntimeConfig(
            knowledge_flow_url="http://localhost:8111/knowledge-flow/v1",
            history_store=mock_store,
            checkpointer=cp,
        )
    )

    with TestClient(app) as client:
        monkeypatch.setattr(agent_app_module, "get_runtime_context", lambda: mock_ctx)
        response = client.get("/pod/v1/agents/sessions/session-liam/messages")

    assert response.status_code == 200
    mock_store.get.assert_awaited_once_with(
        session_id="session-liam", user_id="alice-uid"
    )

    cp.aget_hitl_resume_state.assert_not_called()


def test_delete_session_passes_caller_uid_to_store(monkeypatch, tmp_path) -> None:
    """
    DELETE /sessions/{id} must pass the JWT uid as user_id so only the caller's
    rows are deleted — prevents one user from deleting another user's history.

    Why this test exists:
    - delete without user scoping is an irreversible cross-user data destruction
      vector; this verifies the ownership filter is applied at the store layer
    """
    app, fake_user = _make_app_with_user(monkeypatch, tmp_path, "alice-uid")

    mock_store = AsyncMock()
    mock_store.delete_session = AsyncMock(return_value=3)
    mock_ctx = RuntimeContext(
        RuntimeConfig(
            knowledge_flow_url="http://localhost:8111/knowledge-flow/v1",
            history_store=mock_store,
        )
    )

    with TestClient(app) as client:
        monkeypatch.setattr(agent_app_module, "get_runtime_context", lambda: mock_ctx)
        response = client.delete("/pod/v1/agents/sessions/session-liam")

    assert response.status_code == 200
    assert response.json() == {"deleted": 3}
    mock_store.delete_session.assert_awaited_once_with(
        session_id="session-liam", user_id="alice-uid"
    )


def test_migrated_sqlite_startup_reads_and_writes_history(
    monkeypatch, tmp_path
) -> None:
    """
    A migrated SQLite-backed pod must serve the first history query and write
    against the Alembic-owned ``session_history`` table.

    Why this test exists:
    - the store no longer creates that table itself (#2290 — lazy ``create_all``
      left production databases with an unstamped ``alembic_version`` that no
      later ``alembic upgrade head`` could be applied to); the schema now comes
      from `python -m fred_runtime migrate`, stood in for here by
      ``migrate_test_config``
    - the first history operation is often ``next_rank()``: this asserts the
      full read/write path works on a freshly migrated database
    - the unmigrated case is covered by ``test_context.py``, which asserts
      startup aborts rather than failing mid-request
    """
    app = _make_app(monkeypatch, tmp_path)

    with TestClient(app):
        container = get_pod_container_from_app(app)
        history_store = container.get_history_store()
        assert history_store is not None

        base_rank = asyncio.run(history_store.next_rank(session_id="fresh-session"))
        assert base_rank == 0

        asyncio.run(
            history_store.save(
                session_id="fresh-session",
                user_id="alice",
                messages=[
                    ChatMessage(
                        session_id="fresh-session",
                        exchange_id="ex-1",
                        rank=0,
                        timestamp=datetime.now(timezone.utc),
                        role=Role.user,
                        channel=Channel.final,
                        parts=[TextPart(text="hello")],
                    )
                ],
            )
        )

        messages = asyncio.run(history_store.get("fresh-session", user_id="alice"))

    assert len(messages) == 1
    assert messages[0].parts[0].text == "hello"


@pytest.mark.parametrize("partial", [False, True])
def test_skill_load_history_is_compact_and_duplicate_status_is_not_persisted(
    partial: bool,
) -> None:
    from fred_sdk.contracts.skills import SkillLoadAttribution

    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    attribution = SkillLoadAttribution(
        name="meeting-minutes",
        origin="user",
        revision="r",
        load_id="load",
        agent_id="test",
        partial=partial,
    )
    payload = {
        "kind": "status",
        "status": "skill_loaded",
        "skill_load": attribution.model_dump(mode="json"),
    }
    asyncio.run(
        _write_turn_history(
            session_id="s",
            user_id="user",
            exchange_id="e",
            request_message="notes",
            payloads=[payload, payload, {"kind": "final", "content": "answer"}],
            history_store=store,
        )
    )
    rows = store.save.call_args.kwargs["messages"]
    loads = [row for row in rows if row.channel == Channel.system_note]
    assert len(loads) == 1
    row = loads[0]
    assert row.role == Role.system and row.parts[0].text == "meeting-minutes"
    assert row.exchange_id == "e"
    assert row.metadata.extras["skill_load"] == attribution.model_dump(mode="json")
    assert row.metadata.extras["skill_load"]["partial"] is partial
    # The same JSON is used by GET history and the live SSE projection.
    assert (
        row.model_dump(mode="json")["metadata"]["extras"]["skill_load"]["origin"]
        == "user"
    )


def test_runtime_rejects_missing_or_forged_skill_before_inference(
    monkeypatch, tmp_path
) -> None:
    from fred_runtime.app.config import PodSkillsConfig

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="done")])
    factory = StaticChatModelFactory(model)
    monkeypatch.setattr(
        agent_app_module, "_build_chat_model_factory", lambda config: factory
    )
    config = _build_config(tmp_path)
    config.skills = PodSkillsConfig(directory="package")
    definition = _PingAgent()
    app = create_agent_app(registry={definition.agent_id: definition}, config=config)
    with TestClient(app) as client:
        request = {
            "agent_id": definition.agent_id,
            "input": "notes",
            "runtime_context": {"skill": {"name": "missing"}},
        }
        response = client.post("/pod/v1/agents/execute", json=request)
        assert response.status_code == 422, response.text
        assert model.i == 0
        request["runtime_context"]["skill"] = {
            "name": "meeting-minutes",
            "body": "FORGED",
        }
        response = client.post("/pod/v1/agents/execute", json=request)
        assert response.status_code == 422, response.text


@pytest.mark.parametrize("deep", [False, True])
def test_multiple_selected_skills_and_prompt_survive_admission_and_history(
    monkeypatch, tmp_path, deep
) -> None:
    from fred_runtime.app.config import LocalRuntimeFilesystemConfig, PodSkillsConfig
    from fred_sdk.contracts.models import DeepAgentDefinition, ReActPolicy
    from langchain_core.messages import HumanMessage
    from test_platform_skills import Model

    class DeepDefinition(DeepAgentDefinition):
        agent_id: str = "test.multi.deep"
        role: str = "assistant"
        description: str = "Multiple selections"

        def policy(self) -> ReActPolicy:
            return ReActPolicy(system_prompt_template="Use relevant skills.")

    model = Model()

    class Factory:
        def build(self, definition, binding):
            return model

    monkeypatch.setattr(
        agent_app_module, "_build_chat_model_factory", lambda config: Factory()
    )
    config = _build_config(tmp_path)
    config.skills = PodSkillsConfig(directory="package")
    config.storage.object_store = LocalRuntimeFilesystemConfig(
        root=str(tmp_path / "filesystem")
    )
    definition = DeepDefinition() if deep else _PingAgent()
    app = create_agent_app(registry={definition.agent_id: definition}, config=config)
    selections = [{"name": "meeting-minutes"}, {"name": "graph"}]
    command = {
        "command": "summary",
        "prompt_id": "prompt",
        "draft_text": "Before /summary /meeting-minutes /graph after",
        "draft_command_offset": 7,
    }
    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": definition.agent_id,
                "input": "Before\n\nPrompt instructions\n\n/meeting-minutes /graph after",
                "runtime_context": {
                    "session_id": "multiple-history",
                    "skills": selections + selections[:1],
                    "command": command,
                },
            },
        )
        assert response.status_code == 200, response.text
        messages = model.calls[0]
        procedures = [
            m
            for m in messages
            if isinstance(m, HumanMessage)
            and "Loaded platform skill:" in str(m.content)
        ]
        assert len(procedures) == (0 if deep else 2)
        rows = client.get("/pod/v1/agents/sessions/multiple-history/messages").json()
        user = next(row for row in rows if row["role"] == "user")
        assert user["metadata"]["extras"]["skill_invocations"] == selections
        assert all(
            user["metadata"]["command"][key] == value for key, value in command.items()
        )
        before = len(model.calls)
        invalid = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": definition.agent_id,
                "input": "notes",
                "runtime_context": {"skills": [selections[0], {"name": "missing"}]},
            },
        )
        assert invalid.status_code == 422, invalid.text
        assert len(model.calls) == before
        forged = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": definition.agent_id,
                "input": "notes",
                "runtime_context": {"skills": [{"name": "graph", "body": "FORGED"}]},
            },
        )
        assert forged.status_code == 422


@pytest.mark.parametrize(
    "family, configured",
    [("react", False), ("deep", False), ("graph", False), ("graph", True)],
)
def test_multiple_skills_reject_unsupported_runtime_configuration(
    monkeypatch, tmp_path, family, configured
) -> None:
    from fred_runtime.app.config import PodSkillsConfig
    from fred_sdk.contracts.models import DeepAgentDefinition, ReActPolicy
    from test_graph_checkpoint_namespace import _GraphAgent
    from test_platform_skills import Model

    class DeepDefinition(DeepAgentDefinition):
        agent_id: str = "test.disabled.deep"
        role: str = "assistant"
        description: str = "Disabled skills"

        def policy(self) -> ReActPolicy:
            return ReActPolicy(system_prompt_template="Reply briefly.")

    model = Model()

    class Factory:
        def build(self, definition, binding):
            return model

    monkeypatch.setattr(
        agent_app_module, "_build_chat_model_factory", lambda config: Factory()
    )
    config = _build_config(tmp_path)
    config.skills = PodSkillsConfig(directory="package") if configured else None
    definition = {
        "react": _PingAgent(),
        "deep": DeepDefinition(),
        "graph": _GraphAgent(),
    }[family]
    app = create_agent_app(registry={definition.agent_id: definition}, config=config)
    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": definition.agent_id,
                "input": "/meeting-minutes /graph notes",
                "runtime_context": {
                    "skills": [{"name": "meeting-minutes"}, {"name": "graph"}]
                },
            },
        )
        assert response.status_code == 422, response.text
        assert model.calls == []


@pytest.mark.parametrize("selection", ["meeting-minutes", "missing"])
def test_deep_selection_uses_native_pins_and_rejects_unknown_names(
    monkeypatch, tmp_path, selection
) -> None:
    from fred_runtime.app.config import LocalRuntimeFilesystemConfig, PodSkillsConfig
    from fred_sdk.contracts.models import DeepAgentDefinition, ReActPolicy
    from langchain_core.messages import HumanMessage
    from test_platform_skills import Model

    class Definition(DeepAgentDefinition):
        agent_id: str = "test.history.deep"
        role: str = "assistant"
        description: str = "Native skill loading"

        def policy(self) -> ReActPolicy:
            return ReActPolicy(system_prompt_template="Use relevant skills.")

    model = Model(script=[AIMessage(content="done")])

    class NativeFactory:
        def build(self, definition: object, binding: object) -> Model:
            return model

    monkeypatch.setattr(
        agent_app_module, "_build_chat_model_factory", lambda config: NativeFactory()
    )
    config = _build_config(tmp_path)
    config.skills = PodSkillsConfig(directory="package")
    config.storage.object_store = LocalRuntimeFilesystemConfig(
        root=str(tmp_path / "filesystem")
    )
    definition = Definition()
    app = create_agent_app(registry={definition.agent_id: definition}, config=config)
    text = f"/{selection} notes"
    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": definition.agent_id,
                "input": text,
                "runtime_context": {
                    "session_id": "native-history",
                    "skill": {"name": selection},
                },
            },
        )
        if selection == "missing":
            assert response.status_code == 422, response.text
            assert model.calls == []
            return
        assert response.status_code == 200, response.text
        messages = model.calls[0]
        assert [
            m.content
            for m in messages
            if isinstance(m, HumanMessage)
            and m.additional_kwargs.get("lc_source") != "pinned_skill"
        ] == [text]
        pins = [
            m
            for m in messages
            if m.additional_kwargs.get("lc_source") == "pinned_skill"
        ]
        assert len(pins) == 1 and "# Meeting minutes" in str(pins[0].content)
        assert "Loaded platform skill:" not in str(messages)
        assert "/skills/meeting-minutes/SKILL.md" in str(messages[0].content)
        assert "read_file" in model.bound_tool_names
        history = client.get("/pod/v1/agents/sessions/native-history/messages")
        assert history.status_code == 200, history.text
        rows = history.json()
        user_row = next(row for row in rows if row["role"] == "user")
        assert user_row["metadata"]["extras"]["skill_invocation"] == {"name": selection}
        loads = [
            row.get("metadata", {}).get("extras", {}).get("skill_load")
            for row in rows
            if row.get("metadata", {}).get("extras", {}).get("skill_load")
        ]
        assert (
            len(loads) == 1
            and loads[0]["name"] == selection
            and loads[0]["origin"] == "user"
        )


def test_history_endpoint_reports_consumed_pause_without_repair(
    monkeypatch, tmp_path
) -> None:
    from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
    from sqlalchemy.ext.asyncio import create_async_engine
    from test_hitl_history_availability import availability, request, seed

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'availability.db'}")
    cp = FredSqlCheckpointer(engine, prefix="v2_")

    async def prepare():
        await seed(cp)
        await seed(cp, identities=())

    asyncio.run(prepare())
    app, _ = _make_app_with_user(monkeypatch, tmp_path, "alice")
    original = request()
    store = AsyncMock()
    store.get.return_value = [original]
    ctx = RuntimeContext(
        RuntimeConfig(
            knowledge_flow_url="http://localhost:8111",
            history_store=store,
            checkpointer=cp,
        )
    )
    try:
        with TestClient(app) as client:
            monkeypatch.setattr(agent_app_module, "get_runtime_context", lambda: ctx)
            response = client.get("/pod/v1/agents/sessions/session/messages")
        assert response.status_code == 200
        assert response.json()[0]["parts"][0]["resume_status"] == "unavailable"
        assert availability(original) is None
        store.save.assert_not_called()
        store.get.assert_awaited_once_with(session_id="session", user_id="alice")
    finally:
        asyncio.run(engine.dispose())


def test_write_turn_history_ignores_retired_attribution_on_empty_final() -> None:
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    payloads = [
        {
            "kind": "final",
            "content": "",
            "model_call_usage": {
                "input_tokens": 100,
                "output_tokens": 7,
                "tool_call_count": 0,
            },
        }
    ]
    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="hi",
            payloads=payloads,
            history_store=store,
        )
    )
    messages = store.save.call_args.kwargs["messages"]
    assert len(messages) == 1
    assert messages[0].role == Role.user


@pytest.mark.parametrize(
    "context_tokens,usage",
    [(100, {"input_tokens": 100, "output_tokens": 7, "total_tokens": 107}), (0, None)],
)
def test_write_turn_history_preserves_empty_final_accounting(
    context_tokens: int, usage: dict[str, int] | None
) -> None:
    store = AsyncMock()
    store.next_rank = AsyncMock(return_value=0)
    asyncio.run(
        _write_turn_history(
            session_id="s1",
            user_id="alice",
            request_message="hi",
            payloads=[
                {
                    "kind": "final",
                    "content": "",
                    "token_usage": usage,
                    "context_tokens": context_tokens,
                }
            ],
            history_store=store,
        )
    )
    messages = store.save.call_args.kwargs["messages"]
    final = next(
        m for m in messages if m.role == Role.assistant and m.channel == Channel.final
    )
    assert final.parts == []
    assert final.metadata.context_tokens == context_tokens
    assert "model_call_usage" not in final.metadata.model_dump()
    if usage is not None:
        assert final.metadata.token_usage is not None
        assert final.metadata.token_usage.total_tokens == usage["total_tokens"]


def test_historical_tool_attribution_remains_readable_as_extra_metadata() -> None:
    message = ChatMessage.model_validate(
        {
            "session_id": "s1",
            "exchange_id": "e1",
            "rank": 1,
            "timestamp": "2026-11-12T12:00:00Z",
            "role": "assistant",
            "channel": "tool_call",
            "parts": [
                {"type": "tool_call", "call_id": "c1", "name": "read_query", "args": {}}
            ],
            "metadata": {"model_call_usage": {"input_tokens": 100}},
        }
    )
    restored = ChatMessage.model_validate_json(message.model_dump_json())
    assert restored.parts[0].type == "tool_call"
    assert restored.metadata.model_dump()["model_call_usage"] == {"input_tokens": 100}
