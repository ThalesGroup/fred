# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Confine the pod's object store to one capability's own namespace."""

from __future__ import annotations

import re
from pathlib import PurePosixPath

from fred_core.filesystem.structures import BaseFilesystem
from fred_sdk.contracts.capability.fork import FORK_MAX_BYTES, FORK_MAX_OBJECTS

from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.runtime_support.session_fence import SessionFence

_SEGMENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")


class ScopedCapabilityObjects:
    """Confine preparations and private conversation state to this capability.

    Conversation namespaces reuse their durable write fence and whole-session purge.
    No path grants access to the bucket or another capability's objects.
    """

    def __init__(
        self,
        filesystem: BaseFilesystem,
        capability_id: str,
        fence: SessionFence | None = None,
    ) -> None:
        self._filesystem = filesystem
        self._capability_id = capability_id
        self._fence = fence
        self._root = f"capabilities/{capability_id}"

    def _key(self, path: str) -> str:
        if not all(_SEGMENT.fullmatch(segment) for segment in path.split("/")):
            raise ValueError("Invalid capability object path")
        return f"{self._root}/{path}"

    async def check(self) -> None:
        await self._filesystem.exists(self._root)

    def conversation(self, session_id: str):
        return ConversationFilesystemService(
            self._filesystem, session_id, fence=self._fence
        ).namespace(
            f"capability-{self._capability_id}",
            max_bytes=FORK_MAX_BYTES,
            max_files=FORK_MAX_OBJECTS,
        )

    async def read(self, path: str) -> bytes:
        return await self._filesystem.read(self._key(path))

    async def write(self, path: str, data: bytes) -> None:
        key = self._key(path)
        await self._filesystem.mkdir(str(PurePosixPath(key).parent))
        await self._filesystem.write(key, data)

    async def delete(self, path: str) -> None:
        await self._filesystem.delete(self._key(path))


def bind_capability_objects(
    registry: CapabilityRegistry,
    filesystem: BaseFilesystem,
    fence: SessionFence | None = None,
) -> None:
    """Give every installed capability its namespace, once, at process startup."""
    for capability_id in registry.ids():
        registry.capability(capability_id).bind_objects(
            ScopedCapabilityObjects(filesystem, capability_id, fence)
        )
