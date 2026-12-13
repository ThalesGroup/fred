# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import httpx
from fred_core.filesystem.office_files import office_workspace_path
from fred_core.history.history_schema import ChatMessage
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.security.fork_workload import ForkWorkload
from pydantic import TypeAdapter

from fred_runtime.runtime_context import get_runtime_context

_EXPORT_FIELDS = {
    "ppt_preview": {"pptx_download_url", "pdf_download_url"},
    "spreadsheet_preview": {"xlsx_download_url", "preview_url"},
    "link": {"href"},
}
_EXPORT_PATHS = TypeAdapter(dict[str, str])


def _export_fields(part: dict) -> set[str]:
    kind = part.get("type")
    return _EXPORT_FIELDS.get(kind, set()) if isinstance(kind, str) else set()


def office_export_href(
    part: dict, field: str, user_id: str, scope: tuple[str, str]
) -> str | None:
    kind = part.get("type")
    if (
        not isinstance(kind, str)
        or field not in _EXPORT_FIELDS.get(kind, ())
        or (kind == "link" and part.get("kind") != "download")
    ):
        return None
    href = part.get(field)
    if not isinstance(href, str) or not href.startswith("/") or "\\" in href:
        return None
    if not office_workspace_path(href, user_id, *scope):
        return None
    if field == "preview_url" and href.removesuffix(
        ".preview.json"
    ) + ".xlsx" != part.get("xlsx_download_url"):
        return None
    if field == "pdf_download_url" and href.removesuffix(".pdf") + ".pptx" != part.get(
        "pptx_download_url"
    ):
        return None
    return href


def scope_office_links(
    messages: list[ChatMessage],
    prefix: str,
    user_id: str,
    scope: tuple[str, str] | None,
    copies: dict[str, str],
) -> None:
    for message in messages:
        visible = []
        for index, part in enumerate(message.metadata.ui_parts or []):
            kind = part.get("type")
            fields = _export_fields(part)
            rewrites = {
                field: f"{prefix}/office/{message.rank}/{index}/{field}"
                for field in fields
                if scope and office_export_href(part, field, user_id, scope) in copies
            }
            if kind in ("ppt_preview", "spreadsheet_preview") or (
                kind == "link" and part.get("kind") == "download"
            ):
                if rewrites:
                    download = rewrites.get("xlsx_download_url") or rewrites.get(
                        "pptx_download_url"
                    )
                    if download and len(rewrites) == 1:
                        name = part.get("file_name")
                        visible.append(
                            {
                                "type": "link",
                                "kind": "download",
                                "href": download,
                                "file_name": name,
                                "title": name,
                            }
                        )
                    elif download or kind == "link":
                        visible.append(
                            {
                                **{
                                    key: value
                                    for key, value in part.items()
                                    if key not in fields
                                },
                                **rewrites,
                            }
                        )
            else:
                visible.append({**part, **rewrites})
        message.metadata.ui_parts = visible


async def prepare_office_copies(
    history: PostgresHistoryStore,
    source: str,
    target: str,
    owner: str,
    team: str,
    agent: str,
    final_rank: int,
    authorization: str,
    *,
    workload: ForkWorkload,
    history_owner: str | None = None,
) -> str | None:
    history_owner = history_owner or owner
    existing = await history.office_export_paths(target, history_owner)
    if existing is not None:
        return None
    candidates = await history.office_file_parts(target, history_owner, final_rank)
    inherited = await history.office_export_paths(source, history_owner) or {}
    hrefs: dict[str, str] = {}
    workspace = f"teams/{team}/agents/{agent}/users/{owner}/"
    source_namespaces = (
        f"{workspace}outputs/{source}/",
        f"{workspace}spreadsheets/{source}/",
    )
    for part in candidates:
        for field in _export_fields(part):
            href = office_export_href(part, field, owner, (team, agent))
            if href is not None:
                path = office_workspace_path(href, owner, team, agent)
                if href in inherited:
                    hrefs[href] = inherited[href]
                elif path and path.startswith(source_namespaces):
                    hrefs[href] = href
    if not hrefs:
        return None
    if len(hrefs) > 250:
        return "office_copy_limit"
    url = get_runtime_context().get_knowledge_flow_base_url()
    async with httpx.AsyncClient(
        timeout=18, trust_env=not workload.loopback_only
    ) as client:
        response = await client.post(
            f"{url}/internal/conversation-fork/office",
            headers={"Authorization": authorization},
            json={
                "owner": owner,
                "team": team,
                "agent": agent,
                "target": target,
                "hrefs": hrefs,
            },
        )
    if (
        response.status_code == 409
        and response.json().get("detail") == "office_copy_limit"
    ):
        return "office_copy_limit"
    response.raise_for_status()
    target_prefix = f"{workspace}outputs/{target}/office-versions/"
    copies = _EXPORT_PATHS.validate_python(response.json())
    if any(
        name not in hrefs
        or not (office_workspace_path(href, owner, team, agent) or "").startswith(
            target_prefix
        )
        for name, href in copies.items()
    ):
        raise ValueError("invalid_office_copy_receipt")
    await history.save_office_export_paths(target, history_owner, copies)
    return None


async def erase_office_copies(
    session_id: str, authorization: str, *, workload: ForkWorkload
) -> None:
    url = get_runtime_context().get_knowledge_flow_base_url()
    async with httpx.AsyncClient(
        timeout=18, trust_env=not workload.loopback_only
    ) as client:
        response = await client.delete(
            f"{url}/internal/conversation-fork/office/{session_id}",
            headers={"Authorization": authorization},
        )
    response.raise_for_status()
