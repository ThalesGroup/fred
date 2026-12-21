# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Internal manager persistence callbacks. Temporal uses the existing scheduler models."""

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from fred_knowledge.artifacts.contracts import Artifact, Contract
from fred_sdk.contracts.weaver import InferenceAdmission
from pydantic import Field, model_validator

Profile = Literal["fast", "medium", "rich"]
Stage = Literal["preparation", "extraction", "indexing"]


FailureCode = Literal[
    "unsupported_input",
    "access_changed",
    "integrity_failure",
    "extraction_failed",
    "preview_failed",
    "indexing_failed",
    "capacity_exceeded",
    "worker_failed",
    "deadline_exceeded",
    "delivery_unknown",
    "superseded",
]


class Manifest(Contract):
    generation: UUID
    artifacts: list[Artifact]
    chunks: int = Field(ge=0)
    vectors: int = Field(ge=0)
    vector_ordinals: list[int] = Field(default_factory=list)
    rows: int | None = None


class Work(Contract):
    contract_version: Literal[1]
    installation_id: UUID
    processing_id: UUID
    document_id: UUID
    # The document's organization, whose corpus holds its vectors.
    organization_id: UUID
    original_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    profile: Profile


class StageModels(Contract):
    """Models the Control Plane admitted for this stage; none for a committed replay."""

    embedding: InferenceAdmission | None
    vision: InferenceAdmission | None


class Predecessor(Contract):
    prefix: str
    manifest: Manifest


class Descriptor(Contract):
    work: Work
    organization_id: UUID
    space_id: UUID
    folder_id: UUID | None
    folder_path: str | None
    session_id: UUID | None
    name: str
    mime: str
    size: int
    actor: str
    stage: Stage
    generation: UUID
    expires_at: datetime
    output_prefix: str
    max_output_bytes: int
    max_artifacts: int
    max_chunks: int
    file: dict
    profile_settings: dict
    predecessor: Predecessor | None
    committed: Manifest | None
    models: StageModels

    @model_validator(mode="after")
    def validate_placement(self) -> Self:
        if (self.folder_id is None) == (self.session_id is None):
            raise ValueError("Exactly one folder or conversation is required")
        if (self.folder_path is None) != (self.folder_id is None):
            raise ValueError("A folder path is required only for a drive document")
        if self.organization_id != self.work.organization_id:
            raise ValueError("The descriptor and its work name different organizations")
        # A committed stage replays its result without inference, hence without admission.
        if self.committed is not None and (self.models.embedding or self.models.vision):
            raise ValueError("A committed stage replay carries no model admission")
        if self.committed is None and self.stage == "indexing" and self.models.embedding is None:
            raise ValueError("Indexing requires the admitted corpus embedding model")
        return self


class Claim(Contract):
    work: Work
    stage: Stage
    execution_id: UUID
    activity_id: UUID
    attempt: int = Field(ge=1)


class Commit(Contract):
    work: Work
    stage: Stage
    manifest: Manifest


class Failure(Contract):
    work: Work
    stage: Stage
    generation: UUID | None
    code: FailureCode


class VectorPlan(Contract):
    work: Work
    generation: UUID
    count: int


class WriteReceipt(Contract):
    work: Work
    generation: UUID
    write_id: UUID
    completed: bool
    workspace: bool = False


class Cleaned(Contract):
    work: Work
    corpus_generation: UUID | None = None
    rebuilding_corpus_generation: UUID | None = None
    generation: UUID
    cursor: int
    next_cursor: int
    objects_empty: bool
    purge_document: bool = False


class RetrievalWork(Contract):
    corpus_generation: UUID | None = None
    document_id: UUID
    organization_id: UUID
    operation_id: UUID
    retrieval_revision: int = Field(ge=1)
    manifest: Manifest
    retrievable: bool
    # The document's current placement, which its chunks carry for search to narrow candidates.
    space_id: UUID
    folder_path: str
    confirmed: bool
    phase: Literal["ready", "writing", "applied", "failed"]

    @property
    def facts(self) -> dict[str, bool | str | int]:
        """What the chunks carry of Control Plane's facts: inclusion and placement."""
        return {"retrievable": self.retrievable, "space_id": str(self.space_id), "folder_path": self.folder_path, "retrieval_revision": self.retrieval_revision}


class RetrievalConfirmation(Contract):
    step: Literal["claim", "applied", "confirm"]
    operation_id: UUID
    retrievable: bool


class RetrievalAbandon(Contract):
    operation_id: UUID
