# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Shared, encrypted state for browser callbacks and per-person MCP credentials."""

from __future__ import annotations

import asyncio
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from uuid import uuid4

import sqlalchemy as sa
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncEngine

REGISTRATION_LIFETIME = 24 * 60 * 60

records = sa.Table(
    "runtime_mcp_oauth",
    sa.MetaData(),
    sa.Column("key", sa.String(64), primary_key=True),
    sa.Column("revision", sa.String(32), nullable=False),
    sa.Column("payload", sa.LargeBinary),
    sa.Column("discard_at", sa.Float, index=True),
    sa.Column("lease", sa.String(32)),
    sa.Column("lease_until", sa.Float),
)


@dataclass(frozen=True)
class OAuthRecord:
    revision: str
    payload: bytes | None
    lease_until: float | None = None


class MCPOAuthStore:
    """Use database revisions to fence refreshes and callbacks across replicas."""

    def __init__(self, engine: AsyncEngine, cipher: Fernet) -> None:
        self._engine = engine
        self._cipher = cipher

    def _decrypt(self, payload: bytes | None) -> bytes | None:
        if not payload:
            return None
        try:
            return self._cipher.decrypt(payload)
        except InvalidToken:
            # A retired key means the grant or callback needs a new authorization.
            return None

    async def get(self, key: str) -> OAuthRecord | None:
        """Read the current binding, including its revision for a later update."""
        async with self._engine.connect() as conn:
            row = (
                await conn.execute(sa.select(records).where(records.c.key == key))
            ).one_or_none()
        if row is None:
            return None
        return OAuthRecord(
            row.revision,
            self._decrypt(row.payload),
            row.lease_until,
        )

    async def reserve(
        self, key: str, *, discard_at: float | None = None
    ) -> OAuthRecord:
        """Create an empty credential slot if no replica has created it yet."""
        revision = uuid4().hex
        insert = sqlite_insert if self._engine.dialect.name == "sqlite" else pg_insert
        async with self._engine.begin() as conn:
            current = (
                await conn.execute(sa.select(records).where(records.c.key == key))
            ).one_or_none()
            if (
                current
                and current.discard_at is not None
                and current.discard_at <= time.time()
            ):
                await conn.execute(
                    sa.delete(records).where(
                        records.c.key == key,
                        records.c.revision == current.revision,
                        records.c.discard_at == current.discard_at,
                    )
                )
                current = None
            if current is None:
                await conn.execute(
                    insert(records)
                    .values(key=key, revision=revision, discard_at=discard_at)
                    .on_conflict_do_nothing()
                )
                current = (
                    await conn.execute(sa.select(records).where(records.c.key == key))
                ).one()
        return OAuthRecord(
            current.revision,
            self._decrypt(current.payload),
            current.lease_until,
        )

    async def save_state(self, key: str, payload: bytes, expires_at: float) -> None:
        """Persist a one-time callback before returning the authorization URL."""
        async with self._engine.begin() as conn:
            expired = records.c.discard_at < time.time()
            old_states = sa.select(records.c.key).where(expired).limit(100)
            await conn.execute(
                sa.delete(records).where(records.c.key.in_(old_states), expired)
            )
            await conn.execute(
                sa.insert(records).values(
                    key=key,
                    revision=uuid4().hex,
                    payload=self._cipher.encrypt(payload),
                    discard_at=expires_at,
                )
            )

    async def registration(
        self, key: str, register: Callable[[], Awaitable[str]]
    ) -> str:
        """Share a public client across replicas without holding SQL open during DCR."""
        delay = 0.25
        while True:
            # Some issuers reject a revoked client in the browser, without a callback.
            deadline = time.time() + REGISTRATION_LIFETIME
            row = await self.reserve(key, discard_at=deadline)
            if row.payload:
                return row.payload.decode()
            # A replacement client needs its own lifetime, even in a reused slot.
            lease = await self.claim(key, row, 20, discard_at=deadline)
            if lease is None:
                await asyncio.sleep(delay + secrets.randbelow(100) / 1000)
                delay = min(delay * 2, 1.0)
                continue
            try:
                client_id = await register()
                if await self.replace(
                    key, row.revision, client_id.encode(), lease=lease
                ):
                    return client_id
            finally:
                await self.release(key, lease)

    async def forget_registration(self, key: str, client_id: str) -> None:
        """A late rejection must not remove a newer registration."""
        row = await self.get(key)
        if row and row.payload == client_id.encode():
            await self.replace(key, row.revision, None)

    async def consume_state(self, key: str) -> bytes | None:
        """Atomically consume the callback so a duplicate cannot exchange its code."""
        async with self._engine.begin() as conn:
            result = await conn.execute(
                sa.delete(records)
                .where(
                    records.c.key == key,
                    records.c.discard_at >= time.time(),
                )
                .returning(records.c.payload)
            )
            payload = result.scalar_one_or_none()
        return self._decrypt(payload)

    async def claim(
        self,
        key: str,
        record: OAuthRecord,
        lease_seconds: float,
        *,
        discard_at: float | None = None,
    ) -> str | None:
        """Claim a bounded refresh lease without holding a database connection during HTTP."""
        now = time.time()
        if record.lease_until is not None and record.lease_until > now:
            return None
        lease = uuid4().hex
        async with self._engine.begin() as conn:
            result = await conn.execute(
                sa.update(records)
                .where(
                    records.c.key == key,
                    records.c.revision == record.revision,
                    sa.or_(
                        records.c.lease_until.is_(None), records.c.lease_until <= now
                    ),
                )
                .values(
                    lease=lease, lease_until=now + lease_seconds, discard_at=discard_at
                )
                .returning(records.c.lease)
            )
            return result.scalar_one_or_none()

    async def replace(
        self,
        key: str,
        revision: str,
        payload: bytes | None,
        *,
        lease: str | None = None,
    ) -> bool:
        """Install a grant only while its connection and optional lease still exist."""
        update = sa.update(records).where(
            records.c.key == key, records.c.revision == revision
        )
        if lease is not None:
            update = update.where(records.c.lease == lease)
        async with self._engine.begin() as conn:
            result = await conn.execute(
                update.values(
                    revision=uuid4().hex,
                    payload=self._cipher.encrypt(payload) if payload else None,
                    lease=None,
                    lease_until=None,
                ).returning(records.c.key)
            )
            return result.scalar_one_or_none() is not None

    async def release(self, key: str, lease: str) -> None:
        """Allow another replica to recover from a failed refresh."""
        async with self._engine.begin() as conn:
            await conn.execute(
                sa.update(records)
                .where(records.c.key == key, records.c.lease == lease)
                .values(
                    lease=None,
                    lease_until=None,
                )
            )

    async def delete(self, key: str) -> None:
        """Disconnect and prevent any in-flight holder from restoring this grant."""
        async with self._engine.begin() as conn:
            await conn.execute(sa.delete(records).where(records.c.key == key))
