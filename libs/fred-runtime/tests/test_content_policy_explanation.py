# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.

import asyncio
import json
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fred_runtime.app import content_policy_explanation as analysis
from fred_runtime.model_routing import RoutedChatModelFactory
from langchain_core.messages import AIMessage


@pytest.fixture
def factory(monkeypatch):
    factory = Mock(spec=RoutedChatModelFactory)
    monkeypatch.setattr(
        analysis,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(chat_model_factory=factory)),
    )
    return factory


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("response", "expected"),
    [
        ('{"reason":"data_protection","guidance":"review_sharing"}', "review_sharing"),
        ('{"reason":"indeterminate"}', None),
        ('{"reason":"data_protection","guidance":"change_the_blocked_text"}', None),
        (
            '{"reason":"data_protection","guidance":"contact_support","source":"document"}',
            None,
        ),
    ],
)
async def test_platform_model_reads_only_the_confirmed_verdict(
    factory, response, expected
):
    binding = Mock(name="binding")
    binding.name = "platform-default"
    model = factory.build_chat_for_binding.return_value
    model.invoke = Mock(return_value=AIMessage(content=response))

    assert (
        await analysis.explain_thales_data_protection(
            binding=binding, default_profile_id="pod-default", kpi=None
        )
        == expected
    )
    factory.build_chat_for_binding.assert_called_once_with(binding)
    factory.build_chat_for_profile.assert_not_called()
    sent = model.invoke.call_args.args[0]
    assert json.loads(sent[1].text) == {
        "source": "thales_guardrail",
        "http_status": 422,
        "type": "Dataprotection",
        "code": "Stopped",
        "param": "scanDetected",
    }


@pytest.mark.asyncio
async def test_explanation_skips_overload_and_releases_capacity_after_timeout(
    monkeypatch, factory
):
    monkeypatch.setattr(analysis, "_CAPACITY", asyncio.Semaphore(1))
    monkeypatch.setattr(analysis, "_TIMEOUT_SECONDS", 0.1)
    started = threading.Event()
    release = threading.Event()

    def stalled_model(_messages):
        started.set()
        assert release.wait(timeout=2)
        return AIMessage(
            content='{"reason":"data_protection","guidance":"contact_support"}'
        )

    model = Mock(invoke=Mock(side_effect=stalled_model))
    factory.build_chat_for_profile.return_value = (model, "pod-default", None)
    try:
        async with asyncio.TaskGroup() as tasks:
            pending = tasks.create_task(
                analysis.explain_thales_data_protection(
                    binding=None, default_profile_id="pod-default", kpi=None
                )
            )
            assert await asyncio.to_thread(started.wait, 1)
        assert pending.result() is None
        assert analysis._CAPACITY.locked()
        assert (
            await analysis.explain_thales_data_protection(
                binding=None, default_profile_id="pod-default", kpi=None
            )
            is None
        )
        factory.build_chat_for_profile.assert_called_once_with("pod-default")
    finally:
        release.set()
    async with asyncio.timeout(1):
        while analysis._CAPACITY.locked():
            await asyncio.sleep(0.01)
    assert not analysis._CAPACITY.locked()
