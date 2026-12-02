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
        self._sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def get(self) -> WebResearchSettingsRow | None:
        async with self._sessions() as session:
            row = await session.get(WebResearchSettingsRow, ROW_ID)
        if row is not None and "provider_url" in row.overrides:
            # Ignore URLs persisted by versions that exposed them in Admin > Features.
            row.overrides = {
                key: value
                for key, value in row.overrides.items()
                if key != "provider_url"
            }
        return row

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
        async with self._sessions.begin() as session:
            row = await session.get(WebResearchSettingsRow, ROW_ID)
            if row is None:
                row = WebResearchSettingsRow(id=ROW_ID)
                session.add(row)
            row.overrides = overrides
            row.updated_at = utcnow()
            row.updated_by = updated_by
        return row
