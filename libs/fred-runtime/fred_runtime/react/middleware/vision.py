# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""One final-input image adapter shared by ReAct and Deep, including its children."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Annotated, Any, cast

from fred_sdk.contracts.builtin_tool_refs import TOOL_REF_READ_IMAGE
from langchain.agents.middleware import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.callbacks import BaseCallbackHandler
from langchain_core.messages import AnyMessage, BaseMessage
from langchain_core.runnables.config import (
    ensure_config,
    merge_configs,
    set_config_context,
)
from langchain_core.tools import InjectedToolCallId, tool

from fred_runtime.common.vision import TurnImages, rejects_images
from fred_runtime.model_routing.turn import current_turn
from fred_runtime.runtime_support.run_scope import RunScope


class _Emission(BaseCallbackHandler):
    emitted = False

    def on_llm_new_token(
        self, token: str | list[str | dict[str, Any]], **kwargs
    ) -> None:
        self.emitted = True


def turn_images() -> TurnImages | None:
    scope = RunScope.current()
    return (
        current_turn().images
        if scope is not None and scope.turn_authority is not None
        else None
    )


class VisionMiddleware(AgentMiddleware):
    def __init__(
        self,
        *,
        automatic: bool = True,
        max_chars: int = 200_000,
        register_tool: bool = True,
    ) -> None:
        super().__init__()
        self.automatic = automatic
        self.max_chars = max_chars
        images = turn_images()
        self.tools = []
        if images is None or not images.references:
            return

        @tool(TOOL_REF_READ_IMAGE, response_format="content_and_artifact")
        async def read_image(
            document_uid: str, tool_call_id: Annotated[str, InjectedToolCallId]
        ):
            """See an authorized image from this conversation by document_uid.

            Use this for historical images or when a child needs image pixels.
            Pixels are available to subsequent model calls in this turn only.
            """
            result = await images.read(document_uid)
            images.read_calls.add(tool_call_id)
            return result.blocks[0].text, result

        self.tools = [read_image] if register_tool else []

    async def awrap_tool_call(self, request, handler):
        result = await handler(request)
        images = turn_images()
        call_id = request.tool_call.get("id")
        if images and call_id and request.tool_call["name"] == TOOL_REF_READ_IMAGE:
            images.read_calls.add(call_id)
        return result

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        images = turn_images()
        if images is None:
            return await handler(request)
        identifiers = images.requested(
            cast(list[BaseMessage], request.messages), automatic=self.automatic
        )
        if not identifiers:
            return await handler(request)
        messages = await images.messages(
            cast(list[BaseMessage], request.messages),
            request.model,
            identifiers,
            max_chars=self.max_chars,
        )
        if messages is request.messages:
            return await handler(request)

        async def invoke(messages: list[BaseMessage]) -> ModelResponse:
            return await handler(
                request.override(messages=cast(list[AnyMessage], messages))
            )

        emission = _Emission()
        config = merge_configs(ensure_config(), {"callbacks": [emission]})
        with set_config_context(config) as context:
            try:
                return await asyncio.create_task(invoke(messages), context=context)
            except Exception as exc:
                if (
                    emission.emitted
                    or not rejects_images(exc)
                    or not images.supports(request.model)
                ):
                    raise
                fallback = await images.messages(
                    cast(list[BaseMessage], request.messages),
                    request.model,
                    identifiers,
                    pixels=False,
                )
                return await asyncio.create_task(invoke(fallback), context=context)
