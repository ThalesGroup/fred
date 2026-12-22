# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Capability-facing client for Knowledge Flow's configured text model."""

from __future__ import annotations

import asyncio
import secrets

import httpx
from fred_core.model.policy_decision import ModelPolicyDecision


class TextPolicyBlocked(Exception):
    """Only a typed Knowledge Flow decision can stop preparation retries."""

    def __init__(self, decision: ModelPolicyDecision) -> None:
        super().__init__(decision.notice.code)
        self.decision = decision


class TextServiceUnavailable(Exception):
    """A bounded text call could not return a usable answer."""


class KnowledgeFlowTextClient:
    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client = client

    async def complete(self, system: str, user: str) -> str:
        if not system or len(system) > 16_000 or not user or len(user) > 64_000:
            raise ValueError("Text input exceeds the service limit")
        try:
            response = await self._client.post(
                "/internal/text/complete", json={"system": system, "user": user}
            )
            for attempt in range(3):
                if response.status_code != 429:
                    break
                await asyncio.sleep(0.25 * (2**attempt) + secrets.randbelow(200) / 1000)
                response = await self._client.post(
                    "/internal/text/complete", json={"system": system, "user": user}
                )
            if response.status_code == 422:
                body = response.json()
                if isinstance(body, dict):
                    raise TextPolicyBlocked(
                        ModelPolicyDecision.model_validate(body.get("detail"))
                    )
            response.raise_for_status()
            answer = response.json().get("text")
            if not isinstance(answer, str) or not answer or len(answer) > 32_000:
                raise ValueError("Invalid text answer")
            return answer
        except (httpx.HTTPError, ValueError, TypeError) as exc:
            raise TextServiceUnavailable("Text service unavailable") from exc
