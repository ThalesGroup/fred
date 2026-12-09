# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from collections.abc import Iterable
from hashlib import sha256

from sqlalchemy import BigInteger, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession


async def lock_attachment_documents(
    session: AsyncSession, document_uids: Iterable[str]
) -> None:
    keys = sorted(
        {
            int.from_bytes(
                sha256(f"session_attachment:{uid}".encode("utf-8")).digest()[:8],
                "big",
                signed=True,
            )
            for uid in document_uids
        }
    )
    if not keys or session.get_bind().dialect.name != "postgresql":
        return
    await session.execute(
        text(
            "SELECT pg_advisory_xact_lock(key) FROM unnest(:keys) AS locks(key) ORDER BY key"
        ).bindparams(bindparam("keys", type_=ARRAY(BigInteger))),
        {"keys": keys},
    )
