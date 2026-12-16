# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Content-free decisions shared by text completion and preparation services."""

from uuid import UUID

from fred_core.history.history_schema import ContentNotice, ContentPolicyReason
from pydantic import BaseModel, ConfigDict


class ModelPolicyDecision(BaseModel):
    """Only normalized, content-free fields may cross the model service boundary."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    notice: ContentNotice
    reason: ContentPolicyReason | None = None


class BlockedAsset(ModelPolicyDecision):
    """The input being analyzed when a model declined the request."""

    asset_id: UUID
