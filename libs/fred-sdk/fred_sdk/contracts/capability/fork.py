# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Private capability state of one reply; bytes stay in conversation objects."""

import hashlib
import json
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from .preparation import CapabilityObjects

FORK_MAX_BYTES = 128 * 1024 * 1024
FORK_MAX_OBJECTS = 10_000
FORK_MAX_STATE_BYTES = 8 * 1024 * 1024
Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class CapabilityForkState(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    state: dict[str, JsonValue]
    objects: dict[Digest, Annotated[int, Field(ge=0, le=FORK_MAX_BYTES)]]

    @model_validator(mode="after")
    def bounded(self):
        if (
            len(self.objects) > FORK_MAX_OBJECTS
            or sum(self.objects.values()) > FORK_MAX_BYTES
            or len(json.dumps(self.state).encode()) > FORK_MAX_STATE_BYTES
        ):
            raise ValueError("fork_capability_state_limit")
        return self


async def read_fork_object(
    objects: CapabilityObjects, session_id: str, digest: str, size: int
) -> bytes:
    if not 0 <= size <= FORK_MAX_BYTES:
        raise ValueError("fork_capability_object_limit")
    content = await objects.conversation(session_id).read_bytes(digest)
    if len(content) != size or hashlib.sha256(content).hexdigest() != digest:
        raise ValueError("fork_capability_object_mismatch")
    return content


async def write_fork_object(
    objects: CapabilityObjects, session_id: str, content: bytes
) -> str:
    if len(content) > FORK_MAX_BYTES:
        raise ValueError("fork_capability_object_limit")
    digest = hashlib.sha256(content).hexdigest()
    namespace = objects.conversation(session_id)
    if await namespace.exists(digest):
        await read_fork_object(objects, session_id, digest, len(content))
    else:
        await namespace.write_bytes(digest, content)
    return digest
