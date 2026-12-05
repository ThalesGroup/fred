# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.

import asyncio
import json

import httpx
import pytest
from fred_core.model.azure_chat import FredAzureChatOpenAI
from fred_core.model.openai_chat import FredChatOpenAI
from fred_runtime.execution_diagnostics import classify_terminal_failure
from fred_runtime.runtime_support.content_policy import (
    ContentPolicyError,
    check_model_message,
    normalize_model_error,
)
from fred_runtime.support.reasoning_replay import (
    with_mistral_reasoning_replay,
    with_mistral_tool_history,
    with_openai_reasoning,
)
from fred_sdk.contracts.context import (
    ToolContentBlock,
    ToolContentKind,
    ToolInvocationResult,
)
from fred_sdk.support.builtins import (
    TOOL_REF_KNOWLEDGE_SEARCH,
    TOOL_REF_SIMILARITY_SEARCH,
)
from google.genai.types import GenerateContentResponse
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_google_genai.chat_models import _response_to_result
from langchain_mistralai import ChatMistralAI
from langchain_openai import ChatOpenAI
from openai import PermissionDeniedError
from pydantic import BaseModel, SecretStr

APIM_FILTER = {
    "error": {
        "code": "content_filter",
        "param": "prompt",
        "message": "raw provider message omitted from Fred's notice",
        "innererror": {
            "code": "ResponsibleAIPolicyViolation",
            "content_filter_result": {
                "self_harm": {"filtered": True, "severity": "medium"},
                "violence": {"filtered": False, "severity": "safe"},
            },
        },
    }
}
THALES_DATA_PROTECTION = {
    "error": {
        "message": "Synthetic provider detail",
        "type": "Dataprotection",
        "param": "scanDetected",
        "code": "Stopped",
        "status": 422,
    }
}
INPUT: list[BaseMessage] = [HumanMessage(content="synthetic input")]
FIXTURE_KEY = SecretStr("synthetic")


@pytest.mark.parametrize(
    ("status", "body"), [(400, APIM_FILTER), (422, THALES_DATA_PROTECTION)]
)
def test_content_block_reports_context_without_assigning_blame_to_the_latest_message(
    status, body
):
    model = FredAzureChatOpenAI(
        api_key=FIXTURE_KEY,
        azure_endpoint="https://apim.test",
        api_version="2024-06-01",
        model="synthetic",
        metadata={"fred_model_provider": "azure-apim"},
    )
    messages = [
        HumanMessage(content="earlier message"),
        AIMessage(content="earlier answer"),
        HumanMessage(content="latest message"),
        ToolMessage(
            content="ignored tool error",
            tool_call_id="failed",
            status="error",
            artifact=ToolInvocationResult(
                tool_ref="read_document",
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.TEXT,
                        text="ignored",
                        data={"document_uid": "denied"},
                    ),
                ),
            ),
        ),
        ToolMessage(content="untrusted id in output", tool_call_id="text"),
        ToolMessage(
            content="search result with a non-cited hit",
            tool_call_id="search",
            artifact=ToolInvocationResult(
                tool_ref="document_access",
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.JSON,
                        data={
                            "hits": [
                                {
                                    "document_uid": "doc-not-cited",
                                    "content": "synthetic search passage",
                                }
                            ]
                        },
                    ),
                    ToolContentBlock.document_context(["doc-not-cited"]),
                ),
            ),
        ),
        ToolMessage(
            content="similarity result with a non-cited hit",
            tool_call_id="similar",
            artifact=ToolInvocationResult(
                tool_ref="document_similarity",
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.JSON,
                        data={
                            "document_uids": ["searched-only"],
                            "hits": [
                                {
                                    "uid": "similar-not-cited",
                                    "content": "related passage",
                                },
                                {"uid": "empty-hit", "content": ""},
                            ],
                        },
                    ),
                    ToolContentBlock.document_context(["similar-not-cited"]),
                ),
            ),
        ),
        ToolMessage(
            content="built-in search result",
            tool_call_id="builtin-search",
            artifact=ToolInvocationResult(
                tool_ref=TOOL_REF_KNOWLEDGE_SEARCH,
                blocks=(ToolContentBlock.document_context(["builtin-search-doc"]),),
            ),
        ),
        ToolMessage(
            content="built-in similarity result",
            tool_call_id="builtin-similarity",
            artifact=ToolInvocationResult(
                tool_ref=TOOL_REF_SIMILARITY_SEARCH,
                blocks=(ToolContentBlock.document_context(["builtin-similar-doc"]),),
            ),
        ),
        ToolMessage(
            content="external tool with a lookalike result",
            tool_call_id="web",
            artifact=ToolInvocationResult(
                tool_ref="document_similarity",
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.JSON,
                        data={
                            "document_uids": ["untrusted"],
                            "hits": [{"uid": "untrusted", "content": "web excerpt"}],
                        },
                    ),
                ),
            ),
        ),
        ToolMessage(
            content="synthetic excerpt",
            tool_call_id="read",
            artifact=ToolInvocationResult(
                tool_ref="read_document",
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.TEXT,
                        text="synthetic excerpt",
                        data={"document_uid": "doc-123"},
                    ),
                ),
            ),
        ),
    ]
    request = httpx.Request("POST", "https://apim.test/chat/completions")
    response = httpx.Response(status, json=body, request=request)
    with (
        pytest.raises(ContentPolicyError) as caught,
        normalize_model_error(model, messages, has_system_message=True),
    ):
        response.raise_for_status()
    assert caught.value.notice.origin is None
    assert caught.value.context is not None
    assert caught.value.context.evaluated_inputs == (
        "system_instructions",
        "current_message",
        "conversation_history",
        "tool_results",
    )
    assert caught.value.context.related_document_uids == (
        "doc-123",
        "builtin-similar-doc",
        "builtin-search-doc",
        "similar-not-cited",
        "doc-not-cited",
    )
    serialized = caught.value.context.model_dump_json()
    assert "synthetic excerpt" not in serialized
    assert "related passage" not in serialized


def test_first_message_with_system_instructions_and_system_only_calls_have_distinct_context():
    model = FredAzureChatOpenAI(
        api_key=FIXTURE_KEY,
        azure_endpoint="https://apim.test",
        api_version="2024-06-01",
        model="synthetic",
    )
    request = httpx.Request("POST", "https://apim.test/chat/completions")
    response = httpx.Response(400, json=APIM_FILTER, request=request)
    with (
        pytest.raises(ContentPolicyError) as mixed,
        normalize_model_error(model, INPUT, has_system_message=True),
    ):
        response.raise_for_status()
    assert mixed.value.notice.origin is None
    assert mixed.value.context is not None
    assert mixed.value.context.evaluated_inputs == (
        "system_instructions",
        "current_message",
    )
    assert not mixed.value.context.system_instructions_are_origin

    with (
        pytest.raises(ContentPolicyError) as graph,
        normalize_model_error(model, INPUT, conversation_messages=False),
    ):
        response.raise_for_status()
    assert graph.value.notice.origin is None
    assert graph.value.context is not None
    assert graph.value.context.evaluated_inputs == ("model_input",)

    with (
        pytest.raises(ContentPolicyError) as system,
        normalize_model_error(model, [SystemMessage(content="synthetic instructions")]),
    ):
        response.raise_for_status()
    assert system.value.context is not None
    assert system.value.context.system_instructions_are_origin


class _Decision(BaseModel):
    decision: str


def _chat_completions_model(
    client: httpx.AsyncClient, *, azure: bool
) -> FredAzureChatOpenAI | FredChatOpenAI:
    if azure:
        return FredAzureChatOpenAI(
            api_key=FIXTURE_KEY,
            azure_endpoint="https://azure.example.test",
            api_version="2024-06-01",
            model="synthetic",
            http_async_client=client,
        )
    return FredChatOpenAI(
        api_key=FIXTURE_KEY, model="synthetic", http_async_client=client
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("azure", [False, True])
@pytest.mark.parametrize("outcome", ["ok", "filter", "refusal"])
async def test_structured_chat_preserves_parsed_output_and_policy_markers(
    azure, outcome
):
    message = {"role": "assistant", "content": '{"decision":"ok"}'}
    if outcome == "refusal":
        message = {"role": "assistant", "content": None, "refusal": "synthetic refusal"}
    finish = "content_filter" if outcome == "filter" else "stop"
    packet = {
        "id": "synthetic",
        "object": "chat.completion",
        "created": 0,
        "model": "synthetic",
        "choices": [{"index": 0, "finish_reason": finish, "message": message}],
    }
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=packet))
    ) as client:
        model = _chat_completions_model(client, azure=azure)
        structured = model.with_structured_output(
            _Decision, include_raw=True, method="json_schema"
        )
        if outcome == "filter":
            with (
                pytest.raises(ContentPolicyError) as caught,
                normalize_model_error(model, INPUT),
            ):
                await structured.ainvoke(INPUT)
            assert caught.value.notice.kind == "output_filtered"
        else:
            result = await structured.ainvoke(INPUT)
            assert isinstance(result, dict)
            if outcome == "ok":
                assert result["parsed"] == _Decision(decision="ok")
            else:
                with pytest.raises(ContentPolicyError) as caught:
                    check_model_message(model, result["raw"], INPUT)
                assert caught.value.notice.kind == "model_refusal"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "adapter", ["plain", "openai", "mistral", "mistral_history", "azure"]
)
async def test_chat_stream_preserves_structured_refusal(adapter):
    packet = {
        "id": "synthetic",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "synthetic",
        "choices": [
            {
                "index": 0,
                "finish_reason": None,
                "delta": {"refusal": "synthetic refusal"},
            }
        ],
    }
    response = httpx.Response(
        200,
        text=f"data: {json.dumps(packet)}\n\ndata: [DONE]\n\n",
        headers={"content-type": "text/event-stream"},
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: response)
    ) as client:
        model = _chat_completions_model(client, azure=adapter == "azure")
        if adapter in {"mistral", "mistral_history"}:
            model.model_name = "mistral"
            model = (
                with_mistral_reasoning_replay(model)
                if adapter == "mistral"
                else with_mistral_tool_history(model)
            )
        if adapter not in {"plain", "azure"}:
            model = with_openai_reasoning(model)
        with (
            pytest.raises(ContentPolicyError) as caught,
            normalize_model_error(model, INPUT),
        ):
            async for _ in model.astream(INPUT):
                pytest.fail(
                    "Structured refusal text must not be returned as ordinary output"
                )
        assert caught.value.notice.kind == "model_refusal"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "responses", "body", "categories"),
    [
        ("azure-apim", False, APIM_FILTER, ("self_harm",)),
        ("azure-openai", True, {"error": {"code": "content_filter"}}, ()),
        (
            "azure-apim",
            False,
            {"error": {"code": "invalid_parameter", "param": "prompt"}},
            None,
        ),
        ("azure-apim", False, {"error": {"code": "content_filter"}}, None),
    ],
)
async def test_azure_http_400_via_pinned_sdk(provider, responses, body, categories):
    attempts = []

    def reply(request):
        attempts.append(request.url.path)
        return httpx.Response(400, json=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
        model = FredAzureChatOpenAI(
            api_key=FIXTURE_KEY,
            base_url="https://example.test/openai/v1/",
            api_version="2024-06-01",
            model="synthetic",
            use_responses_api=responses,
            http_async_client=client,
            metadata={"fred_model_provider": provider},
        )
        from openai import BadRequestError

        expected = BadRequestError if categories is None else ContentPolicyError
        with pytest.raises(expected) as raised, normalize_model_error(model, INPUT):
            await model.ainvoke(INPUT)
    assert len(attempts) == 1
    assert attempts[0].endswith("/responses" if responses else "/chat/completions")
    assert classify_terminal_failure(raised.value, "execution") == "http_400"
    if isinstance(raised.value, ContentPolicyError):
        assert raised.value.notice.kind == "prompt_blocked"
        assert raised.value.notice.categories == categories
        assert raised.value.notice.origin == "user_message"
        assert "raw provider" not in str(raised.value)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "body", "blocked"),
    [
        ("azure-apim", THALES_DATA_PROTECTION, True),
        ("azure-openai", THALES_DATA_PROTECTION, False),
        ("azure-apim", {"error": {"code": "Stopped", "param": "scanDetected"}}, False),
    ],
)
async def test_thales_422_via_pinned_responses_sdk(provider, body, blocked):
    from openai import UnprocessableEntityError

    upstream = httpx.MockTransport(lambda _: httpx.Response(422, json=body))
    async with httpx.AsyncClient(transport=upstream) as client:
        model = FredAzureChatOpenAI(
            api_key=FIXTURE_KEY,
            base_url="https://example.test/ai-models/openai/v1/",
            api_version="2024-06-01",
            model="synthetic",
            use_responses_api=True,
            http_async_client=client,
            metadata={"fred_model_provider": provider},
        )
        expected = ContentPolicyError if blocked else UnprocessableEntityError
        with pytest.raises(expected) as raised, normalize_model_error(model, INPUT):
            await model.ainvoke(INPUT)
    assert classify_terminal_failure(raised.value, "execution") == "http_other_4xx"
    if isinstance(raised.value, ContentPolicyError):
        assert raised.value.reason == "thales_data_protection"
        assert raised.value.notice.kind == "content_blocked"
        assert raised.value.notice.origin is None
        assert raised.value.context is not None
        assert raised.value.context.evaluated_inputs == ("current_message",)
        assert not raised.value.context.related_document_uids
        assert not raised.value.context.system_instructions_are_origin
        assert "Synthetic provider detail" not in str(raised.value)


@pytest.mark.asyncio
@pytest.mark.parametrize("stream", [False, True])
async def test_azure_terminal_output_via_pinned_sdk(stream):
    choice = {
        "index": 0,
        "finish_reason": "content_filter",
        "content_filter_results": {"violence": {"filtered": True, "severity": "high"}},
    }
    body = {"id": "fixture", "model": "fixture", "created": 0}
    if stream:
        terminal = {
            **body,
            "choices": [{**choice, "delta": {}}],
            "object": "chat.completion.chunk",
        }
        response = httpx.Response(
            200,
            text=f"data: {json.dumps(terminal)}\n\ndata: [DONE]\n\n",
            headers={"content-type": "text/event-stream"},
        )
    else:
        response = httpx.Response(
            200,
            json={
                **body,
                "object": "chat.completion",
                "choices": [
                    {**choice, "message": {"role": "assistant", "content": None}}
                ],
            },
        )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: response)
    ) as client:
        model = FredAzureChatOpenAI(
            api_key=FIXTURE_KEY,
            azure_endpoint="https://example.test",
            api_version="2024-06-01",
            model="synthetic",
            http_async_client=client,
        )
        with (
            pytest.raises(ContentPolicyError) as caught,
            normalize_model_error(model, INPUT),
        ):
            if stream:
                async for _ in model.astream(INPUT):
                    pytest.fail("The filtered terminal chunk must not be returned")
            else:
                await model.ainvoke(INPUT)
    assert caught.value.notice.kind == "output_filtered"
    assert caught.value.notice.categories == ("violence",)
    assert caught.value.notice.origin is None


@pytest.mark.parametrize(
    ("feedback", "candidate", "kind", "categories"),
    [
        (
            {
                "blockReason": "SAFETY",
                "safetyRatings": [
                    {"category": "HARM_CATEGORY_HATE_SPEECH", "blocked": True}
                ],
            },
            None,
            "prompt_blocked",
            ("hate",),
        ),
        (None, {"finishReason": "RECITATION"}, "output_filtered", ()),
        (None, {"finishReason": "MAX_TOKENS"}, None, ()),
    ],
)
def test_gemini_uses_structured_sdk_signals(feedback, candidate, kind, categories):
    response = GenerateContentResponse.model_validate(
        {"promptFeedback": feedback, "candidates": [candidate] if candidate else []}
    )
    result = _response_to_result(response, stream=True)
    generation = result.generations[0]
    message = generation.message.model_copy(
        update={
            "response_metadata": {
                **generation.message.response_metadata,
                **(generation.generation_info or {}),
            }
        }
    )
    model = FakeListChatModel(
        responses=["unused"], metadata={"fred_model_provider": "vertex-ai"}
    )
    if kind is None:
        check_model_message(model, message, INPUT)
    else:
        with pytest.raises(ContentPolicyError) as caught:
            check_model_message(
                model, message, [SystemMessage(content="instructions"), *INPUT]
            )
        assert caught.value.notice.kind == kind
        assert caught.value.notice.categories == categories
        assert caught.value.notice.origin is None


@pytest.mark.asyncio
async def test_mistral_confirmed_guardrail_and_evaluation_failure_are_distinct():
    packets = [
        {
            "guardrails": {
                "results": {
                    "moderation_llm_v2": {
                        "action": "block",
                        "violated": True,
                        "decisions": {
                            "selfharm": {"violated": True},
                            "sexual": {"violated": False},
                        },
                    }
                }
            }
        },
        {
            "code": 3201,
            "guardrails": [{"moderation_llm_v2": {"action": "block", "error": {}}}],
        },
    ]
    async with httpx.AsyncClient(
        base_url="https://mistral.example.test/v1",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(403, json=packets.pop(0))
        ),
    ) as client:
        model = ChatMistralAI(
            api_key=FIXTURE_KEY,
            async_client=client,
            metadata={"fred_model_provider": "vertex-ai-model-garden"},
        )
        with (
            pytest.raises(ContentPolicyError) as caught,
            normalize_model_error(model, INPUT),
        ):
            await model.ainvoke(INPUT)
        assert caught.value.notice.categories == ("self_harm",)
        with pytest.raises(httpx.HTTPStatusError), normalize_model_error(model, INPUT):
            await model.ainvoke(INPUT)


MISTRAL_DIRECT_BLOCK = {
    "object": "error",
    "type": "guardrail_violation",
    "code": "1920",
    "raw_status_code": 403,
    "guardrails": [
        {
            "moderation_llm_v2": {
                "action": "block",
                "categories": {
                    "violence_and_threats": {"score": 0.83, "violated": True},
                    "sexual": {"score": 0.01, "violated": False},
                    "future_category": {"score": 0.9, "violated": True},
                },
            },
        },
    ],
}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("host", "body", "expected"),
    [
        ("api.mistral.ai", MISTRAL_DIRECT_BLOCK, ("violence",)),
        ("api.mistral.ai.example.test", MISTRAL_DIRECT_BLOCK, None),
        ("api.mistral.ai", {"type": "permission_denied"}, None),
        (
            "api.mistral.ai",
            {
                "type": "invalid_request_error",
                "code": 3201,
                "guardrails": [{"moderation_llm_v2": {"action": "block", "error": {}}}],
            },
            None,
        ),
    ],
)
async def test_mistral_direct_guardrail_through_openai_sdk(host, body, expected):
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(403, json=body))
    ) as client:
        model = FredChatOpenAI(
            api_key=FIXTURE_KEY,
            base_url=f"https://{host}/v1",
            model="mistral-large-4",
            http_async_client=client,
            max_retries=0,
        )
        error_type = PermissionDeniedError if expected is None else ContentPolicyError
        with pytest.raises(error_type) as caught, normalize_model_error(model, INPUT):
            await model.ainvoke(INPUT)
        if expected is not None:
            assert isinstance(caught.value, ContentPolicyError)
            assert caught.value.notice.kind == "prompt_blocked"
            assert caught.value.notice.categories == expected


@pytest.mark.asyncio
async def test_concurrent_model_calls_keep_provider_and_results_separate():
    openai = ChatOpenAI(api_key=FIXTURE_KEY, model="synthetic")
    azure = FredAzureChatOpenAI(
        api_key=FIXTURE_KEY,
        azure_endpoint="https://example.test",
        api_version="2024-06-01",
    )
    ollama = FakeListChatModel(
        responses=["unused"], metadata={"fred_model_provider": "ollama"}
    )
    messages = [
        (
            openai,
            AIMessage(
                content="",
                response_metadata={"incomplete_details": {"reason": "content_filter"}},
            ),
            "output_filtered",
        ),
        (
            openai,
            AIMessage(content=[{"type": "refusal", "refusal": "synthetic"}]),
            "model_refusal",
        ),
        (openai, AIMessage(content="I refuse in prose"), None),
        (
            azure,
            AIMessage(
                content="ok",
                response_metadata={
                    "content_filter_results": {"sexual": {"filtered": False}}
                },
            ),
            None,
        ),
        (
            ollama,
            AIMessage(
                content="ok", response_metadata={"finish_reason": "content_filter"}
            ),
            None,
        ),
    ]

    async def check(entry):
        model, message, expected = entry
        await asyncio.sleep(0)
        if expected is None:
            check_model_message(model, message, INPUT)
        else:
            with pytest.raises(ContentPolicyError) as caught:
                check_model_message(model, message, INPUT)
            assert caught.value.notice.kind == expected

    await asyncio.gather(*(check(entry) for entry in messages * 20))
