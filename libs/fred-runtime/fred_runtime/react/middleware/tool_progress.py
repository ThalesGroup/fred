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

"""Bound unproductive document exploration and finish with the available evidence."""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from fred_sdk.contracts.context import ToolInvocationResult
from langchain.agents.middleware import ToolCallLimitMiddleware
from langchain.agents.middleware.tool_call_limit import ToolCallLimitState
from langchain.agents.middleware.types import ModelRequest, ModelResponse, hook_config
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langgraph.runtime import Runtime

from .shared import state_messages

logger = logging.getLogger(__name__)

# Only retrieval is deduplicated. A write, a poll or an external tool can have
# useful effects even when it returns the same text.
_DOCUMENT_READS = frozenset(
    {
        "search_documents",
        "read_document",
        "list_document_tree",
        "list_tabular_documents",
        "describe_tabular_documents",
        "query_tabular_documents",
        "search_tabular_values",
    }
)
_MAX_STALE_ROUNDS = 4


def _evidence(message: ToolMessage, name: str) -> set[str]:
    artifact = message.artifact
    failure = (
        artifact.failure
        if isinstance(artifact, ToolInvocationResult)
        else artifact.get("failure")
        if isinstance(artifact, dict)
        else None
    )
    if message.status == "error" or failure is not None:
        return set()
    content = message.content
    try:
        value = json.loads(content) if isinstance(content, str) else content
    except ValueError:
        value = content
    if (
        name == "search_documents"
        and isinstance(value, dict)
        and isinstance(value.get("hits"), list)
    ):
        # Compare every model-visible passage, not the smaller UI citation set.
        # Query wording, ranking and scores do not constitute new evidence.
        items = [
            {
                key: val
                for key, val in hit.items()
                if key not in {"score", "rank", "retrieved_at", "retrieval_session_id"}
            }
            for hit in value["hits"]
            if isinstance(hit, dict)
        ]
    elif (
        name == "search_tabular_values"
        and isinstance(value, dict)
        and isinstance(value.get("matches"), list)
    ):
        items = value["matches"]
    else:
        items = [value] if value else []
    return {
        f"{name}:{json.dumps(item, sort_keys=True, ensure_ascii=False)}"
        for item in items
    }


def _stale_read_rounds(messages: list[Any]) -> int:
    """Replay this user turn only; no mutable state shared across runs/resumes."""
    seen: set[str] = set()
    stale = 0
    pending: dict[str, str] = {}
    batch: set[str] = set()
    reads_only = True
    start = next(
        (
            i + 1
            for i in range(len(messages) - 1, -1, -1)
            if isinstance(messages[i], HumanMessage)
        ),
        0,
    )
    for message in messages[start:]:
        if isinstance(message, AIMessage) and message.tool_calls:
            pending = {
                call["id"]: call["name"] for call in message.tool_calls if call["id"]
            }
            reads_only = all(
                call["name"] in _DOCUMENT_READS for call in message.tool_calls
            )
            batch = set()
        elif isinstance(message, ToolMessage) and message.tool_call_id in pending:
            name = pending.pop(message.tool_call_id)
            if reads_only:
                batch.update(_evidence(message, name))
            if not pending:
                if reads_only:
                    stale = 0 if batch - seen else stale + 1
                    seen.update(batch)
                else:
                    seen.clear()
                    stale = 0
    return stale


class ToolProgressLimitMiddleware(ToolCallLimitMiddleware):
    """Extend LangChain's counter with one tool-free synthesis, then a hard stop."""

    def __init__(self, *, run_limit: int, language: str | None = None) -> None:
        super().__init__(run_limit=run_limit, exit_behavior="end")
        self._language = language or "en"

    def _stop_reason(self, state: object) -> str | None:
        if (
            self.run_limit is not None
            and isinstance(state, dict)
            and state.get("run_tool_call_count", {}).get("__all__", 0) >= self.run_limit
        ):
            return "The tool call budget has been reached."
        if _stale_read_rounds(state_messages(state)) >= _MAX_STALE_ROUNDS:
            return "The last four retrieval rounds returned errors or no new evidence."
        return None

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        if reason := self._stop_reason(request.state):
            logger.info("Tool exploration stopped: %s", reason)
            request = request.override(
                tools=[],
                tool_choice=None,
                system_message=SystemMessage(
                    content=(
                        f"{request.system_prompt or ''}\n\n{reason} "
                        "Do not call more tools. Give your final answer now using only "
                        "the evidence already obtained. Clearly state what could not "
                        "be established; do not infer missing records or claim success."
                    )
                ),
            )
        return await handler(request)

    @hook_config(can_jump_to=["end"])
    def after_model(
        self, state: ToolCallLimitState[Any], runtime: Runtime[Any]
    ) -> dict[str, Any] | None:
        messages = state_messages(state)
        last = messages[-1] if messages else None
        if (
            isinstance(last, AIMessage)
            and last.tool_calls
            and (reason := self._stop_reason(state))
        ):
            # A provider may still emit calls despite receiving no tools. Pair
            # every call and terminate before HITL/tool execution, without retry.
            explanation = (
                "J'ai arrêté les recherches sans pouvoir compléter la réponse. "
                "Les informations recueillies sont insuffisantes ; je ne peux pas confirmer les éléments manquants."
                if self._language.startswith("fr")
                else "I stopped searching without being able to complete the answer. "
                "The information obtained is insufficient; I cannot confirm the missing details."
            )
            return {
                "jump_to": "end",
                "messages": [
                    ToolMessage(
                        content=reason,
                        name=call["name"],
                        tool_call_id=call["id"],
                        status="error",
                    )
                    for call in last.tool_calls
                ]
                + [AIMessage(content=explanation)],
            }
        return super().after_model(state, runtime)
