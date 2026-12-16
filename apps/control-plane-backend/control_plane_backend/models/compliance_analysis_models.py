# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from datetime import datetime

from sqlalchemy import JSON, CheckConstraint, DateTime, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from control_plane_backend.models.base import Base


class CompliancePromptRow(Base):
    __tablename__ = "compliance_prompt"
    __table_args__ = (
        CheckConstraint("id = 'default'", name="ck_compliance_prompt_singleton"),
    )

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    text: Mapped[str] = mapped_column(Text)
    version: Mapped[str] = mapped_column(String(64))
    updated_by: Mapped[str] = mapped_column(String)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ComplianceReportRow(Base):
    __tablename__ = "compliance_report"

    kind: Mapped[str] = mapped_column(String(16), primary_key=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    report: Mapped[dict[str, object]] = mapped_column(JSON)
