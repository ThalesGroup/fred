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

"""Conversation erasure — single fan-out entry point (CTRLP-12, RFC §3.A).

`ConversationErasureService.erase_session` erases one conversation across every
store the control-plane owns and returns an auditable `ErasureReceipt`
(per store: count, ok, error).

A1 lifted the existing `delete_session` body — attachments (+ Knowledge Flow
artifacts) and session metadata — behind this service, unchanged, wrapped in a
receipt. A2 appends the two runtime stores: the LangGraph checkpoint and the
transcript (`session_history`), erased over HTTP against the runtime that served
the session (A0 decision §A0), mirroring the `_delete_knowledge_flow_attachment`
helper. A3 appends the KPI store: KPI events are an analytics aggregate, so its
rows are *anonymised* (identifiers nulled), not deleted (RFC §3.3).
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable

import httpx
from fred_core.common import TeamId
from fred_core.filesystem.office_files import OFFICE_SESSION_PATTERN
from fred_core.history.managed_session_erasure import SESSION_ERASURE_HEADER
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.security.backend_to_backend_auth import (
    M2MBearerAuth,
    RefreshableTokenProvider,
)
from pydantic import BaseModel, Field, computed_field

from control_plane_backend.product import service as product_service
from control_plane_backend.product.dependencies import ProductServiceDependencies

# Stable store identifiers used as receipt keys.
STORE_ATTACHMENTS = "attachments"
STORE_SESSION_METADATA = "session_metadata"
STORE_KPI = "kpi"
STORE_CHECKPOINT = "runtime_checkpoint"
STORE_CONVERSATION_FILESYSTEM = "runtime_conversation_filesystem"
STORE_EXPORTS = "workspace_exports"
STORE_HISTORY = "runtime_history"
STORE_WIKI_PROPOSALS = "wiki_proposals"


class StoreErasureResult(BaseModel):
    """Outcome of erasing one store for one conversation."""

    store: str
    deleted_count: int | None = None
    ok: bool
    error: str | None = None


class ErasureReceipt(BaseModel):
    """Auditable, per-store record of one conversation erasure (RFC §3.A)."""

    session_id: str
    stores: list[StoreErasureResult] = Field(default_factory=list)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def ok(self) -> bool:
        """True when every touched store erased without error."""
        return all(result.ok for result in self.stores)


class ConversationErasureService:
    """Fan out conversation erasure over every store the control-plane owns.

    Each erased store contributes one `StoreErasureResult` to the returned
    `ErasureReceipt`. The `authorization` bearer is threaded through so
    cross-service cleanup (Knowledge Flow today; runtime history/checkpoint in
    A2) runs with the caller's identity.
    """

    def __init__(
        self,
        deps: ProductServiceDependencies,
        *,
        token_provider: RefreshableTokenProvider | None = None,
    ) -> None:
        self._deps = deps
        self._token_provider = token_provider

    async def erase_session(
        self,
        *,
        team_id: TeamId,
        session_id: str,
        user_id: str,
        authorization: str,
    ) -> ErasureReceipt:
        """Erase one conversation and return its receipt.

        It validates team + ownership, cleans each attachment's Knowledge Flow
        artifacts and rows, anonymises KPI, then erases the runtime checkpoint and
        transcript over HTTP (checkpoint first so the runtime's ownership check
        still sees the history, A0), and finally deletes the session metadata row.

        Order matters for **retry-safety** (RFC §2.1): the metadata row anchors
        ownership and runtime resolution for the whole erase, so it is deleted
        **last** — only after every other store erased cleanly. A partial failure
        therefore leaves the row intact, and a re-run re-resolves and converges to
        full erasure; no store is orphaned and no queue entry is stuck. Each store
        is isolated: one failure is recorded and the rest still run.
        """
        deps = self._deps
        receipt = ErasureReceipt(session_id=session_id)

        metadata = deps.get_session_metadata_store()
        try:
            session = await product_service._get_owned_session_record(
                deps=deps,
                team_id=team_id,
                session_id=session_id,
                user_id=user_id,
                allow_retained=True,
            )
        except product_service.SessionAttachmentRequestError:
            if await metadata.get(session_id) is None:
                return receipt  # A previous attempt may have erased the row.
            raise
        try:
            await metadata.fence_trace_erasure(session_id)
        except Exception:
            receipt.stores.append(
                StoreErasureResult(
                    store=STORE_SESSION_METADATA,
                    ok=False,
                    error="Could not fence trace access before erasure.",
                )
            )
            return receipt

        # --- attachments (+ Knowledge Flow artifacts) --------------------
        # Isolated like every store: a Knowledge Flow cleanup or attachment
        # row-delete failure records ok=false and never aborts the fan-out.
        attachment_store = deps.get_session_attachment_store()
        try:
            attachments = await attachment_store.list_for_session(
                session_id, include_released=True
            )
            for attachment in attachments:
                _, pending = await attachment_store.release(
                    session_id, attachment.attachment_id
                )
                if pending is not None:
                    await product_service.purge_released_attachment(
                        deps,
                        pending,
                        authorization,
                        self._token_provider,
                    )
            receipt.stores.append(
                StoreErasureResult(
                    store=STORE_ATTACHMENTS,
                    deleted_count=len(attachments),
                    ok=True,
                )
            )
        except Exception as exc:
            receipt.stores.append(
                StoreErasureResult(
                    store=STORE_ATTACHMENTS,
                    ok=False,
                    error=f"attachment erase failed: {exc}",
                )
            )

        # --- wiki proposals (WIKI-05) -------------------------------------
        # A pending proposal whose conversation no longer exists is
        # unambiguously abandoned — reject it now rather than making it wait
        # out the ordinary retention window (CONTROL-PLANE-PRODUCT-CONTRACT.md
        # §49). Isolated like every store; idempotent, so a retry after a
        # partial erasure simply finds nothing left to reject.
        try:
            rejected = await deps.get_team_wiki_store().reject_proposals_for_session(
                team_id=team_id, session_id=session_id
            )
            receipt.stores.append(
                StoreErasureResult(
                    store=STORE_WIKI_PROPOSALS,
                    deleted_count=rejected,
                    ok=True,
                )
            )
        except Exception as exc:
            receipt.stores.append(
                StoreErasureResult(
                    store=STORE_WIKI_PROPOSALS,
                    ok=False,
                    error=f"wiki proposal rejection failed: {exc}",
                )
            )

        # --- KPI (A3): anonymise, do NOT delete (RFC §3.3) ---------------
        # Runs before the runtime block below because it is independent of the
        # runtime resolution — an unresolved runtime must not skip KPI erasure.
        receipt.stores.append(await self._anonymise_kpi(session_id))

        # --- runtime checkpoint + conversation filesystem + history ------
        # The transcript and LangGraph checkpoint live on whichever runtime
        # served this session; resolve its server-side base_url from the
        # session's agent_instance_id (A0). An unresolved runtime is recorded,
        # never guessed.
        base_url, resolve_error = await self._resolve_runtime_base_url(
            team_id=team_id,
            agent_instance_id=session.agent_instance_id,
            source_runtime_id=session.source_runtime_id,
        )
        runtime_authorization = authorization
        if (
            base_url is not None
            and session.fork is not None
            and self._token_provider is None
        ):
            try:
                if deps.get_service_bearer is None:
                    raise RuntimeError(
                        "Fork erasure requires the runtime service credential"
                    )
                runtime_authorization = await deps.get_service_bearer()
            except Exception:
                base_url, resolve_error = (
                    None,
                    "Fork erasure service credential is unavailable.",
                )
        if base_url is None:
            for store in (
                STORE_CHECKPOINT,
                STORE_CONVERSATION_FILESYSTEM,
                STORE_HISTORY,
            ):
                receipt.stores.append(
                    StoreErasureResult(store=store, ok=False, error=resolve_error)
                )
        else:
            # Checkpoint BEFORE history: the runtime confirms checkpoint ownership
            # via the history store, so deleting history first 403s the checkpoint
            # and leaks it (A0).
            checkpoint_result = await self._erase_runtime_checkpoint(
                base_url,
                session_id,
                runtime_authorization,
                fence_writes=session.trace_erasing
                or session.trace_retained_after_delete
                or session.fork is not None,
            )
            receipt.stores.append(checkpoint_result)

            if checkpoint_result.ok:
                filesystem_result = await self._erase_runtime_filesystem(
                    base_url, session_id, runtime_authorization
                )
                receipt.stores.append(filesystem_result)
                # The runtime already purges fork exports. For ordinary chats
                # only Control Plane has the workload credential for this call.
                if (
                    filesystem_result.ok
                    and session.fork is None
                    and session.agent_instance_id
                ):
                    filesystem_result = await self._erase_workspace_exports(session_id)
                    receipt.stores.append(filesystem_result)
                if filesystem_result.ok:
                    receipt.stores.append(
                        await self._erase_runtime_history(
                            base_url, session_id, runtime_authorization
                        )
                    )
                else:
                    receipt.stores.append(
                        StoreErasureResult(
                            store=STORE_HISTORY,
                            ok=False,
                            error=(
                                "skipped: conversation filesystem erase failed; "
                                "history retained so filesystem cleanup stays "
                                "retryable"
                            ),
                        )
                    )
            else:
                # History is the runtime's ownership proof for both cleanup
                # operations. Do not proceed past a failed checkpoint erase.
                receipt.stores.append(
                    StoreErasureResult(
                        store=STORE_CONVERSATION_FILESYSTEM,
                        ok=False,
                        error=(
                            "skipped: checkpoint erase failed; conversation "
                            "filesystem retained so cleanup stays retryable"
                        ),
                    )
                )
                receipt.stores.append(
                    StoreErasureResult(
                        store=STORE_HISTORY,
                        ok=False,
                        error=(
                            "skipped: checkpoint erase failed; history retained so "
                            "the checkpoint stays retryable"
                        ),
                    )
                )

        # --- session metadata (LAST — RFC §2.1 retry-safety) -------------
        # The metadata row anchors ownership + runtime resolution for the whole
        # erase, so it is deleted ONLY after every other store erased cleanly. If
        # anything above failed, the row is RETAINED (recorded, ok=false) so a
        # retry can re-resolve and converge — never an orphaned store or a stuck
        # queue entry. Idempotent: a retry re-runs the (now no-op) earlier stores
        # and finally deletes the row.
        if receipt.ok:
            try:
                deleted = await deps.get_session_metadata_store().delete(
                    session_id=session_id,
                    team_id=team_id,
                    user_id=user_id,
                )
                receipt.stores.append(
                    StoreErasureResult(
                        store=STORE_SESSION_METADATA,
                        deleted_count=1 if deleted else 0,
                        ok=True,
                    )
                )
            except Exception as exc:
                receipt.stores.append(
                    StoreErasureResult(
                        store=STORE_SESSION_METADATA,
                        ok=False,
                        error=f"session metadata delete failed: {exc}",
                    )
                )
        else:
            receipt.stores.append(
                StoreErasureResult(
                    store=STORE_SESSION_METADATA,
                    ok=False,
                    error=(
                        "skipped: a prior store failed; metadata retained so the "
                        "erase stays retryable"
                    ),
                )
            )

        return receipt

    async def _resolve_runtime_base_url(
        self,
        *,
        team_id: TeamId,
        agent_instance_id: str | None,
        source_runtime_id: str | None,
    ) -> tuple[str | None, str | None]:
        """Resolve the server-side runtime `base_url` for a session's runtime.

        `source_runtime_id` names a platform-config-level runtime catalog entry
        (`runtime_catalog_sources`), not agent-instance-row data — it is
        immutable once an instance is created. Prefer the copy captured on the
        session at `create_session` time, so a *later* agent-instance deletion
        can never strand this resolution (issue #2089, RFC §7: the instance row
        used to be the *only* path here, and it does not survive the instance
        being unenrolled). Fall back to a live instance lookup only for rows
        that predate this column.

        Returns `(base_url, None)` on success, or `(None, error)` when the
        runtime cannot be resolved — no `agent_instance_id`, an unknown
        instance, or a disabled/missing runtime source. Callers record the
        error rather than guessing a runtime (A0).
        """
        resolved_source_id = source_runtime_id
        if resolved_source_id is None:
            if agent_instance_id is None:
                return None, "unresolved runtime: session has no agent_instance_id"

            instance = await self._deps.get_agent_instance_store().get_for_team(
                agent_instance_id, team_id
            )
            if instance is None:
                return None, (
                    f"unresolved runtime: agent instance {agent_instance_id!r} "
                    "not found for team"
                )
            resolved_source_id = instance.source_runtime_id

        source = next(
            (
                s
                for s in self._deps.configuration.platform.runtime_catalog_sources
                if s.runtime_id == resolved_source_id and s.enabled
            ),
            None,
        )
        if source is None:
            return None, (
                f"unresolved runtime: source {resolved_source_id!r} "
                "is disabled or missing"
            )
        return source.base_url, None

    async def _anonymise_kpi(self, session_id: str) -> StoreErasureResult:
        """Remove identifiers from every retained KPI history before deleting metadata."""

        async def erase(load_store: Callable[[], BaseKPIStore | None]) -> int:
            store = load_store()
            return (
                await asyncio.to_thread(store.anonymise_for_session, session_id)
                if store
                else 0
            )

        results = await asyncio.gather(
            *(erase(load) for load in self._deps.get_kpi_stores_for_erasure()),
            return_exceptions=True,
        )
        errors = [
            str(result) for result in results if isinstance(result, BaseException)
        ]
        return StoreErasureResult(
            store=STORE_KPI,
            deleted_count=sum(result for result in results if isinstance(result, int)),
            ok=not errors,
            error="kpi anonymise failed: " + ", ".join(errors) if errors else None,
        )

    async def _erase_runtime_checkpoint(
        self,
        base_url: str,
        session_id: str,
        authorization: str,
        *,
        fence_writes: bool = False,
    ) -> StoreErasureResult:
        """DELETE the session's LangGraph checkpoint on its runtime.

        Reads `{"deleted": n}` into the receipt, mirroring
        `_erase_runtime_history` — the runtime returns the checkpoint-row count
        it actually purged instead of a bare 204.
        """
        url = f"{base_url.rstrip('/')}/agents/checkpoints/{session_id}"
        try:
            headers = {"Authorization": authorization}
            if fence_writes:
                headers[SESSION_ERASURE_HEADER] = "true"
            response = await self._deps.get_runtime_http_client().delete(
                url,
                headers=headers,
                auth=M2MBearerAuth(self._token_provider)
                if self._token_provider is not None
                else httpx.USE_CLIENT_DEFAULT,
            )
            response.raise_for_status()
            deleted = int(response.json().get("deleted", 0))
            return StoreErasureResult(
                store=STORE_CHECKPOINT, deleted_count=deleted, ok=True
            )
        except httpx.HTTPStatusError as exc:
            detail = exc.response.text.strip() or str(exc)
            return StoreErasureResult(
                store=STORE_CHECKPOINT,
                ok=False,
                error=f"runtime checkpoint delete failed: {detail}",
            )
        except httpx.RequestError as exc:
            return StoreErasureResult(
                store=STORE_CHECKPOINT,
                ok=False,
                error=f"runtime checkpoint delete request failed: {exc}",
            )
        except RuntimeError:
            return StoreErasureResult(
                store=STORE_CHECKPOINT,
                ok=False,
                error="runtime checkpoint delete authentication failed",
            )
        except (ValueError, TypeError) as exc:
            # 2xx but an empty/non-JSON body (bare 204, or a runtime not yet
            # rolled to the `{"deleted": n}` contract) — `response.json()`
            # raises `json.JSONDecodeError` (a `ValueError`). Degrade to an
            # isolated failed store instead of crashing the whole fan-out.
            return StoreErasureResult(
                store=STORE_CHECKPOINT,
                ok=False,
                error=f"runtime checkpoint delete response was not parseable: {exc}",
            )

    async def _erase_runtime_filesystem(
        self,
        base_url: str,
        session_id: str,
        authorization: str,
    ) -> StoreErasureResult:
        """Purge both conversation filesystem namespaces on the owning runtime."""
        url = f"{base_url.rstrip('/')}/agents/sessions/{session_id}/filesystem"
        try:
            response = await self._deps.get_runtime_http_client().delete(
                url,
                headers={"Authorization": authorization},
                auth=M2MBearerAuth(self._token_provider)
                if self._token_provider is not None
                else httpx.USE_CLIENT_DEFAULT,
            )
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict) or payload.get("purged") is not True:
                return StoreErasureResult(
                    store=STORE_CONVERSATION_FILESYSTEM,
                    ok=False,
                    error=(
                        "runtime conversation filesystem delete response did not "
                        "confirm purge"
                    ),
                )
            return StoreErasureResult(
                store=STORE_CONVERSATION_FILESYSTEM,
                deleted_count=None,
                ok=True,
            )
        except httpx.HTTPStatusError as exc:
            detail = exc.response.text.strip() or str(exc)
            return StoreErasureResult(
                store=STORE_CONVERSATION_FILESYSTEM,
                ok=False,
                error=f"runtime conversation filesystem delete failed: {detail}",
            )
        except httpx.RequestError as exc:
            return StoreErasureResult(
                store=STORE_CONVERSATION_FILESYSTEM,
                ok=False,
                error=(f"runtime conversation filesystem delete request failed: {exc}"),
            )
        except RuntimeError:
            return StoreErasureResult(
                store=STORE_CONVERSATION_FILESYSTEM,
                ok=False,
                error="runtime conversation filesystem delete authentication failed",
            )
        except (ValueError, TypeError) as exc:
            return StoreErasureResult(
                store=STORE_CONVERSATION_FILESYSTEM,
                ok=False,
                error=(
                    "runtime conversation filesystem delete response was not "
                    f"parseable: {exc}"
                ),
            )

    async def _erase_workspace_exports(self, session_id: str) -> StoreErasureResult:
        """Knowledge Flow resolves the fenced session's scope from persisted metadata."""
        try:
            if not re.fullmatch(OFFICE_SESSION_PATTERN, session_id):
                raise ValueError("Invalid export directory")
            bearer = self._deps.get_service_bearer
            if bearer is None:
                raise RuntimeError("Missing workload credential")
            base = self._deps.configuration.platform.knowledge_flow_base_url.rstrip("/")
            response = await self._deps.get_runtime_http_client().delete(
                f"{base}/internal/conversation-fork/office/{session_id}",
                headers={"Authorization": await bearer()},
            )
            if response.status_code != 204:
                raise RuntimeError("Export erasure not confirmed")
        except Exception as exc:
            return StoreErasureResult(
                store=STORE_EXPORTS,
                ok=False,
                error=f"Workspace export erasure failed ({type(exc).__name__})",
            )
        return StoreErasureResult(store=STORE_EXPORTS, ok=True)

    async def _erase_runtime_history(
        self,
        base_url: str,
        session_id: str,
        authorization: str,
    ) -> StoreErasureResult:
        """DELETE the session transcript on its runtime.

        Reads `{"deleted": n}` into the receipt. The runtime returns
        `{"deleted": 0}` for an already-gone or non-owned session (no error),
        so a second erase is a clean, idempotent no-op.
        """
        url = f"{base_url.rstrip('/')}/agents/sessions/{session_id}"
        try:
            response = await self._deps.get_runtime_http_client().delete(
                url,
                headers={"Authorization": authorization},
                auth=M2MBearerAuth(self._token_provider)
                if self._token_provider is not None
                else httpx.USE_CLIENT_DEFAULT,
            )
            response.raise_for_status()
            deleted = int(response.json().get("deleted", 0))
            return StoreErasureResult(
                store=STORE_HISTORY, deleted_count=deleted, ok=True
            )
        except httpx.HTTPStatusError as exc:
            detail = exc.response.text.strip() or str(exc)
            return StoreErasureResult(
                store=STORE_HISTORY,
                ok=False,
                error=f"runtime history delete failed: {detail}",
            )
        except httpx.RequestError as exc:
            return StoreErasureResult(
                store=STORE_HISTORY,
                ok=False,
                error=f"runtime history delete request failed: {exc}",
            )
        except RuntimeError:
            return StoreErasureResult(
                store=STORE_HISTORY,
                ok=False,
                error="runtime history delete authentication failed",
            )
        except (ValueError, TypeError) as exc:
            # 2xx but an empty/non-JSON body (bare 204, or a runtime not yet
            # rolled to the `{"deleted": n}` contract) — `response.json()`
            # raises `json.JSONDecodeError` (a `ValueError`). Degrade to an
            # isolated failed store instead of crashing the whole fan-out.
            return StoreErasureResult(
                store=STORE_HISTORY,
                ok=False,
                error=f"runtime history delete response was not parseable: {exc}",
            )
