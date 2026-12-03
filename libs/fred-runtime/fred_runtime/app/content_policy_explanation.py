# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0.

"""Bounded explanations of confirmed upstream content decisions."""

import asyncio
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from typing import Literal

from fred_core.history.history_schema import ContentPolicyExplanation
from fred_core.kpi import BaseKPIWriter
from fred_core.kpi.kpi_runtime_stage_metric import runtime_stage_timer
from fred_core.kpi.kpi_writer_structures import KPIActor, MetricNames
from fred_sdk.contracts.context import ModelBinding
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, ConfigDict

from ..model_routing import RoutedChatModelFactory
from ..runtime_context import get_runtime_context
from ..runtime_support.llm_diagnostics import (
    bounded_http_status,
    classify_error,
    invocation_failure_reason,
)

logger = logging.getLogger(__name__)

_TIMEOUT_SECONDS = 3.0
_MAX_WORKERS = 4
_CAPACITY = asyncio.Semaphore(_MAX_WORKERS)
_EXECUTOR = ThreadPoolExecutor(
    max_workers=_MAX_WORKERS, thread_name_prefix="fred-policy-explanation"
)
_ACTOR = KPIActor(type="system")
_INSTRUCTIONS = (
    "Explain the structured provider verdict using only its fields. "
    "DataProtection confirms a data protection block. The specific data and "
    "the exact rule are unknown. Reply with a JSON object with reason "
    "data_protection and guidance review_sharing (check what can be shared "
    "with the model) or contact_support (ask support about the block). "
    "Use reason indeterminate if the evidence is insufficient."
)
_VERDICT = (
    '{"source":"thales_guardrail","http_status":422,"type":"Dataprotection",'
    '"code":"Stopped","param":"scanDetected"}'
)


class _Analysis(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Literal["data_protection"]
    guidance: ContentPolicyExplanation


def _analyze(
    factory: RoutedChatModelFactory,
    binding: ModelBinding | None,
    default_profile_id: str | None,
    kpi: BaseKPIWriter | None,
) -> ContentPolicyExplanation | None:
    try:
        if binding is not None:
            model = factory.build_chat_for_binding(binding)
            model_name = binding.name
        else:
            model, model_name, _ = factory.build_chat_for_profile(default_profile_id)
        started = time.monotonic()
        error = None
        try:
            response = model.invoke(
                [SystemMessage(content=_INSTRUCTIONS), HumanMessage(content=_VERDICT)]
            )
        except Exception as exc:
            error = exc
            raise
        finally:
            if kpi is not None:
                with suppress(Exception):
                    _record_model_call(kpi, model_name or "unknown", started, error)
        text = response.text
        if len(text) > 512:
            return None
        return _Analysis.model_validate_json(text).guidance
    except Exception as exc:
        logger.warning(
            "event=content_policy_explanation_failed error=%s", type(exc).__name__
        )
        return None


def _record_model_call(
    kpi: BaseKPIWriter, model_name: str, started: float, error: Exception | None
) -> None:
    outcome = "error" if error is not None else "ok"
    fields = classify_error(error) if error is not None else {}
    reason = invocation_failure_reason(fields) if error is not None else None
    status = bounded_http_status(fields.get("http_status"))
    kpi.count(
        MetricNames.LLM_CALLS,
        1,
        dims={
            "model_name": model_name,
            "llm_role": "content_policy_explanation",
            "status": outcome,
            "error_code": str(fields.get("error_code", "none")),
            "failure_reason": reason.value if reason is not None else "",
            "http_status": str(status) if status is not None else "",
        },
        actor=_ACTOR,
    )
    kpi.emit(
        name="llm.call_latency_ms",
        type="timer",
        value=(time.monotonic() - started) * 1000,
        unit="ms",
        dims={
            "model_name": model_name,
            "status": outcome,
            "agent_id": "content_policy_explanation",
        },
        actor=_ACTOR,
    )


async def explain_thales_data_protection(
    *,
    binding: ModelBinding | None,
    default_profile_id: str | None,
    kpi: BaseKPIWriter | None,
) -> ContentPolicyExplanation | None:
    """Ask the platform chat model for guidance using only the scanner verdict."""
    factory = get_runtime_context().config.chat_model_factory
    capacity = _CAPACITY
    if not isinstance(factory, RoutedChatModelFactory):
        return None
    if capacity.locked():
        logger.info("event=content_policy_explanation_skipped reason=capacity")
        return None
    await capacity.acquire()
    try:
        # Some model constructors and token providers perform synchronous I/O.
        worker = asyncio.get_running_loop().run_in_executor(
            _EXECUTOR, _analyze, factory, binding, default_profile_id, kpi
        )
    except RuntimeError:
        capacity.release()
        return None
    # A UI timeout must not free a slot while the provider still owns it.
    worker.add_done_callback(lambda _: capacity.release())
    try:
        async with runtime_stage_timer(kpi, "content_policy_explanation"):
            return await asyncio.wait_for(asyncio.shield(worker), _TIMEOUT_SECONDS)
    except Exception as exc:
        logger.warning(
            "event=content_policy_explanation_failed error=%s", type(exc).__name__
        )
        return None
