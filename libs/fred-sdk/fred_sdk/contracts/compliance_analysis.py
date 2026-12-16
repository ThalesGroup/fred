# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_COMPLIANCE_BATCH = 12
MAX_COMPLIANCE_PROMPT = 12_000
MAX_COMPLIANCE_DESCRIPTION = 4_000


class ComplianceAnalysisKind(StrEnum):
    ALIGNMENT = "alignment"
    AI_ACT = "ai_act"


class ComplianceFindingStatus(StrEnum):
    CLEAR = "clear"
    FLAGGED = "flagged"
    NEEDS_REVIEW = "needs_review"


class ComplianceEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int = Field(ge=0, lt=MAX_COMPLIANCE_BATCH)
    team_description: str = Field(max_length=MAX_COMPLIANCE_DESCRIPTION)
    agent_description: str = Field(max_length=MAX_COMPLIANCE_DESCRIPTION)


class ComplianceBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: ComplianceAnalysisKind
    language: Literal["en", "fr"]
    prompt: str = Field(min_length=1, max_length=MAX_COMPLIANCE_PROMPT)
    entries: list[ComplianceEntry] = Field(
        min_length=1, max_length=MAX_COMPLIANCE_BATCH
    )


class ComplianceDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int = Field(ge=0, lt=MAX_COMPLIANCE_BATCH)
    status: ComplianceFindingStatus
    reason: str = Field(min_length=1, max_length=500)
    legal_basis: (
        Literal[
            "Article 6(1)",
            "Annex III.1",
            "Annex III.2",
            "Annex III.3",
            "Annex III.4(a)",
            "Annex III.4(b)",
            "Annex III.5",
            "Annex III.6",
            "Annex III.7",
            "Annex III.8",
        ]
        | None
    )


class ComplianceDecisions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decisions: list[ComplianceDecision] = Field(max_length=MAX_COMPLIANCE_BATCH)


class ComplianceBatchResult(ComplianceDecisions):
    model: str
