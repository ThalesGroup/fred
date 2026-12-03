# SPDX-License-Identifier: Apache-2.0
from datetime import datetime
from typing import Literal
from uuid import UUID

from fred_core.security.platform_access.rules import Reason
from fred_pod.security.platform_access import PlatformAccessPolicy
from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    field_validator,
    model_validator,
)


class PlatformAccessState(BaseModel):
    filtering_enabled: bool
    t0_completed_at: datetime | None
    policy: PlatformAccessPolicy | None
    revision: int
    has_admission_sources: bool


class SetPlatformFiltering(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filtering_enabled: bool
    expected_revision: int | None = Field(default=None, ge=0)


class AdmissionSource(BaseModel):
    kind: Literal["admin", "attribute", "manual", "t0", "team", "free"]
    team_id: str | None = None
    team_name: str | None = None
    granted_by: str | None = None
    granted_at: datetime | None = None


class PlatformAccessUser(BaseModel):
    user_id: str
    username: str | None
    email: str | None
    first_name: str | None = None
    last_name: str | None = None
    sources: list[AdmissionSource]


class PlatformAccessUsersPage(BaseModel):
    items: list[PlatformAccessUser]
    total: int


class RevokedPlatformAccessUsers(BaseModel):
    removed_count: int


class PlatformAccessOverlapCounts(BaseModel):
    rule: int
    whitelist_only: int
    unknown: int


class PlatformAccessPendingEmail(BaseModel):
    email: str
    granted_by: str
    granted_at: datetime


class AddPlatformAccessPendingEmail(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(
        min_length=3, max_length=320, pattern=r"^\s*[^@\s]+@[^@\s]+\.[^@\s]+\s*$"
    )


class RemovePlatformAccessPendingEmails(BaseModel):
    model_config = ConfigDict(extra="forbid")
    emails: list[str] = Field(min_length=1, max_length=10000)


class RevokePlatformAccessUsers(BaseModel):
    """Either explicit ids, or every exception matching the listing's search and filter."""

    model_config = ConfigDict(extra="forbid")
    user_ids: list[UUID] = Field(default_factory=list, max_length=10000)
    all_matching: bool = False
    query: str = Field(default="", max_length=200)
    overlap: Literal["rule", "whitelist_only", "unknown"] | None = None
    excluded_ids: list[UUID] = Field(default_factory=list, max_length=10000)

    @model_validator(mode="after")
    def one_selection(self) -> "RevokePlatformAccessUsers":
        if self.all_matching == bool(self.user_ids):
            raise ValueError("Send either user_ids or all_matching")
        return self


class PlatformAccessActivationUser(PlatformAccessUser):
    outcome: Literal["allowed", "blocked", "unknown"]


class PlatformAccessActivationPreview(BaseModel):
    users: list[PlatformAccessActivationUser]
    allowed: int
    blocked: int
    unknown: int
    revision: int
    checked_at: datetime


class PlatformAccessTeam(BaseModel):
    team_id: str
    name: str | None
    allowed: bool
    free: bool


class SetPlatformAccessTeam(BaseModel):
    model_config = ConfigDict(extra="forbid")
    allowed: bool
    free: bool


class PlatformEnrollmentLink(BaseModel):
    token: str


class CreatePlatformEnrollmentLink(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = Field(default=None, max_length=512)
    expires_at: AwareDatetime | None = None

    @field_validator("expires_at")
    @classmethod
    def future_expiry(cls, value: datetime | None) -> datetime | None:
        from datetime import timezone

        if value is not None and value <= datetime.now(timezone.utc):
            raise ValueError("Expiration must be in the future")
        return value


PlatformEnrollmentLinkStatus = Literal["active", "suspended", "expired", "revoked"]


class PlatformEnrollmentLinkInfo(BaseModel):
    id: UUID
    note: str | None
    created_at: datetime
    expires_at: datetime | None
    revoked_at: datetime | None
    status: PlatformEnrollmentLinkStatus
    opening_count: int
    last_opened_at: datetime | None
    recoverable: bool


class PlatformEnrollmentLinksPage(BaseModel):
    items: list[PlatformEnrollmentLinkInfo]
    total: int
    inactive_count: int


class PlatformEnrollmentJoiner(BaseModel):
    user_id: str
    username: str | None
    first_name: str | None
    last_name: str | None
    joined_at: datetime
    deleted: bool


class PlatformEnrollmentJoinersPage(BaseModel):
    items: list[PlatformEnrollmentJoiner]
    total: int


class DeletedPlatformEnrollmentLinks(BaseModel):
    deleted_count: int


PlatformT0RefreshMode = Literal["preserve_removals", "include_removed"]


class RefreshPlatformT0(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: PlatformT0RefreshMode
    expected_revision: int = Field(ge=0)
    expected_completed_at: AwareDatetime


class PlatformT0Preview(BaseModel):
    candidates: int
    matching: int
    completed_at: datetime | None
    revision: int = 0
    removal_history_complete: bool = True
    removed_skipped: int = 0
    imported_count: int | None = None


class PlatformAccessStatus(BaseModel):
    admitted: bool
    cgu_required: bool


class EnrollmentResult(PlatformAccessStatus):
    # Set only once the caller is a member and admitted, so the page can open the team.
    team_id: str | None = None


class FreeEnrollmentPreview(BaseModel):
    team_name: str
    cgu_required: bool


class TeamJoinLink(BaseModel):
    enabled: bool
    token: str | None = None


class SetTeamJoinLink(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


class AcceptFreeEnrollmentCgu(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str = Field(min_length=1, max_length=64)
    onboarding_enabled: bool = False


class SetPlatformAccessPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=0)
    policy: PlatformAccessPolicy


class PlatformAccessOwnClaims(BaseModel):
    claims: dict[str, JsonValue]
    selectable_paths: list[list[str]]
    truncated: bool


class PlatformAccessPolicyPreview(BaseModel):
    matched: bool
    admitted: bool
    conditions: list[Reason]


class GrantPlatformAccessUsers(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_ids: list[UUID] = Field(min_length=1)
