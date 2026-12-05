# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Platform overrides of the web research deployment policy (Admin > Features)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fred_sdk.contracts.web_research import (
    WebResearchDeploymentConfig,
    WebResearchSettings,
)
from sqlalchemy import JSON, DateTime, String, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker
from sqlalchemy.orm import Mapped, mapped_column

from fred_runtime.app.web_research_activity import WebResearchActivityBase, utcnow

ROW_ID = "platform"


class WebResearchSettingsRow(WebResearchActivityBase):
    __tablename__ = "runtime_web_research_settings"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    overrides: Mapped[dict[str, Any]] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_by: Mapped[str | None] = mapped_column(String(128), nullable=True)


def merge(
    defaults: WebResearchDeploymentConfig, overrides: dict[str, Any]
) -> WebResearchDeploymentConfig:
    """Raises pydantic.ValidationError when the combination is invalid."""
    return WebResearchDeploymentConfig.model_validate(
        {**defaults.model_dump(), **overrides}
    )


def editable(config: WebResearchDeploymentConfig) -> WebResearchSettings:
    return WebResearchSettings.model_validate(
        config.model_dump(include=set(WebResearchSettings.model_fields))
    )


class WebResearchSettingsStore:
    def __init__(self, engine: AsyncEngine) -> None:
        self._insert = sqlite_insert if engine.dialect.name == "sqlite" else pg_insert
        self._sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def get(self) -> WebResearchSettingsRow | None:
        async with self._sessions() as session:
            return await session.get(WebResearchSettingsRow, ROW_ID)

    async def version(self) -> datetime | None:
        """Cheap per-request probe: only the timestamp, not the overrides."""
        async with self._sessions() as session:
            statement = select(WebResearchSettingsRow.updated_at).where(
                WebResearchSettingsRow.id == ROW_ID
            )
            return (await session.execute(statement)).scalar_one_or_none()

    async def put(
        self, overrides: dict[str, Any], updated_by: str | None
    ) -> WebResearchSettingsRow:
        statement = self._insert(WebResearchSettingsRow).values(
            id=ROW_ID, overrides=overrides, updated_at=utcnow(), updated_by=updated_by
        )
        statement = statement.on_conflict_do_update(
            index_elements=[WebResearchSettingsRow.id],
            set_={
                key: getattr(statement.excluded, key)
                for key in ("overrides", "updated_at", "updated_by")
            },
        ).returning(WebResearchSettingsRow)
        async with self._sessions.begin() as session:
            return (await session.execute(statement)).scalar_one()
