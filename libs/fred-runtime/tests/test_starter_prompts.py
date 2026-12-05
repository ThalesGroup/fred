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

"""Starter prompts: one structured call on the creation assistant's model."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from fastapi import HTTPException
from fred_core.security.structure import KeycloakUser
from fred_runtime.app import agent_app as agent_app_module
from fred_runtime.app import creation_assistant, starter_prompts
from fred_runtime.common.outbound_credentials import set_delegation_runtime
from fred_sdk.contracts.agent_draft import (
    MAX_STARTER_PROMPT_CHARS,
    StarterPromptsPodRequest,
    StarterPromptsRequest,
    StarterPromptsResult,
)
from test_capability_endpoints_1974 import _app_with_capabilities
from test_creation_assistant import (  # noqa: F401 - fixtures used by name
    _StructuredModel,
    draft_admission,
    kpi,
)

pytestmark = pytest.mark.usefixtures("offline_pod_infrastructure")

_ROUTE = "/pod/v1/agents/creation-assistant/starter-prompts"


def _model(prompts: list[str]) -> _StructuredModel:
    return _StructuredModel(
        responses=[""],
        answer={"starter_prompts": prompts},
        seen=[],
        methods=[],
        schemas=[],
        cancelled=[],
    )


def _request(**kwargs: Any) -> StarterPromptsRequest:
    payload: dict[str, Any] = {
        "system_prompt": "You compare supplier offers for buyers.",
        "language": "fr",
        "agent_name": "Comparateur",
        "agent_description": "Compare les offres.",
        "capabilities": [
            {"id": "document_access", "name": "Documents", "description": "Search"}
        ],
    }
    payload.update(kwargs)
    return StarterPromptsRequest.model_validate(payload)


def _generate(model: _StructuredModel, request: StarterPromptsRequest | None = None):
    return asyncio.run(
        starter_prompts.generate_starter_prompts(request or _request(), model, "m")
    )


def test_prompts_are_cleaned_deduplicated_and_capped(kpi) -> None:  # noqa: F811
    result = _generate(
        _model(
            [
                "  **Compare** les offres jointes ",
                "Compare les offres jointes",
                "   ",
                "mot " * 80,
                "Quel fournisseur est le moins cher ?",
                "Une quatrième",
            ]
        )
    )
    assert result.starter_prompts[0] == "Compare les offres jointes"
    assert len(result.starter_prompts) == 3
    assert len(result.starter_prompts[1]) <= MAX_STARTER_PROMPT_CHARS
    assert result.starter_prompts[2] == "Quel fournisseur est le moins cher ?"


def test_messages_delimit_the_agent_and_name_the_language(kpi) -> None:  # noqa: F811
    model = _model(["Compare les offres"])
    _generate(model)
    system, human = model.seen[0]
    assert "French" in str(system.content) or "fr" in str(system.content)
    content = str(human.content)
    assert "=== BEGIN AGENT ===" in content and "=== END AGENT ===" in content
    assert "You compare supplier offers for buyers." in content
    assert "- Documents: Search" in content


@pytest.mark.parametrize("prompts", [[], ["  ", "**"]])
def test_no_usable_prompt_is_502(kpi, prompts) -> None:  # noqa: F811
    with pytest.raises(HTTPException) as error:
        _generate(_model(prompts))
    assert error.value.status_code == 502


def test_usage_counts_with_the_creation_assistant(kpi) -> None:  # noqa: F811
    _generate(_model(["Compare les offres"]))
    event = kpi.calls[-1]
    assert event["name"] == creation_assistant.USAGE_METRIC
    assert event["quantities"] == {"input_tokens": 120, "output_tokens": 80}
    assert event["dims"]["status"] == "ok"


def test_request_needs_instructions() -> None:
    with pytest.raises(ValueError):
        _request(system_prompt="  ")


def test_http_route_returns_the_prompts_and_discards_delegation(
    tmp_path,
    monkeypatch,
    draft_admission,  # noqa: F811
):
    admission, credentials = draft_admission
    monkeypatch.setattr(
        agent_app_module,
        "_make_user_dependency",
        lambda *_: lambda: KeycloakUser(uid="person", username="person", roles=[]),
    )
    monkeypatch.setattr(
        agent_app_module,
        "_admit_run_credentials",
        lambda *_args, **_kwargs: credentials,
    )

    async def handle(body, *, caller, credentials, template_keys):
        assert body.template_id == admission.template_id
        assert caller.uid == "person"
        return StarterPromptsResult(starter_prompts=["Compare les offres"])

    monkeypatch.setattr(starter_prompts, "handle_starter_prompts_request", handle)
    client = _app_with_capabilities(tmp_path, monkeypatch)
    set_delegation_runtime(credentials._runtime)
    try:
        body = StarterPromptsPodRequest(
            **_request().model_dump(),
            space_id=admission.space.id,
            template_id=admission.template_id,
        )
        response = client.post(_ROUTE, json=body.model_dump(mode="json"))
        assert response.status_code == 200
        assert response.json() == {"starter_prompts": ["Compare les offres"]}
    finally:
        client.__exit__(None, None, None)
