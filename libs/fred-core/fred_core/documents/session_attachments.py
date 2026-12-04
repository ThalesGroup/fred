# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from collections.abc import Iterable

from sqlalchemy import BigInteger, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from fred_core.sql import advisory_lock_key


async def lock_attachment_documents(
    session: AsyncSession, document_uids: Iterable[str]
) -> None:
    keys = sorted(
        {advisory_lock_key(f"session_attachment:{uid}") for uid in document_uids}
    )
    if not keys or session.get_bind().dialect.name != "postgresql":
        return
    await session.execute(
        text(
            "SELECT pg_advisory_xact_lock(key) FROM unnest(:keys) AS locks(key) ORDER BY key"
        ).bindparams(bindparam("keys", type_=ARRAY(BigInteger))),
        {"keys": keys},
    )
