"""Drive shipped Fred runtimes in process, with one isolated session per attempt."""

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
from uuid import uuid4

from fred_agents.deep_assistant import DEEP_ASSISTANT_AGENT
from fred_agents.general_assistant import GENERAL_ASSISTANT_AGENT
from fred_capability_spreadsheet.capability import SpreadsheetCapability
from fred_core.filesystem.local_filesystem import LocalFilesystem
from fred_runtime.capabilities.assembly import CapabilityAgentBlock
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.deep.deep_runtime import DeepAgentRuntime
from fred_runtime.react.react_runtime import ReActRuntime
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
    ToolCarrierMiddleware,
)
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    PublishedArtifact,
    RuntimeContext,
)
from fred_sdk.contracts.react_contract import ReActInput, ReActMessage, ReActMessageRole
from fred_sdk.contracts.runtime import (
    ChatModelFactoryPort,
    ExecutionConfig,
    RuntimeServices,
    WorkspaceFsPort,
)
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.memory import InMemorySaver

from .runtime_tools import fixture_tools


class OutputWorkspace(WorkspaceFsPort):
    """Store native downloads under the display filename in this attempt."""

    def __init__(self, outputs: Path):
        self.outputs = outputs

    def bind(self, binding):
        pass

    async def write(self, path, content, *, content_type=None, title=None):
        name = Path(title or path).name
        target = self.outputs / name
        if target.is_symlink() or name in {"", ".", ".."}:
            raise ValueError("Invalid artifact filename")
        target.write_bytes(content)
        # A local download has no HTTP URL. Fred skips the web preview.
        return PublishedArtifact(
            key=name, file_name=name, size=len(content), mime=content_type, title=name
        )


class MistralFactory(ChatModelFactoryPort):
    def __init__(self, model: str):
        self.model = model

    def build(self, definition, binding):
        return ChatOpenAI(
            model=self.model,
            base_url="https://api.mistral.ai/v1",
            api_key=os.environ["MISTRAL_API_KEY"],
            temperature=0,
            stream_usage=True,
            timeout=90,
            max_retries=2,
        )


async def run(
    harness: str, model: str, prompt: str, inputs: Path, outputs: Path, events: Path
) -> dict:
    """Return execution status separately from any verdict about answer quality."""
    started = monotonic()
    secret = os.environ.get("MISTRAL_API_KEY")
    if not secret:
        raise ValueError("Set MISTRAL_API_KEY before executing the baseline")

    def redact(text: str) -> str:
        return text.replace(secret, "[redacted]")

    definition = {"react": GENERAL_ASSISTANT_AGENT, "deep": DEEP_ASSISTANT_AGENT}[
        harness
    ]
    session = uuid4().hex
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(),
        portable_context=PortableContext(
            request_id=session,
            correlation_id=session,
            actor="eval",
            tenant="eval",
            environment=PortableEnvironment.DEV,
            session_id=session,
            agent_id=definition.agent_id,
        ),
    )
    outputs.mkdir(parents=True, exist_ok=True)
    services = RuntimeServices(
        chat_model_factory=MistralFactory(model),
        checkpointer=InMemorySaver(),
        workspace_fs=OutputWorkspace(outputs),
    )
    # Omit an instance ID so the native tool uses its per-turn revision state.
    context = CapabilityContext(
        identity=CapabilityIdentity(user_id="eval", session_id=session),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=services,
    )
    tools = (*fixture_tools(inputs, outputs), *SpreadsheetCapability().tools(context))
    block = CapabilityAgentBlock(
        middleware=(ToolCarrierMiddleware(tools, capability_id="eval_inputs"),),
        hitl={},
        tools=tools,
    )
    answer = ""
    error = None
    final = False
    metrics = dict(
        agent_id=definition.agent_id,
        tool_calls=0,
        tool_errors=0,
        output_formats=["text", "xlsx"],
    )
    task = ReActInput(
        messages=(
            ReActMessage(
                role=ReActMessageRole.USER,
                content=prompt
                + "\n\nUse list_inputs, search_inputs and read_input for supplied files. Use submit_text for requested text deliverables. The scratchpad, if available, is separate from the inputs and submissions.",
            ),
        )
    )
    with TemporaryDirectory() as root, events.open("w", encoding="utf-8") as log:
        fs = ConversationFilesystemService(LocalFilesystem(root), session)
        runtime = (
            DeepAgentRuntime(
                definition=definition,
                services=services,
                capability_block=block,
                conversation_filesystem=fs,
            )
            if harness == "deep"
            else ReActRuntime(
                definition=definition, services=services, capability_block=block
            )
        )
        try:
            runtime.bind(binding)
            await runtime.activate()
            executor = await runtime.get_executor()
            async for event in executor.stream(
                task, ExecutionConfig(session_id=session)
            ):
                data = event.model_dump(mode="json")
                data["elapsed_ms"] = round((monotonic() - started) * 1000)
                print(
                    redact(json.dumps(data, ensure_ascii=False)), file=log, flush=True
                )
                kind = data["kind"]
                if kind == "tool_call":
                    metrics["tool_calls"] += 1
                elif kind == "tool_result" and data["is_error"]:
                    metrics["tool_errors"] += 1
                elif kind == "final":
                    final = True
                    answer = redact(data["content"])
                    metrics.update(
                        {
                            key: data.get(key)
                            for key in ("token_usage", "model_name", "finish_reason")
                        }
                    )
                elif kind in {
                    "execution_error",
                    "node_error",
                    "awaiting_human",
                    "execution_interrupted",
                }:
                    error = redact(
                        data.get("message") or data.get("error_message") or kind
                    )
        except Exception as exc:
            error = redact(f"{type(exc).__name__}: {exc}")[:1000]
        finally:
            await runtime.dispose()
    if not final and not error:
        error = "No final event"
    metrics["duration_ms"] = round((monotonic() - started) * 1000)
    return dict(
        answer=answer,
        metrics=metrics,
        status="error" if error else "completed",
        error=error,
    )
