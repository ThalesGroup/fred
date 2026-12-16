# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from datetime import datetime
from hashlib import sha256

from fred_core.sql import make_session_factory
from fred_sdk.contracts.compliance_analysis import ComplianceAnalysisKind
from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncEngine

from control_plane_backend.compliance.analysis_schemas import (
    CompliancePrompt,
    ComplianceReport,
)
from control_plane_backend.compliance.default_prompt import DEFAULT_COMPLIANCE_PROMPT
from control_plane_backend.models.base import utcnow
from control_plane_backend.models.compliance_analysis_models import (
    CompliancePromptRow,
    ComplianceReportRow,
)


def _prompt_version(text: str) -> str:
    return sha256(text.encode()).hexdigest()


_DEFAULT_VERSION = _prompt_version(DEFAULT_COMPLIANCE_PROMPT)


class ComplianceAnalysisStore:
    def __init__(self, engine: AsyncEngine) -> None:
        self._sessions = make_session_factory(engine)
        self._insert = sqlite_insert if engine.dialect.name == "sqlite" else pg_insert

    async def prompt(self) -> CompliancePrompt:
        async with self._sessions() as session:
            row = await session.get(CompliancePromptRow, "default")
            if row is not None:
                return CompliancePrompt(
                    text=row.text, version=row.version, updated_at=row.updated_at
                )
        return CompliancePrompt(
            text=DEFAULT_COMPLIANCE_PROMPT, version=_DEFAULT_VERSION
        )

    async def update_prompt(
        self, text: str, expected_version: str, actor: str
    ) -> CompliancePrompt | None:
        version = _prompt_version(text)
        updated_at = utcnow()
        values = {
            "text": text,
            "version": version,
            "updated_at": updated_at,
            "updated_by": actor,
        }
        async with self._sessions() as session, session.begin():
            # Seed the revision atomically so concurrent first edits use the same precondition.
            if expected_version == _DEFAULT_VERSION:
                await session.execute(
                    self._insert(CompliancePromptRow)
                    .values(
                        id="default",
                        text=DEFAULT_COMPLIANCE_PROMPT,
                        version=_DEFAULT_VERSION,
                        updated_at=updated_at,
                        updated_by=actor,
                    )
                    .on_conflict_do_nothing(index_elements=["id"])
                )
            stmt = (
                update(CompliancePromptRow)
                .where(
                    CompliancePromptRow.id == "default",
                    CompliancePromptRow.version == expected_version,
                )
                .values(**values)
                .returning(CompliancePromptRow.id)
            )
            changed = (await session.execute(stmt)).scalar_one_or_none()
        if changed is None:
            return None
        return CompliancePrompt(text=text, version=version, updated_at=updated_at)

    async def latest(self, kind: ComplianceAnalysisKind) -> ComplianceReport | None:
        async with self._sessions() as session:
            row = await session.get(ComplianceReportRow, kind.value)
            return (
                ComplianceReport.model_validate(row.report) if row is not None else None
            )

    async def save(self, report: ComplianceReport, started_at: datetime) -> None:
        stmt = self._insert(ComplianceReportRow).values(
            kind=report.kind.value,
            started_at=started_at,
            report=report.model_dump(mode="json"),
        )
        async with self._sessions() as session, session.begin():
            await session.execute(
                stmt.on_conflict_do_update(
                    index_elements=["kind"],
                    set_={
                        "report": stmt.excluded.report,
                        "started_at": stmt.excluded.started_at,
                    },
                    where=ComplianceReportRow.started_at < started_at,
                )
            )
