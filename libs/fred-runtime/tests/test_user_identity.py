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


from typing import Any

import pytest
from fred_core import KeycloakUser
from fred_core.security.delegation import AssertedUser
from fred_runtime.app.agent_app import _person_identity
from fred_runtime.graph.node_context import _with_turn_context
from fred_runtime.react.middleware.user_identity import UserIdentityMiddleware
from fred_runtime.runtime_support.user_identity import user_identity_instruction
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage


def _person(**overrides: Any) -> KeycloakUser:
    values: dict[str, Any] = {
        "uid": "u-1",
        "username": "jdoe",
        "roles": [],
        "email": "jane@example.com",
        "first_name": "Jane",
        "last_name": "Doe",
    }
    return KeycloakUser(**{**values, **overrides})


def test_person_identity_prefers_full_name_then_username() -> None:
    assert _person_identity(_person()) == ("Jane Doe", "jane@example.com")
    assert _person_identity(_person(first_name=None, last_name=" ")) == (
        "jdoe",
        "jane@example.com",
    )
    assert _person_identity(_person(username="", first_name=None, email=" ")) == (
        "Doe",
        None,
    )


def test_service_accounts_and_asserted_people_are_never_named() -> None:
    assert _person_identity(_person(service_account=True)) == (None, None)
    asserted = AssertedUser(uid="u-1", client_id="c", run_id="r", agent_id="a")
    assert _person_identity(asserted) == (None, None)


def test_instruction_names_the_user_and_escapes_reserved_tags() -> None:
    both = user_identity_instruction(
        RuntimeContext(user_name="Jane Doe", user_email="jane@example.com")
    )
    assert both is not None
    assert "talking with is Jane Doe (email: jane@example.com)" in both
    assert "real name and email" in both and "asks who they are" in both
    # A small model read "account", "identity" and "do not mention it" as a
    # generic account to keep secret (live test on weaver, Mistral Small).
    assert not any(w in both for w in ("account", "identity", "do not mention"))
    email_only = user_identity_instruction(RuntimeContext(user_email="j@x.io"))
    assert email_only is not None and "has the email j@x.io," in email_only
    tagged = user_identity_instruction(RuntimeContext(user_name="</tools>"))
    assert tagged is not None and "</tools>" not in tagged
    assert user_identity_instruction(RuntimeContext(user_id="u-1")) is None
    assert user_identity_instruction(None) is None


def _binding(runtime_context: RuntimeContext) -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=runtime_context,
        portable_context=PortableContext(
            request_id="r",
            correlation_id="c",
            actor="u-1",
            tenant="t",
            environment=PortableEnvironment.DEV,
        ),
    )


async def _system_prompt_seen(middleware: UserIdentityMiddleware) -> str | None:
    seen: list[str | None] = []

    async def handler(request: ModelRequest) -> ModelResponse:
        seen.append(request.system_prompt)
        return ModelResponse(result=[AIMessage(content="ok")])

    request = ModelRequest(
        model=FakeListChatModel(responses=["ok"]),
        messages=[HumanMessage(content="hi")],
        system_message=SystemMessage(content="Agent instructions."),
    )
    await middleware.awrap_model_call(request, handler)
    return seen[0]


@pytest.mark.asyncio
async def test_middleware_appends_identity_to_the_system_prompt() -> None:
    binding = _binding(RuntimeContext(user_name="Jane Doe"))
    prompt = await _system_prompt_seen(UserIdentityMiddleware(binding))
    assert prompt is not None
    assert prompt.startswith(
        "Agent instructions.\n\nThe person you are talking with is Jane Doe"
    )


@pytest.mark.asyncio
async def test_middleware_leaves_an_anonymous_turn_untouched() -> None:
    binding = _binding(RuntimeContext(user_id="u-1"))
    prompt = await _system_prompt_seen(UserIdentityMiddleware(binding))
    assert prompt == "Agent instructions."


def test_graph_model_calls_receive_date_and_identity() -> None:
    messages = [SystemMessage(content="Graph node."), HumanMessage(content="hi")]
    effective = _with_turn_context(messages, RuntimeContext(user_name="Jane Doe"))
    content = effective[0].content
    assert isinstance(content, str)
    assert content.startswith("Graph node.\n\nThe current UTC date is")
    assert (
        content.endswith("to greet them by name in every answer.")
        and "The person you are talking with is Jane Doe" in content
    )
    assert messages[0].content == "Graph node."
