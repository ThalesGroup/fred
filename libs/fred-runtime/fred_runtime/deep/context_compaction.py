# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Connect Deep's native summary state and tools to Fred's chat."""

from __future__ import annotations

import asyncio
import logging
from time import monotonic
from typing import Any, cast

from deepagents._messages_reducer import _messages_delta_reducer
from deepagents.backends import CompositeBackend
from deepagents.backends.protocol import (
    BackendProtocol,
    EditResult,
    FileDownloadResponse,
    WriteResult,
)
from deepagents.middleware.summarization import (
    SUMMARIZATION_EVENT_KEY,
    SUMMARIZATION_SESSION_ID_KEY,
    SummarizationDefaults,
    SummarizationEvent,
    SummarizationMiddleware,
    SummarizationToolMiddleware,
    compute_summarization_defaults,
)
from fred_sdk.contracts.runtime import ConversationScratchpadError, StatusRuntimeEvent
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.callbacks import BaseCallbackHandler
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AnyMessage, HumanMessage
from langchain_core.messages.utils import count_tokens_approximately
from langchain_core.outputs import ChatGeneration, LLMResult
from langchain_core.runnables.config import (
    ensure_config,
    merge_configs,
    set_config_context,
)
from langgraph.channels.delta import DeltaChannel
from langgraph.checkpoint.base import CheckpointTuple
from langgraph.config import get_stream_writer
from langgraph.constants import TAG_NOSTREAM
from langgraph.prebuilt import ToolRuntime
from langgraph.types import Command

from fred_runtime.app.conversation_trace_storage import storage_deadline
from fred_runtime.deep.conversation_backend import ConversationNamespaceBackend
from fred_runtime.react.middleware.tracing_kpi import TracingKpiMiddleware
from fred_runtime.runtime_support.checkpoints import CONTEXT_COMPACTION_PROGRESS
from fred_runtime.runtime_support.context_compaction import (
    ContextSummaryUsage,
    compaction_threshold_percent,
)
from fred_runtime.runtime_support.context_summary_prompt import (
    CONTEXT_SUMMARY_INSTRUCTIONS,
)
from fred_runtime.runtime_support.llm_diagnostics import REACT_INPUT_LIMIT_METADATA
from fred_runtime.runtime_support.model_metadata import (
    DEFAULT_CONTEXT_COMPACTION_THRESHOLD_PERCENT,
    runtime_metadata_from_message,
)
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer

logger = logging.getLogger(__name__)


class _SummaryResponse(BaseCallbackHandler):
    run_inline = True

    def __init__(self) -> None:
        self.message: AIMessage | None = None

    def on_llm_end(self, response: LLMResult, **kwargs: Any) -> None:
        for generations in response.generations:
            for generation in generations:
                if isinstance(generation, ChatGeneration) and isinstance(
                    generation.message, AIMessage
                ):
                    self.message = generation.message


def _configured_native_summarization(
    model: BaseChatModel,
) -> tuple[BaseChatModel, SummarizationDefaults]:
    limit = (model.metadata or {}).get(REACT_INPUT_LIMIT_METADATA)
    if limit and limit != (model.profile or {}).get("max_input_tokens"):
        model = model.model_copy(
            update={"profile": {**(model.profile or {}), "max_input_tokens": limit}}
        )
    defaults = compute_summarization_defaults(model)
    percent = compaction_threshold_percent(model)
    if defaults["trigger"][0] == "fraction":
        fraction = percent / 100
        defaults["trigger"] = ("fraction", fraction)
        if fraction <= 0.10:
            defaults["keep"] = ("fraction", fraction / 2)
        defaults["truncate_args_settings"].update(
            trigger=defaults["trigger"], keep=defaults["keep"]
        )
    elif defaults["trigger"][0] == "tokens":
        # Preserve Deep's native fallback scale without a known model capacity.
        defaults["trigger"] = (
            "tokens",
            int(
                defaults["trigger"][1]
                * percent
                / DEFAULT_CONTEXT_COMPACTION_THRESHOLD_PERCENT
            ),
        )
    return model, defaults


class _RoutedSummarizationMiddleware(SummarizationMiddleware):
    @property
    def name(self) -> str:
        return "SummarizationMiddleware"

    def _input_budget(self, request: ModelRequest) -> int | None:
        # Fred's routed input limit already reserves room for output.
        limit = (request.model.metadata or {}).get(REACT_INPUT_LIMIT_METADATA)
        return int(limit * 0.95) if limit else super()._input_budget(request)


def build_child_summarization(
    model: BaseChatModel, backend: BackendProtocol
) -> SummarizationMiddleware:
    model, defaults = _configured_native_summarization(model)
    return _RoutedSummarizationMiddleware(
        model=model, backend=backend, trim_tokens_to_summarize=None, **defaults
    )


class DeepContextSummarizationMiddleware(_RoutedSummarizationMiddleware):
    def __init__(
        self,
        model: BaseChatModel,
        backend: BackendProtocol,
        *,
        tracing: TracingKpiMiddleware | None = None,
        keep_messages: int | None = None,
    ) -> None:
        self._automatic = keep_messages is None
        self._tracing = tracing
        defaults: SummarizationDefaults
        if keep_messages is None:
            model, defaults = _configured_native_summarization(model)
        else:
            defaults = {
                "trigger": ("messages", 1),
                "keep": ("messages", keep_messages),
                "truncate_args_settings": {"trigger": None},
            }
        super().__init__(
            model=model,
            backend=backend,
            summary_prompt=f"{CONTEXT_SUMMARY_INSTRUCTIONS}\n\n<messages>\n{{messages}}\n</messages>",
            trim_tokens_to_summarize=None,
            **defaults,
        )

    async def _acreate_summary(self, messages_to_summarize: list[AnyMessage]) -> str:
        write = get_stream_writer() if self._automatic else None
        capture = _SummaryResponse()
        native_summary = super()._acreate_summary
        text = ""

        async def summarize(request: ModelRequest) -> ModelResponse:
            nonlocal text
            config = merge_configs(
                ensure_config(),
                {
                    "callbacks": [capture],
                    "tags": [TAG_NOSTREAM],
                },
            )
            with set_config_context(config) as context:
                text = await asyncio.create_task(
                    native_summary(request.messages), context=context
                )
            return ModelResponse(
                result=[capture.message] if capture.message is not None else []
            )

        if write is not None:
            write(
                StatusRuntimeEvent(status=CONTEXT_COMPACTION_PROGRESS, detail="started")
            )
        try:
            request = ModelRequest(model=self.model, messages=messages_to_summarize)
            if self._tracing is None:
                await summarize(request)
            else:
                await self._tracing.awrap_model_call(request, summarize)
            if not self._automatic and not text:
                raise ValueError("The native compaction returned an empty summary")
            return text
        finally:
            if write is not None:
                if capture.message is not None:
                    _, usage, _ = runtime_metadata_from_message(capture.message)
                    if usage:
                        write(ContextSummaryUsage(usage))
                write(
                    StatusRuntimeEvent(
                        status=CONTEXT_COMPACTION_PROGRESS, detail="finished"
                    )
                )


def deep_context_tokens(
    messages: list[AnyMessage], event: SummarizationEvent | None
) -> int:
    effective = SummarizationMiddleware._apply_event_to_messages(messages, event)
    return count_tokens_approximately(effective)


async def load_deep_messages(
    checkpointer: FredSqlCheckpointer, snapshot: CheckpointTuple
) -> list[AnyMessage]:
    checkpoint = snapshot.checkpoint
    channel = DeltaChannel(
        lambda state, writes: _messages_delta_reducer(state, list(writes)), list
    )
    if "messages" in checkpoint["channel_values"]:
        return channel.from_checkpoint(checkpoint["channel_values"]["messages"]).get()
    if "messages" not in checkpoint["channel_versions"]:
        return []

    history = await checkpointer.aload_message_history(snapshot)

    def replay() -> list[AnyMessage]:
        rebuilt = channel.from_checkpoint(history.get("seed", []))
        rebuilt.replay_writes(history["writes"])
        return rebuilt.get()

    return await asyncio.to_thread(replay)


class PendingDeepHistory(CompositeBackend):
    """Stage one isolated recovery file for a maintenance checkpoint."""

    def __init__(self, backend: CompositeBackend, previous_path: str | None) -> None:
        super().__init__(
            backend.default, backend.routes, artifacts_root=backend.artifacts_root
        )
        self._previous_path = previous_path
        self._file: tuple[str, str] | None = None

    async def adownload_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        if self._previous_path is None:
            return []
        # Link to earlier sections without duplicating them at each /compact.
        return [
            FileDownloadResponse(
                path=paths[0],
                content=f"Earlier compacted history: {self._previous_path}\n\n".encode(),
            )
        ]

    async def awrite(self, file_path: str, content: str) -> WriteResult:
        self._file = (file_path, content)
        return WriteResult(path=file_path)

    async def aedit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        # A fresh native session ID keeps the old archive intact until commit.
        self._file = (file_path, new_string)
        return EditResult(path=file_path, occurrences=1)

    async def publish(self) -> bool:
        if self._file is None:
            return True
        deadline = monotonic() + 5
        token = storage_deadline.set(min(storage_deadline.get() or deadline, deadline))
        try:
            async with asyncio.timeout(6):
                result = await super().awrite(*self._file)
        except TimeoutError:
            return False
        finally:
            storage_deadline.reset(token)
        return result.path is not None and result.error is None

    async def discard(self) -> None:
        if self._file is None:
            return
        backend, path = self._get_backend_and_key(self._file[0])
        try:
            if isinstance(backend, ConversationNamespaceBackend):
                await backend.discard_staged_file(path)
            else:
                result = await super().adelete(self._file[0])
                if result.error:
                    logger.warning("event=deep_compaction_archive_discard_failed")
        except ConversationScratchpadError:
            logger.warning("event=deep_compaction_archive_discard_failed")


async def compact_deep_context(
    model: BaseChatModel,
    backend: CompositeBackend,
    messages: list[AnyMessage],
    event: SummarizationEvent | None,
    latest_exchange_start: int,
    tracing: TracingKpiMiddleware,
) -> tuple[dict[str, Any], PendingDeepHistory] | None:
    archive = PendingDeepHistory(backend, event.get("file_path") if event else None)
    engine = DeepContextSummarizationMiddleware(
        model=model,
        backend=archive,
        keep_messages=len(messages) - latest_exchange_start,
        tracing=tracing,
    )
    (tool,) = SummarizationToolMiddleware(engine).tools
    runtime = ToolRuntime(
        state={"messages": messages, SUMMARIZATION_EVENT_KEY: event},
        config={},
        context=None,
        store=None,
        stream_writer=lambda _: None,
        tool_call_id="compact",
    )
    try:
        async with asyncio.timeout(20):
            result = await tool.ainvoke({"runtime": runtime})
    except TimeoutError:
        return None
    if not isinstance(result, Command) or not isinstance(result.update, dict):
        return None
    summary = cast(
        SummarizationEvent | None, result.update.get(SUMMARIZATION_EVENT_KEY)
    )
    if summary is None or summary["cutoff_index"] != latest_exchange_start:
        return None
    # The command's ToolMessage belongs to the tool protocol, outside the chat.
    return {
        SUMMARIZATION_EVENT_KEY: summary,
        SUMMARIZATION_SESSION_ID_KEY: result.update[SUMMARIZATION_SESSION_ID_KEY],
    }, archive


def detach_deep_history_path(event: Any) -> Any:
    """Keep the summary of the selected checkpoint when forking its state."""
    if not isinstance(event, dict):
        return event
    file_path = event.get("file_path")
    summary = event.get("summary_message")
    if not isinstance(file_path, str) or not isinstance(summary, HumanMessage):
        return event
    if not isinstance(summary.content, str):
        return event
    recovery = f"The full conversation history has been saved to {file_path} should you need to refer back to it for details.\n\n"
    return {
        **event,
        "file_path": None,
        "summary_message": summary.model_copy(
            update={"content": summary.content.replace(recovery, "", 1)}
        ),
    }
