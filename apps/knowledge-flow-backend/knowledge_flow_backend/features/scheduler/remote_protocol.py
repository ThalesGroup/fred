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

import base64
import binascii
import hashlib
import re
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

import anyio
from fastapi import Request
from fred_core.tasks.models import IngestionProcessingProfile
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

JOB_HEADER = "X-Fred-Extraction"
CALLBACK_CREDENTIAL_HEADER = "X-Fred-Callback-Token"
CLAIM_HEADER = "X-Fred-Extraction-Claim"
DIGEST_HEADER = "X-Fred-Content-SHA256"
CALLBACK_PATH = "/internal/remote-extractions"
EXTRACT_PATH = "/v1/extractions"
SHA256_PATTERN = r"^[0-9a-f]{64}$"
CHUNK_BYTES = 64 * 1024
LEASE_SECONDS = 45
HEARTBEAT_SECONDS = 8
MAX_JOB_HEADER = 6144

Digest = Annotated[str, Field(pattern=SHA256_PATTERN)]
FailureCode = Literal["invalid_input", "limit_exceeded", "worker_failed", "deadline_exceeded"]
PERMANENT_FAILURES: frozenset[FailureCode] = frozenset({"invalid_input", "limit_exceeded"})


class RemoteJob(BaseModel):
    """Bounded dispatch metadata. The request body is the original file."""

    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    job_id: UUID
    attempt: int = Field(gt=0)
    profile: IngestionProcessingProfile
    document_uid: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,255}$")
    filename: str = Field(min_length=1, max_length=255)
    mime_type: str | None = Field(default=None, max_length=255)
    size: int = Field(ge=0)
    sha256: Digest
    deadline: AwareDatetime
    callback_url: str = Field(max_length=1024)

    @field_validator("filename")
    @classmethod
    def safe_filename(cls, value: str) -> str:
        """Keep original extensions while confining the input to the workspace."""
        if value in {".", ".."} or any(char in "/\\" or ord(char) < 32 or ord(char) == 127 for char in value) or len(value.encode()) > 255:
            raise ValueError("Invalid input file name")
        return value

    def header(self) -> str:
        """Encode transport metadata without trusting a client-supplied path."""
        return base64.urlsafe_b64encode(self.model_dump_json().encode()).decode("ascii")

    @classmethod
    def from_header(cls, header: str) -> "RemoteJob":
        """Reject oversized or malformed transport headers before reading a body."""
        if len(header) > MAX_JOB_HEADER:
            raise ValueError("Extraction header too large")
        try:
            payload = base64.b64decode(header, altchars=b"-_", validate=True)
        except (binascii.Error, ValueError) as error:
            raise ValueError("Invalid extraction header") from error
        return cls.model_validate_json(payload)


class RemoteFailure(BaseModel):
    """Failure categories shared across the worker and the Temporal activity."""

    model_config = ConfigDict(extra="forbid")

    code: FailureCode


class TransferLimitError(ValueError):
    """An input or result exceeds its configured limits."""


def now_utc() -> datetime:
    """Use a shared UTC time base for attempt deadlines."""
    return datetime.now(timezone.utc)


def file_digest(path: Path) -> str:
    """Compute a digest without loading the complete document into memory."""
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def valid_digest(value: str) -> bool:
    """Validate a digest before using it as a storage key component."""
    return re.fullmatch(SHA256_PATTERN, value) is not None


def result_key(job_id: str, attempt: int, object_id: str, digest: str) -> str:
    """Use immutable result keys scoped to one attempt and byte sequence."""
    return f"remote-extraction/{job_id}/{attempt}/{object_id}-{digest}.tar"


async def receive_file(request: Request, path: Path, *, limit: int, expected_size: int | None = None) -> str:
    """Stream a request to scratch space, enforcing its byte limit before writes."""
    digest = hashlib.sha256()
    size = 0
    async with await anyio.open_file(path, "xb") as file:
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit or (expected_size is not None and size > expected_size):
                raise TransferLimitError("Extraction payload is larger than allowed")
            digest.update(chunk)
            await file.write(chunk)
    if expected_size is not None and size != expected_size:
        raise ValueError("Extraction payload has an unexpected length")
    return digest.hexdigest()


async def file_body(path: Path) -> AsyncIterator[bytes]:
    """Stream file contents as an HTTP body without buffering whole documents."""
    async with await anyio.open_file(path, "rb") as file:
        while chunk := await file.read(CHUNK_BYTES):
            yield chunk
