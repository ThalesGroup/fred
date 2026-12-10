# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from datetime import datetime, timedelta
from typing import Literal

from pydantic import BaseModel, JsonValue

ForkStatus = Literal["preparing", "ready", "failed"]
FORK_PREPARATION_WINDOW = timedelta(minutes=5)


class SessionForkState(BaseModel):
    source_session_id: str
    exchange_id: str
    status: ForkStatus = "preparing"
    generation: int = 0
    deadline_at: datetime | None = None
    error: str | None = None
    retryable: bool = False
    final_rank: int | None = None
    composer_settings: dict[str, JsonValue] | None = None

    def expire(self, now: datetime) -> None:
        if (
            self.status == "preparing"
            and self.deadline_at is not None
            and now >= self.deadline_at
        ):
            self.status = "failed"
            self.error = "fork_preparation_expired"
            self.retryable = True
