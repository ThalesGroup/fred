# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from typing import Literal

from pydantic import BaseModel, JsonValue

ForkStatus = Literal["preparing", "ready", "failed"]


class SessionForkState(BaseModel):
    source_session_id: str
    exchange_id: str
    status: ForkStatus = "preparing"
    claim_id: str | None = None
    attempts: int = 0
    error: str | None = None
    retryable: bool = False
    final_rank: int | None = None
    composer_settings: dict[str, JsonValue] | None = None
