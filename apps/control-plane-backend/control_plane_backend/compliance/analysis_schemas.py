# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from datetime import datetime
from typing import Literal

from fred_sdk.contracts.compliance_analysis import (
    MAX_COMPLIANCE_PROMPT,
    ComplianceAnalysisKind,
    ComplianceFindingStatus,
)
from pydantic import BaseModel, Field, field_validator


class CompliancePrompt(BaseModel):
    text: str
    version: str
    updated_at: datetime | None = None


class UpdateCompliancePrompt(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_COMPLIANCE_PROMPT)
    version: str = Field(min_length=1, max_length=64)

    @field_validator("text")
    @classmethod
    def require_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("The review prompt is required.")
        return value


class ComplianceFinding(BaseModel):
    team_id: str
    team_name: str
    agent_name: str
    status: ComplianceFindingStatus
    reason: str
    legal_basis: str | None = None


class ComplianceReport(BaseModel):
    kind: ComplianceAnalysisKind
    generated_at: datetime
    prompt_version: str
    language: Literal["en", "fr"]
    total_agents: int
    models: list[str]
    findings: list[ComplianceFinding]


class ComplianceAdminContact(BaseModel):
    name: str | None
    email: str | None


class ComplianceAnalysisState(BaseModel):
    status: Literal["idle", "running", "failed", "unavailable"]
    report: ComplianceReport | None = None
    contacts: dict[str, list[ComplianceAdminContact]] = Field(default_factory=dict)
