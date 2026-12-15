# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Workload identity for private conversation copy and erasure calls."""

import asyncio
import os
import secrets
import stat
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

from fastapi import Request

from fred_core.conversation_trace import is_local_trace_request
from fred_core.security.oidc import is_conversation_fork_workload
from fred_core.security.structure import (
    LOCAL_DEV_CLIENT_ID,
    KeycloakUser,
    SecurityConfiguration,
)


def uses_loopback_credential(
    security: SecurityConfiguration, sqlite_path: str | None
) -> bool:
    return bool(
        sqlite_path
        and security.conversation_fork_client_id == LOCAL_DEV_CLIENT_ID
        and not security.profile
        and not security.user.enabled
        and not security.m2m.enabled
        and not (security.rebac and security.rebac.enabled)
    )


def loopback_service(url: str) -> bool:
    parsed = urlsplit(url)
    return (
        parsed.scheme in {"http", "https"}
        and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
        and parsed.username is None
        and "\\" not in url
    )


def _credential(*, create: bool) -> str:
    # Vite proxies browser calls from loopback too. Never grant a workload
    # role to a local user or accept the browser's development token.
    path = Path.home() / ".fred" / "local-fork.key"
    if create and not path.exists():
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=path.parent) as tmp:
            tmp.write(secrets.token_hex(32).encode("ascii"))
            tmp.flush()
            try:
                os.link(tmp.name, path)
            except FileExistsError:
                pass  # Another Control Plane process published its key first.
    with os.fdopen(
        os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"
    ) as f:
        info = os.fstat(f.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.getuid()
            or info.st_mode & 0o077
        ):
            raise PermissionError("Unsafe local fork key permissions")
        key = f.read(65)
    if len(key) != 64:
        raise ValueError("Invalid local fork key")
    return "Bearer " + key.decode("ascii")


async def _loopback_bearer(url: str) -> str:
    if not loopback_service(url):
        raise RuntimeError("Local fork credentials require a loopback service")
    try:
        return await asyncio.to_thread(_credential, create=True)
    except (OSError, ValueError) as exc:
        raise RuntimeError("Local fork credential unavailable") from exc


async def _loopback_request(request: Request) -> bool:
    if not request.client or not is_local_trace_request(
        request.client.host, request.url.hostname
    ):
        return False
    try:
        expected = await asyncio.to_thread(_credential, create=False)
        return secrets.compare_digest(
            request.headers.get("authorization", "").encode(), expected.encode()
        )
    except (OSError, ValueError):
        return False


@dataclass(frozen=True)
class ForkWorkload:
    """Authenticate private calls independently of how the task is dispatched."""

    client_id: str | None = None
    loopback_only: bool = False

    @classmethod
    def from_config(
        cls, security: SecurityConfiguration, sqlite_path: str | None
    ) -> "ForkWorkload":
        return cls(
            security.conversation_fork_client_id,
            uses_loopback_credential(security, sqlite_path),
        )

    async def accepts(self, request: Request, caller: KeycloakUser | None) -> bool:
        if self.loopback_only:
            return await _loopback_request(request)
        return caller is not None and is_conversation_fork_workload(
            caller, self.client_id
        )

    def supports_runtime(self, client_id: str | None, url: str) -> bool:
        return not self.loopback_only or (
            client_id == LOCAL_DEV_CLIENT_ID and loopback_service(url)
        )

    async def bearer(
        self, url: str, provider: Callable[[], Awaitable[str]] | None
    ) -> str:
        if self.loopback_only:
            return await _loopback_bearer(url)
        if provider is None:
            raise RuntimeError("Missing workload credential")
        return await provider()
