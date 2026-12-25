# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Complete an admitted fork on the pod's existing preparation worker."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Literal, TypedDict
from uuid import UUID

import httpx
from fred_core.filesystem.structures import BaseFilesystem
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.logs.context import bind_operation_context, operation_log_scope
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from temporalio import activity
from temporalio.exceptions import ApplicationError

from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.conversation_filesystem import ConversationScratchpadFileNotFoundError
from fred_runtime.runtime_support.active_turn import (
    ActiveTurn,
    ActiveTurnLost,
    ActiveTurnStore,
)
from fred_runtime.runtime_support.conversation_fork import (
    copy_runtime_fork,
    plan_runtime_fork,
    read_runtime_fork,
    validate_fork_warnings,
)
from fred_runtime.runtime_support.conversation_fork_capabilities import (
    prepare_capability_fork,
)
from fred_runtime.runtime_support.conversation_fork_resources import (
    ForkFileMapping,
    ForkResourcePlan,
)
from fred_runtime.runtime_support.session_fence import SessionFence
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer

logger = logging.getLogger(__name__)
RestoreWritable = Callable[[AsyncSession, str, str, list[dict]], Awaitable[None]]
Request = Callable[..., Awaitable[httpx.Response]]
_UNAVAILABLE = "Some source files are unavailable."
_FILE_POLL_SECONDS = 10


class _ForkInputs(TypedDict):
    source: str
    target: str
    exchange_id: str
    association: dict[str, str]
    active_turn: ActiveTurn


class ForkDelegation(BaseModel):
    session_id: UUID
    parent_exchange_id: str
    agent_instance_id: UUID
    template_id: UUID


class ForkWork(BaseModel):
    session_id: UUID
    attempt_id: UUID
    source_session_id: UUID
    source_exchange_id: str = Field(min_length=1, max_length=256)
    subject_id: str = Field(min_length=1)
    space_id: UUID
    agent_instance_id: UUID
    template_id: UUID
    runtime_id: str
    agent_configuration_revision: int
    state: Literal["pending", "ready", "failed"]
    installation_id: UUID
    files_ready: bool
    files_error: str | None
    file_warnings: list[str] = Field(max_length=20)
    delegations: list[ForkDelegation] = Field(default_factory=list, max_length=1000)

    def association(self) -> dict[str, str]:
        return {
            "subject_id": self.subject_id,
            "space_id": str(self.space_id),
            "instance_id": str(self.agent_instance_id),
            "template_id": str(self.template_id),
            "runtime_id": self.runtime_id,
        }


class ForkFile(BaseModel):
    source_document_id: UUID
    source_content_id: UUID
    status: Literal["copied", "unavailable"]
    target_document_id: UUID | None
    target_content_id: UUID | None
    source_primary_content_id: UUID | None
    target_primary_content_id: UUID | None
    target_primary_document_id: UUID | None


class ConversationForkWorker:
    def __init__(
        self,
        request: Request,
        runtime_id: str,
        installation_id: UUID,
        registry: CapabilityRegistry,
        filesystem: BaseFilesystem,
        fence: SessionFence | None,
        checkpointer: FredSqlCheckpointer,
        history: PostgresHistoryStore,
        restore_writable: RestoreWritable | None,
    ) -> None:
        self.request, self.runtime_id, self.installation_id = (
            request,
            runtime_id,
            installation_id,
        )
        self.registry, self.filesystem, self.fence = registry, filesystem, fence
        self.checkpointer, self.history = checkpointer, history
        self.restore_writable = restore_writable

    async def work(
        self, session_id: str, attempt_id: str, *, include_delegations: bool = False
    ) -> ForkWork | None:
        try:
            reply = await self.request(
                "GET",
                f"/session-forks/{session_id}/work",
                params={
                    "attempt_id": attempt_id,
                    **({"include_delegations": "true"} if include_delegations else {}),
                },
            )
        except httpx.HTTPStatusError as error:
            if error.response.status_code in (403, 404, 409):
                return None  # Deleted target, wrong worker or superseded attempt.
            raise
        work = ForkWork.model_validate(reply.json())
        if (
            str(work.session_id) != session_id
            or str(work.attempt_id) != attempt_id
            or work.installation_id != self.installation_id
            or work.runtime_id != self.runtime_id
            or work.source_session_id == work.session_id
        ):
            raise ApplicationError("fork_target_mismatch", non_retryable=True)
        return work

    async def files(
        self, work: ForkWork, plan: ForkResourcePlan
    ) -> tuple[ForkFileMapping, ...]:
        if len(plan.files) > 10_000:
            raise ValueError("fork_files_copy_limit")
        mappings: list[ForkFileMapping] = []
        results: dict[tuple[str, str], ForkFile] = {}
        for ref in sorted(
            plan.files,
            key=lambda ref: (
                ref.source_document_id,
                ref.source_content_id or "",
                ref.representation,
            ),
        ):
            if ref.source_content_id is None:
                continue
            key = (ref.source_document_id, ref.source_content_id)
            if key not in results:
                response = await self.request(
                    "POST",
                    f"/session-forks/{work.session_id}/files",
                    json={
                        "attempt_id": str(work.attempt_id),
                        "source_document_id": key[0],
                        "source_content_id": key[1],
                        "parent_exchange_id": ref.parent_exchange_id,
                    },
                )
                result = ForkFile.model_validate(response.json())
                if (
                    str(result.source_document_id),
                    str(result.source_content_id),
                ) != key:
                    raise ValueError("fork_file_mismatch")
                results[key] = result
            data = results[key].model_dump(mode="json")
            data.pop("source_document_id")
            data.pop("source_content_id")
            mappings.append(ForkFileMapping(reference=ref, **data))
        for ref in plan.files:
            if ref.source_content_id is not None:
                continue
            # Only a retained exact preview can prove an unversioned primary.
            parents = (
                {
                    (
                        item.source_primary_content_id,
                        item.target_primary_document_id or item.target_document_id,
                        item.target_primary_content_id,
                    )
                    for item in mappings
                    if item.reference.source_document_id == ref.source_document_id
                    and item.reference.representation == "preview"
                    and item.source_primary_content_id is not None
                    and (item.target_primary_document_id or item.target_document_id)
                    is not None
                    and item.target_primary_content_id is not None
                }
                if ref.representation == "content"
                else set()
            )
            if len(parents) == 1:
                source_primary, target_doc, target_content = parents.pop()
                mappings.append(
                    ForkFileMapping(
                        ref, "copied", target_doc, target_content, source_primary
                    )
                )
            else:
                mappings.append(ForkFileMapping(ref, "unavailable"))
        return tuple(mappings)

    async def confirm(
        self, work: ForkWork, error: str | None, warnings: tuple[str, ...] = ()
    ) -> None:
        await self.request(
            "POST",
            f"/session-forks/{work.session_id}/confirm",
            json={
                "attempt_id": str(work.attempt_id),
                "error": error,
                "warnings": list(warnings),
            },
        )

    @activity.defn(name="prepare_conversation_fork")
    async def prepare(self, submission: dict[str, str]) -> None:
        from fred_runtime.app.preparation_worker import with_heartbeat

        with operation_log_scope():
            try:
                session_id = str(UUID(submission["session_id"]))
                attempt_id = str(UUID(submission["attempt_id"]))
                bind_operation_context(
                    operation_id=session_id,
                    session_id=session_id,
                    attempt_id=attempt_id,
                )
                await with_heartbeat(self._prepare(session_id, attempt_id))
            except ApplicationError:
                raise
            except Exception as error:
                # Never serialize arbitrary exception messages into Temporal history.
                logger.warning(
                    "Conversation preparation will retry",
                    extra={
                        "error_code": "fork_interrupted",
                        "reason": type(error).__name__,
                    },
                )
                raise ApplicationError("fork_interrupted") from None

    async def _prepare(self, session_id: str, attempt_id: str) -> None:
        work = await self.work(session_id, attempt_id)
        if work is None or work.state != "pending":
            return
        lease = await ActiveTurnStore(self.checkpointer.store.engine).take(session_id)
        if lease is None:
            raise ApplicationError("fork_target_busy")
        task = asyncio.current_task()

        def lost() -> None:
            if task is not None:
                task.cancel()

        lease.on_lost = lost
        lease.start()
        try:
            args = _ForkInputs(
                source=str(work.source_session_id),
                target=session_id,
                exchange_id=work.source_exchange_id,
                association=work.association(),
                active_turn=lease,
            )
            receipt = await read_runtime_fork(self.checkpointer, self.history, **args)
            if receipt is None:
                current = await self.work(
                    session_id, attempt_id, include_delegations=True
                )
                if current is None or current.state != "pending":
                    return
                if current.association() != work.association():
                    raise ValueError("fork_association_changed")
                grants = tuple(
                    item.model_dump(mode="json") for item in current.delegations
                )
                plan = await plan_runtime_fork(
                    self.checkpointer, self.history, **args, delegation_grants=grants
                )
                mappings = await self.files(work, plan)
                lease.check()
                prepared = await prepare_capability_fork(
                    self.registry,
                    self.filesystem,
                    source=str(work.source_session_id),
                    target=session_id,
                    plan=plan,
                    fence=self.fence,
                )
                warnings = tuple(
                    warning
                    for enabled, warning in (
                        (
                            any(item.status == "unavailable" for item in mappings),
                            _UNAVAILABLE,
                        ),
                        (
                            any(
                                item["status"] != "copied"
                                for item in plan.delegations.values()
                            ),
                            "Some delegated conversation details are unavailable or incomplete.",
                        ),
                        (
                            not plan.attachments_complete,
                            "Some earlier attachments could not be verified.",
                        ),
                    )
                    if enabled
                )
                receipt = await copy_runtime_fork(
                    self.checkpointer,
                    self.history,
                    **args,
                    resource_plan=plan,
                    file_mappings=mappings,
                    capability_registry=self.registry,
                    prepared_capabilities=prepared,
                    restore_writable=self.restore_writable,
                    warnings=warnings,
                )
            while True:
                lease.check()
                current = await self.work(session_id, attempt_id)
                if current is None or current.state != "pending":
                    return
                if current.association() != work.association():
                    raise ValueError("fork_association_changed")
                if current.files_error is not None:
                    await self.confirm(work, "fork_files_failed")
                    return
                if current.files_ready:
                    warnings = tuple(
                        dict.fromkeys(
                            (*(receipt.warnings or ()), *current.file_warnings)
                        )
                    )
                    validate_fork_warnings(warnings)
                    lease.check()
                    await self.confirm(work, None, warnings)
                    return
                await asyncio.sleep(_FILE_POLL_SECONDS)
        except asyncio.CancelledError:
            if lease.lost:
                raise ActiveTurnLost() from None
            raise
        except (ValueError, ConversationScratchpadFileNotFoundError):
            await self.confirm(work, "fork_snapshot_unavailable")
        except httpx.HTTPStatusError as error:
            if error.response.status_code in (403, 404, 409):
                current = await self.work(session_id, attempt_id)
                if current is None or current.state != "pending":
                    return
            if error.response.status_code in (413, 422):
                await self.confirm(work, "fork_files_rejected")
                return
            raise
        finally:
            await lease.release()
