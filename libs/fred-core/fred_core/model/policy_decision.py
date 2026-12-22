# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Content-free decisions shared by text completion and preparation services."""

from typing import Annotated
from uuid import UUID

from fred_core.history.history_schema import ContentNotice, ContentPolicyReason
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter


class ModelPolicyDecision(BaseModel):
    """Only normalized, content-free fields may cross the model service boundary."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    notice: ContentNotice
    reason: ContentPolicyReason | None = None


class BlockedAsset(ModelPolicyDecision):
    """The input being analyzed when a model declined the request."""

    asset_id: UUID


_decisions = TypeAdapter(
    Annotated[list[BlockedAsset], Field(min_length=1, max_length=32)]
)


def parse_blocked_assets(detail: str) -> list[BlockedAsset]:
    """Accept the original single-file worker and persisted status format too."""
    if detail.lstrip().startswith("{"):
        return [BlockedAsset.model_validate_json(detail)]
    return _decisions.validate_json(detail)


def blocked_asset_detail(blocked: list[BlockedAsset]) -> str:
    """Keep every Word template ID, kind and reason within the 2,000 character limit."""
    if len(blocked) == 1:
        return blocked[0].model_dump_json()
    detail = _decisions.dump_json(blocked, exclude_defaults=True)
    if len(detail) > 2000:
        # Up to eight Word templates can each carry eleven optional categories.
        detail = _decisions.dump_json(
            blocked,
            exclude_defaults=True,
            exclude={"__all__": {"notice": {"categories"}}},
        )
    return detail.decode()
