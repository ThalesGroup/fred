# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
from pathlib import Path

import pytest
from fastapi import Request

from fred_core.security.local_forks import (
    local_fork_bearer,
    local_fork_request,
    local_forks_enabled,
)
from fred_core.security.structure import SecurityConfiguration


def test_local_forks_require_explicit_unsecured_sqlite_stack():
    security = SecurityConfiguration.model_validate(
        {
            "m2m": {
                "enabled": False,
                "client_id": "cp",
                "realm_url": "http://localhost/realm",
            },
            "user": {
                "enabled": False,
                "client_id": "app",
                "realm_url": "http://localhost/realm",
            },
        }
    )
    assert not local_forks_enabled(security, "dev.db")
    security.conversation_fork_client_id = "local-dev"
    assert not local_forks_enabled(security, None)
    assert local_forks_enabled(security, "dev.db")
    security.user.enabled = True
    assert not local_forks_enabled(security, "dev.db")
    security.user.enabled = False
    security.m2m.enabled = True
    assert not local_forks_enabled(security, "dev.db")


@pytest.mark.asyncio
async def test_private_credential_stays_on_loopback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("HOME", str(tmp_path))

    def request(auth: str, host: str = "localhost", peer: str = "127.0.0.1") -> Request:
        return Request(
            {
                "type": "http",
                "path": "/",
                "client": (peer, 1234),
                "headers": [
                    (b"host", host.encode()),
                    (b"authorization", auth.encode()),
                ],
            }
        )

    assert not await local_fork_request(request("Bearer browser"))
    for url in (
        "https://remote.test",
        "http://localhost@remote.test",
        "http://remote.test@localhost",
    ):
        with pytest.raises(RuntimeError):
            await local_fork_bearer(url)
    credentials = await asyncio.gather(
        *(local_fork_bearer("http://localhost") for _ in range(8))
    )
    assert len(set(credentials)) == 1
    token = credentials[0]
    assert await local_fork_request(request(token))
    assert not await local_fork_request(request("Bearer browser"))
    assert not await local_fork_request(request(token, peer="192.0.2.1"))
    assert not await local_fork_request(request(token, host="remote.test"))
    (tmp_path / ".fred/local-fork.key").chmod(0o644)
    assert not await local_fork_request(request(token))
