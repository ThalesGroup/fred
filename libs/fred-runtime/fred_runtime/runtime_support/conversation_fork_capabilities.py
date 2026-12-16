# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Prepare private capability objects before the atomic SQL fork copy."""

import json
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from fred_core.filesystem.structures import BaseFilesystem
from fred_sdk.contracts.capability import CapabilityIdentity
from fred_sdk.contracts.capability.fork import (
    FORK_MAX_BYTES,
    FORK_MAX_OBJECTS,
    FORK_MAX_STATE_BYTES,
    CapabilityForkState,
    read_fork_object,
    write_fork_object,
)
from pydantic import JsonValue
from sqlalchemy.ext.asyncio import AsyncSession

from fred_runtime.capabilities.objects import ScopedCapabilityObjects
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.execution_errors import UserFacingExecutionError
from fred_runtime.runtime_support.conversation_fork_resources import ForkResourcePlan
from fred_runtime.runtime_support.session_fence import SessionFence


async def capture_capability_fork(
    registry: CapabilityRegistry,
    session_id: str,
    user_id: str,
    agent_instance_id: str,
    prepared: dict[str, CapabilityForkState] | None = None,
) -> dict[str, JsonValue]:
    result: dict[str, JsonValue] = {}
    for capability_id in registry.ids():
        snapshot = (prepared or {}).get(capability_id)
        if snapshot is None:
            snapshot = await registry.capability(capability_id).capture_fork_state(
                session_id, user_id, agent_instance_id
            )
        if snapshot is not None:
            result[capability_id] = snapshot.model_dump(mode="json")
    if len(json.dumps(result).encode()) > FORK_MAX_STATE_BYTES:
        raise ValueError("fork_capability_state_limit")
    return result


class TurnPublicationFailed(UserFacingExecutionError):
    def __init__(self) -> None:
        super().__init__(
            {
                "en": "The response could not be saved. Please try again.",
                "fr": "La réponse n'a pas pu être enregistrée. Veuillez réessayer.",
            }
        )


async def prepare_turn_publications(
    registry: CapabilityRegistry, identity: CapabilityIdentity, exchange_id: str
) -> dict[str, CapabilityForkState]:
    prepared: dict[str, CapabilityForkState] = {}
    try:
        for capability_id in registry.ids():
            snapshot = await registry.capability(
                capability_id
            ).prepare_turn_publication(identity, exchange_id)
            if snapshot is not None:
                prepared[capability_id] = snapshot
    except Exception as exc:
        raise TurnPublicationFailed() from exc
    return prepared


@dataclass(frozen=True)
class PreparedCapabilityFork:
    source: str
    target: str
    manifests: dict[str, dict[str, Any]]
    objects: dict[str, dict[str, bytes]]


async def prepare_capability_fork(
    registry: CapabilityRegistry,
    filesystem: BaseFilesystem,
    *,
    source: str,
    target: str,
    plan: ForkResourcePlan,
    fence: SessionFence | None = None,
) -> PreparedCapabilityFork:
    """Copy the retained prefix's immutable objects without any SQL transaction.

    Only trusted, authorized identities and a plan from ``plan_runtime_fork``
    belong here. The caller retains the target lease and supplies its runtime
    SessionFence (None only for standalone storage). Target admission stays disabled
    until its owner completes the fork. Failed attempts retain objects for its purge.
    """
    if source == target or any(str(UUID(value)) != value for value in (source, target)):
        raise ValueError("fork_invalid_sessions")
    requested: dict[tuple[str, str], int] = {}
    for manifests in plan.capabilities.values():
        for capability_id, value in manifests.items():
            if capability_id not in registry:
                raise ValueError("fork_capability_unavailable")
            snapshot = CapabilityForkState.model_validate(value)
            for digest, size in snapshot.objects.items():
                key = (capability_id, digest)
                if key in requested and requested[key] != size:
                    raise ValueError("fork_capability_object_mismatch")
                requested[key] = size
    if len(requested) > FORK_MAX_OBJECTS or sum(requested.values()) > FORK_MAX_BYTES:
        raise ValueError("fork_capability_copy_limit")
    copied: dict[str, dict[str, bytes]] = {}
    for (capability_id, digest), size in requested.items():
        objects = ScopedCapabilityObjects(filesystem, capability_id, fence)
        if await objects.conversation(target).exists(digest):
            content = await read_fork_object(objects, target, digest, size)
        else:
            content = await read_fork_object(objects, source, digest, size)
            await write_fork_object(objects, target, content)
        copied.setdefault(capability_id, {})[digest] = content
    # Validate/copy JSON so a caller cannot mutate its plan after preparation.
    manifests = {
        rank: {
            capability_id: CapabilityForkState.model_validate(value).model_dump(
                mode="json"
            )
            for capability_id, value in snapshots.items()
        }
        for rank, snapshots in plan.capabilities.items()
    }
    return PreparedCapabilityFork(source, target, manifests, copied)


async def restore_capability_fork(
    registry: CapabilityRegistry,
    prepared: PreparedCapabilityFork,
    session: AsyncSession,
    *,
    source: str,
    target: str,
    user_id: str,
    agent_instance_id: str,
    plan: ForkResourcePlan,
    snapshots: dict[str, Any],
) -> None:
    if (prepared.source, prepared.target, prepared.manifests) != (
        source,
        target,
        plan.capabilities,
    ):
        raise ValueError("fork_capability_plan_changed")
    for capability_id, value in snapshots.items():
        snapshot = CapabilityForkState.model_validate(value)
        objects = prepared.objects.get(capability_id, {})
        if any(digest not in objects for digest in snapshot.objects):
            raise ValueError("fork_capability_object_missing")
        await registry.capability(capability_id).restore_fork_state(
            session,
            target,
            user_id,
            agent_instance_id,
            snapshot,
            {digest: objects[digest] for digest in snapshot.objects},
        )
