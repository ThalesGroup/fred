# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import hashlib
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fred_core.sql.async_session import make_session_factory
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncEngine

from knowledge_flow_backend.features.scheduler.remote_protocol import LEASE_SECONDS, FailureCode, RemoteJob, now_utc
from knowledge_flow_backend.models.remote_extraction import RemoteExtractionRow

RESULT_RETENTION = timedelta(hours=24)
CLEANUP_RETRY = timedelta(minutes=5)


class AttemptRejected(RuntimeError):
    """The request has no active or matching extraction attempt."""

    def __init__(self, status: int, reason: str) -> None:
        super().__init__(reason)
        self.status = status


@dataclass(frozen=True)
class ResultReservation:
    deadline: datetime
    document_uid: str
    source_revision: str


def _credential_digest(credential: str) -> str:
    return hashlib.sha256(credential.encode()).hexdigest()


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


class RemoteAttempts:
    """Share attempt ownership and accepted results across base replicas."""

    def __init__(self, engine: AsyncEngine) -> None:
        self.sessions = make_session_factory(engine)

    async def begin(self, job: RemoteJob, credential: str) -> RemoteExtractionRow:
        """Create or supersede an attempt, keeping an already accepted result."""
        job_id = str(job.job_id)
        async with self.sessions.begin() as session:
            await session.execute(
                insert(RemoteExtractionRow)
                .values(
                    job_id=job_id,
                    document_uid=job.document_uid,
                    source_sha256=job.sha256,
                    attempt=job.attempt,
                    credential_sha256=_credential_digest(credential),
                    deadline=job.deadline,
                    lease_until=job.deadline,
                    cleanup_after=job.deadline + RESULT_RETENTION,
                )
                .on_conflict_do_nothing(index_elements=[RemoteExtractionRow.job_id])
            )
            row = (await session.scalars(select(RemoteExtractionRow).where(RemoteExtractionRow.job_id == job_id).with_for_update())).one()
            if row.document_uid != job.document_uid or row.source_sha256 != job.sha256:
                raise AttemptRejected(422, "Document content changed between extraction attempts")
            if row.result_sha256:
                # Publication can be retried after the worker's callback is durable.
                row.cleanup_after = max(_utc(row.cleanup_after), job.deadline + RESULT_RETENTION)
                return row
            if row.attempt > job.attempt or (row.attempt == job.attempt and row.credential_sha256 != _credential_digest(credential)):
                raise AttemptRejected(409, "Extraction attempt is already active or superseded")
            if row.attempt < job.attempt:
                row.attempt = job.attempt
                row.credential_sha256 = _credential_digest(credential)
                row.deadline = job.deadline
                row.lease_until = job.deadline
                row.cleanup_after = job.deadline + RESULT_RETENTION
                row.claim_id = row.upload_sha256 = row.failure = None
                row.cancelled = False
            return row

    async def read(self, job_id: str) -> RemoteExtractionRow | None:
        """Read shared state while the local Temporal activity waits for a callback."""
        async with self.sessions() as session:
            return await session.get(RemoteExtractionRow, job_id)

    @asynccontextmanager
    async def _callback(self, job_id: str, attempt: int, credential: str, claim: str, *, claiming: bool = False) -> AsyncIterator[RemoteExtractionRow]:
        """Lock only for a state transition, never during a network or storage call."""
        async with self.sessions.begin() as session:
            row = await session.scalar(select(RemoteExtractionRow).where(RemoteExtractionRow.job_id == job_id).with_for_update())
            now = now_utc()
            if row is None or row.attempt != attempt or row.cancelled or _utc(row.deadline) <= now:
                raise AttemptRejected(410, "Extraction attempt is no longer active")
            if not secrets.compare_digest(row.credential_sha256, _credential_digest(credential)):
                raise AttemptRejected(401, "Invalid extraction callback credential")
            if (row.claim_id is None and not claiming) or (row.claim_id is not None and row.claim_id != claim):
                raise AttemptRejected(409, "Extraction is claimed by another worker")
            if row.result_sha256 is None and _utc(row.lease_until) <= now:
                raise AttemptRejected(410, "Extraction worker lease expired")
            yield row

    async def claim(self, job_id: str, attempt: int, credential: str, claim: str) -> None:
        """Assign a single remote execution to an attempt before it can process."""
        async with self._callback(job_id, attempt, credential, claim, claiming=True) as row:
            row.claim_id = claim
            row.lease_until = min(_utc(row.deadline), now_utc() + timedelta(seconds=LEASE_SECONDS))

    async def heartbeat(self, job_id: str, attempt: int, credential: str, claim: str) -> None:
        """Extend liveness up to the original attempt deadline."""
        async with self._callback(job_id, attempt, credential, claim) as row:
            row.lease_until = min(_utc(row.deadline), now_utc() + timedelta(seconds=LEASE_SECONDS))

    async def reserve_result(self, job_id: str, attempt: int, credential: str, claim: str, digest: str) -> ResultReservation | None:
        """Return the authoritative output context, or None for a completed replay."""
        async with self._callback(job_id, attempt, credential, claim) as row:
            if row.failure or (row.upload_sha256 and row.upload_sha256 != digest):
                raise AttemptRejected(409, "Extraction has a different result")
            row.upload_sha256 = digest
            if row.result_sha256 == digest:
                return None
            return ResultReservation(_utc(row.deadline), row.document_uid, row.source_sha256)

    async def accept_result(self, job_id: str, attempt: int, credential: str, claim: str, digest: str, object_id: str) -> bool:
        """Select one immutable upload only after its staged bytes are durable."""
        async with self._callback(job_id, attempt, credential, claim) as row:
            if row.failure or row.upload_sha256 != digest:
                raise AttemptRejected(409, "Extraction result no longer matches the reserved upload")
            if row.result_sha256:
                return row.result_object_id == object_id
            row.result_sha256 = digest
            row.result_object_id = object_id
            return True

    async def fail(self, job_id: str, attempt: int, credential: str, claim: str, code: FailureCode) -> None:
        """Record one retry classification for the waiting Temporal activity."""
        async with self._callback(job_id, attempt, credential, claim) as row:
            if row.result_sha256 or (row.failure and row.failure != code):
                raise AttemptRejected(409, "Extraction has a different outcome")
            row.failure = code

    async def cancel(self, job_id: str, attempt: int, credential: str) -> None:
        """Revoke outstanding callbacks after cancellation or an expired wait."""
        async with self.sessions.begin() as session:
            await session.execute(
                update(RemoteExtractionRow)
                .where(
                    RemoteExtractionRow.job_id == job_id,
                    RemoteExtractionRow.attempt == attempt,
                    RemoteExtractionRow.credential_sha256 == _credential_digest(credential),
                    RemoteExtractionRow.result_sha256.is_(None),
                )
                .values(cancelled=True)
            )

    async def claim_cleanup(self, limit: int = 16) -> list[RemoteExtractionRow]:
        """Claim a bounded batch without blocking other replicas or active jobs."""
        now = now_utc()
        async with self.sessions.begin() as session:
            rows = (
                await session.scalars(
                    select(RemoteExtractionRow).where(RemoteExtractionRow.cleanup_after <= now).order_by(RemoteExtractionRow.cleanup_after).limit(limit).with_for_update(skip_locked=True)
                )
            ).all()
            for row in rows:
                # Retire the pointer before a sweeper can delete its object.
                row.cancelled = True
                row.result_sha256 = row.result_object_id = None
                row.cleanup_after = now + CLEANUP_RETRY
            return list(rows)

    async def finish_cleanup(self, row: RemoteExtractionRow) -> None:
        """Forget a swept attempt only when its cleanup lease still matches."""
        async with self.sessions.begin() as session:
            await session.execute(
                delete(RemoteExtractionRow).where(
                    RemoteExtractionRow.job_id == row.job_id,
                    RemoteExtractionRow.attempt == row.attempt,
                    RemoteExtractionRow.cleanup_after == row.cleanup_after,
                )
            )
