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

"""Inject attachment pixels into the effective ReAct or Deep model request."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence

from langchain.agents.middleware import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.messages import BaseMessage

from fred_runtime.common.session_vision import (
    PIXELS_ONLY_LINE as PIXELS_ONLY_LINE,
)
from fred_runtime.common.session_vision import (
    SessionImageSource as SessionImageSource,
)
from fred_runtime.common.session_vision import (
    SessionVision,
    images_chars,
    turn_image_requests,
    with_vision_images,
    without_image_descriptions,
)
from fred_runtime.common.session_vision import (
    image_chars as image_chars,
)
from fred_runtime.common.session_vision import (
    omit_pixel_image_descriptions as omit_pixel_image_descriptions,
)
from fred_runtime.react.react_tool_binding import is_builtin_read_image
from fred_runtime.support.tool_loop import total_char_len


class VisionAttachmentsMiddleware(AgentMiddleware):
    def __init__(
        self,
        *,
        source: SessionImageSource | None = None,
        session_id: str | None = None,
        vision: SessionVision | None = None,
        max_history_chars: int | None = None,
        include_turn_images: bool = True,
    ) -> None:
        super().__init__()
        if vision is None:
            if source is None:
                raise ValueError("Vision attachments require an image source.")
            vision = SessionVision(source, session_id=session_id)
        self._vision = vision
        self._max_history_chars = max_history_chars
        self._include_turn_images = include_turn_images

    async def reserved_chars(self, messages: Sequence[BaseMessage] = ()) -> int:
        return images_chars(
            await self._vision.select(
                turn_image_requests(messages),
                include_turn_images=self._include_turn_images,
            )
        )

    def release(self) -> None:
        self._vision.release()

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        images = await self._vision.select(
            turn_image_requests(request.messages),
            include_turn_images=self._include_turn_images,
        )
        if (
            self._max_history_chars is not None
            and total_char_len(request.messages) + images_chars(images)
            > self._max_history_chars
        ):
            return await handler(request)
        messages = with_vision_images(request.messages, images)
        if messages is request.messages:
            system = request.system_message
            if (
                system
                and isinstance(system.content, str)
                and "(last opened)" not in system.content
            ):
                uid = self._vision.previous_read_uid(request.messages)
                if uid is not None:
                    system = system.model_copy(
                        update={
                            "content": f"{system.content}\nLast opened conversation image: [{uid}]."
                        }
                    )
                    return await handler(request.override(system_message=system))
            return await handler(request)
        system = request.system_message
        tools = request.tools
        if self._vision.covers_all_readable(images):
            tools = [tool for tool in tools if not is_builtin_read_image(tool)]
        try:
            return await handler(
                request.override(
                    messages=messages,
                    tools=tools,
                    system_message=without_image_descriptions(system, images)
                    if system
                    else None,
                )
            )
        except Exception as exc:
            if not self._vision.retry_without_images(exc, images):
                raise
            return await handler(request)
