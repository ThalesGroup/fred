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

"""Tell each ReAct or Deep model call who the signed-in user is."""

from collections.abc import Awaitable, Callable

from fred_sdk.contracts.context import BoundRuntimeContext
from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.messages import SystemMessage

from fred_runtime.runtime_support.user_identity import user_identity_instruction


class UserIdentityMiddleware(AgentMiddleware):
    def __init__(self, binding: BoundRuntimeContext) -> None:
        super().__init__()
        self._instruction = user_identity_instruction(binding.runtime_context)

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        if self._instruction is None:
            return await handler(request)
        prompt = request.system_prompt or ""
        prompt = f"{prompt}\n\n{self._instruction}" if prompt else self._instruction
        return await handler(
            request.override(system_message=SystemMessage(content=prompt))
        )
