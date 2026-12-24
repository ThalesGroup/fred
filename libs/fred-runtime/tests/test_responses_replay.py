# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Verify Responses replay at the boundary that serializes a resumed conversation."""

import json
from typing import cast

import pytest
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.support.reasoning_replay import store_reasoning
from fred_sdk.contracts.weaver import WeaverRuntimeBinding
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from test_inference_admission import build
from test_inference_connection import (
    APIM_RESPONSES,
    admission_of,
    body_of,
    checked_client,
    routed,
    turn,
    valid_request,
)
from test_inference_connection import transport as transport

pytestmark = [pytest.mark.asyncio, pytest.mark.usefixtures("transport")]


def _binding(
    replay: str,
    name: str,
    revision: int,
    write: str | None,
    effort: str | None = "high",
) -> WeaverRuntimeBinding:
    data = admission_of(APIM_RESPONSES, model=name, reasoning_effort=effort).model_dump(
        mode="json"
    )
    data["inference"]["selection"]["source_revision"] = revision
    key = data["inference"]["selection"]["key"]
    offer = next(o for o in data["models"]["offers"] if o["key"] == key)
    offer["metadata"].update(
        reasoning=True,
        reasoning_transport="responses",
        reasoning_write_transport=write,
        reasoning_replay=replay,
    )
    return WeaverRuntimeBinding.model_validate(data)


def _model(
    replay: str, name: str = "first", revision: int = 1, *, write: str | None = None
) -> ChatOpenAI:
    binding = _binding(replay, name, revision, write)
    with turn(binding):
        return cast(ChatOpenAI, build(routed(APIM_RESPONSES), binding))


@pytest.mark.parametrize("effort", ["medium", None])
async def test_responses_summary_follows_the_admitted_effort(effort, transport):
    binding = _binding("opaque_items", "first", 1, None, effort)
    with turn(binding):
        model = build(routed(APIM_RESPONSES), binding)
        await model.ainvoke("Question")
        with pytest.raises(AuthorityLostError):
            await checked_client(model).send(
                valid_request(
                    APIM_RESPONSES,
                    model="first",
                    reasoning={"effort": "medium", "summary": "detailed"},
                )
            )
    [request] = transport.calls
    body = body_of(request)
    if effort:
        assert body["reasoning"] == {"effort": effort, "summary": "auto"}
        assert body["include"] == ["reasoning.encrypted_content"]
    else:
        assert "reasoning" not in body and "include" not in body


def _answer(model: ChatOpenAI, label: str) -> AIMessage:
    message = AIMessage(
        content=[
            {
                "type": "reasoning",
                "id": f"rs_{label}",
                "encrypted_content": f"opaque-{label}",
                "summary": [{"type": "summary_text", "text": f"Summary {label}"}],
            },
            {"type": "text", "id": f"msg_{label}", "text": f"Answer {label}"},
        ],
        response_metadata={"id": f"resp_{label}"},
    )
    store_reasoning(model, message)
    return message


@pytest.mark.parametrize("change", ["model", "revision", "source"])
@pytest.mark.parametrize("mode", ["opaque_items", "auto"])
async def test_opaque_items_keep_only_native_reasoning_in_a_mixed_history(change, mode):
    model = _model(mode)
    native = _answer(_model("opaque_items"), "native")
    name = "second" if change == "model" else "first"
    revision = 2 if change == "revision" else 1
    foreign = _answer(_model("opaque_items", name, revision), "foreign")
    if change == "source":
        foreign.additional_kwargs["fred_replay"]["origin"]["source_id"] = "elsewhere"
    before = [message.model_copy(deep=True) for message in (native, foreign)]
    payload = model._get_request_payload(
        [
            HumanMessage("One"),
            native,
            HumanMessage("Two"),
            foreign,
            HumanMessage("Three"),
        ]
    )

    assert "previous_response_id" not in payload
    assert payload["store"] is False
    assert payload["include"] == ["reasoning.encrypted_content"]
    assert payload["reasoning"] == {"effort": "high", "summary": "auto"}
    assert [item for item in payload["input"] if item["type"] == "reasoning"] == [
        before[0].content[0]
    ]
    wire = json.dumps(payload["input"])
    assert "Answer foreign" in wire and "Answer native" in wire
    for private in (
        "rs_foreign",
        "opaque-foreign",
        "msg_foreign",
        "Summary foreign",
        "fred_replay",
    ):
        assert private not in wire
    assert [native, foreign] == before


@pytest.mark.parametrize("write", [None, "responses"])
async def test_server_reference_keeps_current_instructions_and_only_the_new_question(
    write,
):
    model = _model("server_reference", write=write)
    history = [
        SystemMessage("Current instructions"),
        HumanMessage("Already answered"),
        _answer(model, "native"),
        HumanMessage("New question"),
    ]
    payload = model._get_request_payload(history)

    assert payload["previous_response_id"] == "resp_native"
    assert [(item["role"], item["content"]) for item in payload["input"]] == [
        ("system", "Current instructions"),
        ("user", "New question"),
    ]


@pytest.mark.parametrize("replay", ["opaque_items", "server_reference"])
async def test_responses_does_not_replay_with_a_chat_write_format(replay):
    model = _model(replay, write="reasoning_content")
    answer = _answer(model, "native")
    payload = model._get_request_payload([answer, HumanMessage("Next")])
    assert "previous_response_id" not in payload
    assert [(item["role"], item["content"]) for item in payload["input"]] == [
        (
            "assistant",
            [{"type": "output_text", "text": "Answer native", "annotations": []}],
        ),
        ("user", "Next"),
    ]


@pytest.mark.parametrize(
    "latest",
    ["foreign", "unattributed", "chatcmpl_recent", "resp_", "resp_bad id", "stateless"],
)
async def test_server_reference_never_skips_a_more_recent_answer(latest):
    model = _model("server_reference")
    previous = _answer(model, "earlier")
    origin = _model("server_reference", "second") if latest == "foreign" else model
    answer = _answer(origin, "recent")
    if latest == "unattributed":
        answer.additional_kwargs.pop("fred_replay")
    if latest.startswith(("resp_", "chatcmpl_")):
        answer.response_metadata["id"] = latest
    payload = model._get_request_payload(
        [
            HumanMessage("One"),
            previous,
            HumanMessage("Two"),
            answer,
            HumanMessage("Three"),
        ],
        store=latest != "stateless",
        previous_response_id="resp_untrusted",
    )

    assert "previous_response_id" not in payload
    wire = json.dumps(payload["input"])
    assert "Answer earlier" in wire and "Answer recent" in wire and "Three" in wire
    for private in (
        "rs_recent",
        "msg_recent",
        "opaque-recent",
        "Summary recent",
        "fred_replay",
    ):
        assert private not in wire
