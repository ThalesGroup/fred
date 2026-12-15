# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
from pathlib import Path

import pytest
from fastapi import Request

from fred_core.security.fork_workload import ForkWorkload, uses_loopback_credential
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
    assert not uses_loopback_credential(security, "dev.db")
    security.conversation_fork_client_id = "local-dev"
    assert not uses_loopback_credential(security, None)
    assert uses_loopback_credential(security, "dev.db")
    security.user.enabled = True
    assert not uses_loopback_credential(security, "dev.db")
    security.user.enabled = False
    security.m2m.enabled = True
    assert not uses_loopback_credential(security, "dev.db")


@pytest.mark.asyncio
async def test_private_credential_stays_on_loopback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("HOME", str(tmp_path))

    workload = ForkWorkload(loopback_only=True)

    async def accepted(req: Request) -> bool:
        return await workload.accepts(req, None)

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

    assert not await accepted(request("Bearer browser"))
    for url in (
        "https://remote.test",
        "http://localhost@remote.test",
        "http://remote.test@localhost",
    ):
        with pytest.raises(RuntimeError):
            await workload.bearer(url, None)
    credentials = await asyncio.gather(
        *(workload.bearer("http://localhost", None) for _ in range(8))
    )
    assert len(set(credentials)) == 1
    token = credentials[0]
    assert await accepted(request(token))
    assert not await accepted(request("Bearer browser"))
    assert not await accepted(request(token, peer="192.0.2.1"))
    assert not await accepted(request(token, host="remote.test"))
    (tmp_path / ".fred/local-fork.key").chmod(0o644)
    assert not await accepted(request(token))
