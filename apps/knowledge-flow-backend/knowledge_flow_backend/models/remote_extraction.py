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

from datetime import datetime

from sqlalchemy import Boolean, DateTime, Index, Integer, String, false
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_flow_backend.models.base import Base


class RemoteExtractionRow(Base):
    """Current attempt and accepted artifact for one Temporal extraction activity."""

    __tablename__ = "kf_remote_extraction"
    __table_args__ = (Index("ix_kf_remote_extraction_cleanup_after", "cleanup_after"),)

    job_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    document_uid: Mapped[str] = mapped_column(String(255), nullable=False)
    source_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    attempt: Mapped[int] = mapped_column(Integer, nullable=False)
    credential_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    claim_id: Mapped[str | None] = mapped_column(String(36))
    deadline: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    lease_until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    cleanup_after: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    upload_sha256: Mapped[str | None] = mapped_column(String(64))
    result_sha256: Mapped[str | None] = mapped_column(String(64))
    result_object_id: Mapped[str | None] = mapped_column(String(36))
    failure: Mapped[str | None] = mapped_column(String(40))
    cancelled: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=false())
