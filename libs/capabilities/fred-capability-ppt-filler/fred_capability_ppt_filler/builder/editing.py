# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Exact editing inputs, retained in the conversation independently of preparation."""

from __future__ import annotations

from typing import TYPE_CHECKING, Mapping

from fred_sdk.contracts.capability.fork import (
    CapabilityForkState,
    read_fork_object,
    write_fork_object,
)
from pydantic import BaseModel, ConfigDict, Field

from .analysis_job import _object_store
from .assign import VarietyCheck
from .models import TemplateInventory
from .plan import DeckPlan

if TYPE_CHECKING:
    from .capability import PptBuilderConfig


class EditingState(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    plan: DeckPlan
    inventory: TemplateInventory
    template: str
    images: dict[str, str]
    # Rendering choices only: admission, model access and document scope remain current.
    variety_check: VarietyCheck
    variety_max_uses: int = Field(ge=1, le=5)
    validate_plan: bool
    builtin: bool
    restored: bool = False

    @classmethod
    def read(cls, snapshot: CapabilityForkState) -> EditingState:
        state = cls.model_validate(snapshot.state)
        if set(snapshot.objects) != {state.template, *state.images.values()}:
            raise ValueError("ppt_builder_editing_objects_mismatch")
        return state


async def retain(
    session_id: str,
    plan: DeckPlan,
    config: PptBuilderConfig,
    inventory: TemplateInventory,
    template: bytes,
    images: Mapping[str, object],
    previous: CapabilityForkState | None,
) -> CapabilityForkState:
    objects = _object_store()
    template_digest = await write_fork_object(objects, session_id, template)
    sizes = {template_digest: len(template)}
    retained_images = {}
    for uid, value in images.items():
        if isinstance(value, bytes):
            digest = await write_fork_object(objects, session_id, value)
            retained_images[uid] = digest
            sizes[digest] = len(value)
    old = EditingState.read(previous) if previous is not None else None
    state = EditingState(
        plan=plan,
        inventory=inventory,
        template=template_digest,
        images=retained_images,
        variety_check=config.variety_check,
        variety_max_uses=config.variety_max_uses,
        validate_plan=config.validate_plan,
        builtin=old.builtin if old else config.template_sha256 is None,
        restored=old.restored if old else False,
    )
    return CapabilityForkState(state=state.model_dump(mode="json"), objects=sizes)


async def retained_images(
    snapshot: CapabilityForkState, session_id: str, identifiers: set[str]
) -> dict[str, object]:
    state = EditingState.read(snapshot)
    return {
        uid: await read_fork_object(
            _object_store(), session_id, digest, snapshot.objects[digest]
        )
        for uid, digest in state.images.items()
        if uid in identifiers
    }
