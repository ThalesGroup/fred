# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Typed resource references in a retained fork; never traverse arbitrary payloads."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID

from langchain_core.messages import BaseMessage, ToolMessage
from pydantic import BaseModel


@dataclass(frozen=True)
class ForkFileReference:
    source_document_id: str
    source_content_id: str | None
    representation: Literal["content", "preview"] = "content"
    parent_exchange_id: str | None = None


@dataclass(frozen=True)
class ForkFileMapping:
    reference: ForkFileReference
    status: Literal["copied", "unavailable"]
    target_document_id: str | None = None
    target_content_id: str | None = None
    source_primary_content_id: str | None = None
    target_primary_content_id: str | None = None
    target_primary_document_id: str | None = None

    def __post_init__(self):
        for value in (
            self.source_primary_content_id,
            self.target_primary_content_id,
            self.target_primary_document_id,
        ):
            if value is not None and str(UUID(value)) != value:
                raise ValueError("fork_resource_parent_invalid")
        if self.status == "copied":
            if (
                self.reference.source_content_id is None
                and self.source_primary_content_id is None
            ):
                raise ValueError("fork_resource_version_missing")
            for value in (self.target_document_id, self.target_content_id):
                if value is None or str(UUID(value)) != value:
                    raise ValueError("fork_resource_target_invalid")
            if self.target_document_id == self.reference.source_document_id:
                raise ValueError("fork_resource_not_independent")
        elif (
            self.status != "unavailable"
            or self.target_document_id
            or self.target_content_id
        ):
            raise ValueError("fork_resource_mapping_invalid")


@dataclass
class ForkResourcePlan:
    attachments_complete: bool = True
    files: set[ForkFileReference] = field(default_factory=set)
    writable_documents: dict[str, dict[str, Any]] = field(default_factory=dict)
    capabilities: dict[str, dict[str, Any]] = field(default_factory=dict)
    delegations: dict[str, dict[str, Any]] = field(default_factory=dict)

    def finalize(self):
        # A citation has no version of its own. It may use the sole retained
        # exact version of that document; multiple versions remain ambiguous.
        counts: dict[tuple[str, str], int] = {}
        for ref in self.files:
            if ref.source_content_id is not None:
                key = (ref.source_document_id, ref.representation)
                counts[key] = counts.get(key, 0) + 1
        self.files = {
            ref
            for ref in self.files
            if ref.source_content_id is not None
            or counts.get((ref.source_document_id, ref.representation)) != 1
        }

    def digest(self, mappings: tuple[ForkFileMapping, ...]) -> str:
        ordered = sorted(
            (asdict(item) for item in mappings),
            key=lambda x: json.dumps(x, sort_keys=True),
        )
        payload = {
            "mappings": ordered,
            "writable_documents": self.writable_documents,
            "attachments_complete": self.attachments_complete,
            "capabilities": self.capabilities,
            "delegations": self.delegations,
        }
        return hashlib.sha256(
            json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()


def _get(value: Any, key: str, default=None) -> Any:
    return (
        value.get(key, default)
        if isinstance(value, dict)
        else getattr(value, key, default)
    )


def _replace(value: Any, **updates):
    if isinstance(value, BaseModel):
        return value.model_copy(update=updates)
    return {**value, **updates}


class ForkResources:
    """One bounded scan or rewrite of known history/checkpoint slots.

    Ownership is recognized only in canonical conversation URLs. CP must still
    authorize and copy each planned file; recognizing a URL grants no authority.
    """

    def __init__(
        self,
        source: str,
        target: str,
        space: str,
        mappings: tuple[ForkFileMapping, ...] | None = None,
        parent_exchange_id: str | None = None,
    ):
        self.source, self.target, self.space = source, target, space
        self.parent_exchange_id = parent_exchange_id
        self.file_mappings = mappings
        self.links: dict[str, str | None] = {}
        self.prefix = f"/spaces/{space}/sessions/{source}/files/"
        self.attachment_prefix = f"/spaces/{space}/sessions/{source}/attachments/"
        self.target_prefix = f"/spaces/{space}/sessions/{target}/files/"
        self.plan = ForkResourcePlan()
        self.mappings = (
            None if mappings is None else {item.reference: item for item in mappings}
        )
        self.by_document: dict[tuple[str, str], list[ForkFileMapping]] = {}
        for item in mappings or ():
            self.by_document.setdefault(
                (item.reference.source_document_id, item.reference.representation), []
            ).append(item)
        for mapping in mappings or ():
            if (
                mapping.status == "copied"
                and mapping.reference.source_content_id is None
            ):
                if not any(
                    preview.reference.source_content_id is not None
                    and preview.source_primary_content_id
                    == mapping.source_primary_content_id
                    and (
                        preview.target_primary_document_id or preview.target_document_id
                    )
                    == mapping.target_document_id
                    and preview.target_primary_content_id == mapping.target_content_id
                    for preview in self.by_document.get(
                        (mapping.reference.source_document_id, "preview"), []
                    )
                ):
                    raise ValueError("fork_resource_version_missing")
        if mappings is not None and len(self.mappings or {}) != len(mappings):
            raise ValueError("fork_resource_duplicate_mapping")

    def _reference(self, url: str | None, document: str | None, content: str | None):
        if not url:
            return None
        path = urlsplit(url).path.replace(self.attachment_prefix, self.prefix, 1)
        # Deployments may prefix the API path. Only an exact route suffix counts.
        start = path.find(self.prefix)
        if start < 0:
            if document and path.endswith("/documents/" + document):
                matches = [
                    item.reference
                    for item in self.by_document.get((document, "content"), [])
                    if content is None or item.reference.source_content_id == content
                ]
                if len(matches) == 1:
                    return matches[0]
            return None
        tail = path[start + len(self.prefix) :].split("/")
        if len(tail) != 2 or tail[1] not in {"content", "preview"}:
            return None
        try:
            identifier = str(UUID(tail[0]))
        except ValueError:
            return None
        if identifier != tail[0] or (document and document != identifier):
            raise ValueError("fork_resource_reference_mismatch")
        reference = ForkFileReference(
            identifier,
            content,
            "preview" if tail[1] == "preview" else "content",
            self.parent_exchange_id,
        )
        if (
            content is None
            and self.mappings is not None
            and reference not in self.mappings
        ):
            exact = [
                item.reference
                for item in self.by_document.get(
                    (identifier, reference.representation), []
                )
                if item.reference.source_content_id is not None
            ]
            if len(exact) == 1:
                reference = exact[0]
        self.plan.files.add(reference)
        if self.mappings is not None and reference not in self.mappings:
            raise ValueError("fork_resource_mapping_missing")
        return reference

    def _url(self, url: str | None, mapping: ForkFileMapping) -> str | None:
        if url is None:
            return None
        parsed = urlsplit(url)
        path = parsed.path.replace(
            self.attachment_prefix + mapping.reference.source_document_id + "/",
            self.attachment_prefix.replace(
                f"/sessions/{self.source}/", f"/sessions/{self.target}/"
            )
            + str(mapping.target_document_id)
            + "/",
            1,
        ).replace(
            self.prefix + mapping.reference.source_document_id + "/",
            self.target_prefix + str(mapping.target_document_id) + "/",
            1,
        )
        old_view = "/documents/" + mapping.reference.source_document_id
        if path.endswith(old_view):
            path = (
                path[: -len(old_view)] + "/documents/" + str(mapping.target_document_id)
            )
        destination = urlunsplit(parsed._replace(path=path, fragment=""))
        self.links[url] = (
            destination
            if url not in self.links or self.links[url] == destination
            else None
        )
        return destination

    def part(self, value: Any) -> Any:
        kind = _get(value, "type")
        if kind == "writable_document":
            # History is visited in rank order, after checkpoints: its latest
            # retained card is authoritative, never today's mutable source store.
            snapshot = (
                value.model_dump(mode="json")
                if isinstance(value, BaseModel)
                else dict(value)
            )
            previous = self.plan.writable_documents.get(snapshot["document_id"])
            if previous is None or datetime.fromisoformat(
                snapshot["updated_at"]
            ) >= datetime.fromisoformat(previous["updated_at"]):
                self.plan.writable_documents[snapshot["document_id"]] = snapshot
            return value
        if kind == "link":
            document, content = _get(value, "document_uid"), _get(value, "content_id")
            urls = ("href",)
        elif kind == "spreadsheet_preview":
            document, content = _get(value, "document_id"), _get(value, "content_id")
            urls = ("xlsx_download_url", "preview_url")
        elif kind == "ppt_preview":
            document = _get(value, "preview_id")
            content = _get(value, "content_id")
            urls = ("pptx_download_url", "pdf_download_url")
        else:
            return value
        updates = {}
        references = []
        for name in urls:
            version = content
            if kind == "spreadsheet_preview" and name == "preview_url":
                version = _get(value, "preview_content_id")
            if kind == "ppt_preview" and name == "pdf_download_url":
                version = _get(value, "version")
                try:
                    version = str(UUID(version))
                except (ValueError, TypeError):
                    version = None
            references.append(
                (name, self._reference(_get(value, name), document, version))
            )
        for name, reference in references:
            url = _get(value, name)
            if reference is None or self.mappings is None:
                continue
            mapping = self.mappings[reference]
            if mapping.status == "unavailable":
                if url is not None:
                    self.links[url] = None
                # Preserve the label, but leave no actionable source-session ID.
                from fred_sdk.contracts.context import LinkKind, LinkPart

                primary = (
                    self.mappings.get(references[0][1]) if references[0][1] else None
                )
                has_primary = primary is not None and primary.status == "copied"
                unavailable = LinkPart(
                    title=_get(value, "title") or _get(value, "file_name"),
                    kind=LinkKind.download,
                    href=self._url(_get(value, urls[0]), primary)
                    if primary is not None and has_primary
                    else None,
                    document_uid=primary.target_document_id
                    if primary is not None and has_primary
                    else None,
                    content_id=primary.target_content_id
                    if primary is not None and has_primary
                    else None,
                    file_name=_get(value, "file_name"),
                )
                return (
                    unavailable.model_dump(mode="json")
                    if isinstance(value, dict)
                    else unavailable
                )
            updates[name] = self._url(url, mapping)
            if kind == "link":
                updates.update(
                    document_uid=mapping.target_document_id,
                    content_id=mapping.target_content_id,
                )
            elif kind == "spreadsheet_preview":
                if name == "xlsx_download_url":
                    updates.update(
                        document_id=mapping.target_document_id,
                        content_id=mapping.target_content_id,
                        preview_id=mapping.target_document_id,
                    )
                else:
                    updates["preview_content_id"] = mapping.target_content_id
            elif kind == "ppt_preview":
                updates["preview_id"] = mapping.target_document_id
                updates["content_id" if name == "pptx_download_url" else "version"] = (
                    mapping.target_content_id
                )
        return _replace(value, **updates) if updates else value

    def delegation(self, snapshot, exchange_id):
        messages = []
        aliases = {}
        for message in snapshot["messages"]:
            owner = message["session_id"]
            resources = ForkResources(
                owner,
                self.target,
                self.space,
                self.file_mappings,
                exchange_id if owner != self.source else None,
            )
            parts = [resources.part(part) for part in message["parts"]]
            metadata = resources.metadata(message.get("metadata"))
            # Archives never restore capability state or support-error correlations.
            metadata = dict(metadata or {})
            for key in ("support_error_ref", "trace_failure_category", "fork_settings"):
                metadata.pop(key, None)
            metadata["forkable"] = False
            previous = snapshot.get("links", {}).get(str(message["rank"]), {})
            aliases[str(message["rank"])] = {
                **resources.links,
                **{
                    old: resources.links.get(current, current)
                    for old, current in previous.items()
                },
            }
            self.plan.files.update(resources.plan.files)
            self.plan.attachments_complete &= resources.plan.attachments_complete
            messages.append(
                {
                    **message,
                    "session_id": self.target,
                    "parts": parts,
                    "metadata": metadata,
                }
            )
        return {**snapshot, "messages": messages, "links": aliases}

    def sources(self, values):
        result = []
        for value in values:
            uid = _get(value, "uid")
            matches = self.by_document.get((uid, "content"), [])
            updates = {}
            for key in ("preview_url", "preview_at_url", "citation_url"):
                self._reference(_get(value, key), uid, None)
            if matches:
                mapping = matches[0]
                unavailable = len(matches) != 1 or mapping.status == "unavailable"
                updates["unavailable"] = unavailable
                updates.update(viewer_fragment=None, slide_image_uri=None)
                if not unavailable:
                    updates["uid"] = mapping.target_document_id
                for key in ("preview_url", "preview_at_url", "citation_url"):
                    mapped = (
                        None if unavailable else self._url(_get(value, key), mapping)
                    )
                    if unavailable and _get(value, key):
                        self.links[_get(value, key)] = None
                    updates[key] = (
                        urlunsplit(urlsplit(mapped)._replace(fragment=""))
                        if mapped
                        else None
                    )
                repo_url = _get(value, "repo_url")
                if repo_url and (
                    self.prefix in repo_url
                    or self.attachment_prefix in repo_url
                    or urlsplit(repo_url).path.endswith("/documents/" + uid)
                ):
                    updates["repo_url"] = None
            result.append(_replace(value, **updates) if updates else value)
        return tuple(result) if isinstance(values, tuple) else result

    def image_reference(self, value):
        document, content = _get(value, "document_id"), _get(value, "content_id")
        if document is None or content is None:
            # Unavailable references remain labels, including on repeated forks.
            return _replace(value, document_id=None, content_id=None)
        ref = ForkFileReference(
            document, content, parent_exchange_id=self.parent_exchange_id
        )
        self.plan.files.add(ref)
        if self.mappings is None:
            return value
        mapping = self.mappings.get(ref)
        if mapping is None:
            raise ValueError("fork_resource_mapping_missing")
        return _replace(
            value,
            document_id=mapping.target_document_id,
            content_id=mapping.target_content_id,
        )

    def attachments(self, values):
        if values is None:
            self.plan.attachments_complete = False
            return None
        result = []
        for value in values:
            mapped = self.image_reference(value)
            if _get(mapped, "document_id") is not None:
                result.append(mapped)
        return result

    def metadata(self, value):
        if not value:
            return value
        updates = {}
        extras = _get(value, "extras")
        if extras:
            extra_updates = {}
            if _get(extras, "attachments"):
                extra_updates["attachments"] = [
                    self.image_reference(item) for item in _get(extras, "attachments")
                ]
            if _get(extras, "image_reference") is not None:
                extra_updates["image_reference"] = self.image_reference(
                    _get(extras, "image_reference")
                )
            if extra_updates:
                updates["extras"] = _replace(extras, **extra_updates)
        if _get(value, "image_reference") is not None:
            updates["image_reference"] = self.image_reference(
                _get(value, "image_reference")
            )
        if _get(value, "ui_parts"):
            parts = _get(value, "ui_parts")
            mapped = [self.part(part) for part in parts]
            updates["ui_parts"] = tuple(mapped) if isinstance(parts, tuple) else mapped
        if _get(value, "sources"):
            updates["sources"] = self.sources(_get(value, "sources"))
        return _replace(value, **updates) if updates else value

    def artifact(self, value):
        from fred_sdk.contracts.context import ToolInvocationResult

        if isinstance(value, ToolInvocationResult) or (
            isinstance(value, dict) and isinstance(value.get("tool_ref"), str)
        ):
            return self.metadata(value)
        return value

    def channel(self, name: str, value):
        if name == "messages":

            def message(item):
                if isinstance(item, ToolMessage):
                    return item.model_copy(
                        update={"artifact": self.artifact(item.artifact)}
                    )
                # Only typed messages carry artifacts. Human/AI contents and tool
                # calls, including dictionaries shaped like cards, stay untouched.
                if isinstance(item, BaseMessage):
                    return item
                return item

            if isinstance(value, (list, tuple)):
                mapped = [message(item) for item in value]
                return tuple(mapped) if isinstance(value, tuple) else mapped
            return message(value)
        if name == "ui_parts" and isinstance(value, (list, tuple)):
            mapped = [self.part(item) for item in value]
            return tuple(mapped) if isinstance(value, tuple) else mapped
        if name == "sources" and isinstance(value, (list, tuple)):
            return self.sources(value)
        from fred_sdk.contracts.context import ToolInvocationResult

        return (
            self.artifact(value) if isinstance(value, ToolInvocationResult) else value
        )
