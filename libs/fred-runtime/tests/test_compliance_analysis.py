# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException
from fred_sdk.contracts.compliance_analysis import (
    ComplianceAnalysisKind,
    ComplianceBatchRequest,
    ComplianceEntry,
)

from fred_runtime.app import compliance_analysis


@pytest.mark.asyncio
async def test_compliance_requires_one_decision_for_every_description(monkeypatch):
    response = AsyncMock(return_value={"parsed": {"decisions": []}})
    model = Mock(
        with_structured_output=Mock(return_value=SimpleNamespace(ainvoke=response))
    )
    monkeypatch.setattr(
        compliance_analysis,
        "creation_assistant_model",
        lambda: (model, "test-model", None),
    )
    monkeypatch.setattr(compliance_analysis, "_without_streaming", lambda value: value)
    entry = ComplianceEntry(
        index=0, team_description="Recruitment", agent_description="Rank CVs"
    )
    body = ComplianceBatchRequest(
        kind=ComplianceAnalysisKind.AI_ACT, language="fr", prompt="Review declared use.", entries=[entry]
    )
    with pytest.raises(HTTPException, match="compliance_model_unavailable"):
        await compliance_analysis.review_batch(body)

    response.return_value = {
        "parsed": {
            "decisions": [
                {
                    "index": 0,
                    "status": "flagged",
                    "reason": "Classe les CV.",
                    "legal_basis": "Annex III.4(a)",
                }
            ]
        }
    }
    result = await compliance_analysis.review_batch(body)
    assert result.model == "test-model"
    assert result.decisions[0].legal_basis == "Annex III.4(a)"
