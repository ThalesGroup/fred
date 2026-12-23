# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import json

import pytest
from fred_runtime.react.middleware.tool_progress import _stale_read_rounds
from fred_sdk.contracts.context import (
    ToolFailure,
    ToolFailureCode,
    ToolInvocationResult,
)
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage


def _round(index, contents, *, name="search_documents", failed=False):
    return [
        AIMessage(
            content="",
            tool_calls=[
                {"id": f"{index}-{i}", "name": name, "args": {}}
                for i in range(len(contents))
            ],
        ),
        *[
            ToolMessage(
                name=name,
                tool_call_id=f"{index}-{i}",
                content=json.dumps(content),
                artifact=ToolInvocationResult(
                    tool_ref=name,
                    failure=ToolFailure(code=ToolFailureCode.invalid_arguments),
                )
                if failed
                else None,
            )
            for i, content in enumerate(contents)
        ],
    ]


def test_parallel_results_count_as_one_round_and_new_passage_resets_streak():
    old = {"hits": [{"uid": "doc", "content": "old", "score": 1}]}
    history = [HumanMessage("question"), *_round(0, [old])]
    for i in range(1, 4):
        history += _round(
            i,
            [
                old,
                {
                    "query": str(i),
                    "hits": [{"uid": "doc", "content": "old", "score": i / 10}],
                },
            ],
        )
    assert _stale_read_rounds(history) == 3
    history += _round(4, [{"hits": [{"uid": "doc", "content": "new passage"}]}])
    assert _stale_read_rounds(history) == 0


@pytest.mark.parametrize("serialized", [False, True])
def test_failures_with_changing_error_text_and_empty_searches_are_not_progress(
    serialized,
):
    history: list[BaseMessage] = [HumanMessage("question")]
    for i in range(3):
        history += _round(
            i, [f"invalid alias {i}"], name="query_tabular_documents", failed=True
        )
        if serialized:
            message = history[-1]
            assert isinstance(message, ToolMessage)
            assert isinstance(message.artifact, ToolInvocationResult)
            message.artifact = message.artifact.model_dump(mode="json")
    history += _round(
        3,
        [{"keyword": "another spelling", "matches": []}],
        name="search_tabular_values",
    )
    assert _stale_read_rounds(history) == 4
    history += [HumanMessage("A new question")]
    assert _stale_read_rounds(history) == 0


def test_non_retrieval_tools_reset_progress_tracking():
    result = {"hits": [{"uid": "doc", "content": "same"}]}
    history = [HumanMessage("question"), *_round(0, [result]), *_round(1, [result])]
    assert _stale_read_rounds(history) == 1
    history += _round(2, ["updated"], name="write_document")
    history += _round(3, [result])
    assert _stale_read_rounds(history) == 0
