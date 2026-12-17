# Copyright Thales 2026
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy at http://www.apache.org/licenses/LICENSE-2.0
# Unless required by applicable law or agreed to in writing, software distributed
# under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR
# CONDITIONS OF ANY KIND, either express or implied.

"""Run a fresh managed chat using the same public APIs as ManagedChatPage."""

from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import time
from collections import Counter
from collections.abc import Iterator
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from urllib.parse import quote, unquote, urlsplit
from uuid import uuid4

import httpx

Json = dict[str, Any]


def _events(response: httpx.Response) -> Iterator[Json]:
    response.raise_for_status()
    for line in response.iter_lines():
        if line.startswith("data:"):
            data = line[5:].strip()
            if data and data != "[DONE]":
                yield json.loads(data)


def _approval(request: Json) -> bool:
    calls = request.get("pending_calls") or []
    return (
        request.get("stage") == "tool_approval"
        and bool(request.get("interrupt_id"))
        and any(c.get("id") == "proceed" for c in request.get("choices") or [])
        and bool(calls)
        and all(c.get("tool_name") not in (None, "", "ask_user") for c in calls)
    )


def _turn(client, endpoint, payload, timeout):
    """Continue the same execution only for explicit tool approval gates."""
    seen = set()
    previous_batch = previous_activity = None
    repeats = 0
    while True:
        # Distinguish progress between approvals even when every prompt
        # has a fresh interrupt ID. Keep only a digest of tool traffic.
        activity = hashlib.sha256()
        request = None
        terminal = False
        with client.stream(
            "POST", endpoint, json=payload, timeout=timeout, follow_redirects=False
        ) as response:
            for event in _events(response):
                yield event
                kind = event["kind"]
                if seen and kind in {"tool_call", "tool_result"}:
                    keys = (
                        "kind",
                        "tool_name",
                        "arguments",
                        "content",
                        "is_error",
                        "sources",
                        "ui_parts",
                    )
                    values = [event.get(k) for k in keys]
                    activity.update(json.dumps(values, sort_keys=True).encode())
                if kind == "awaiting_human":
                    if request is not None:
                        terminal = True  # Never decide a mixed batch of prompts.
                    request = event.get("request") or {}
                elif kind in {
                    "execution_error",
                    "execution_interrupted",
                    "node_error",
                    "error",
                    "final",
                }:
                    terminal = True
        if terminal or not request or not _approval(request):
            return
        interrupt = request["interrupt_id"]
        identity = (interrupt, request.get("occurrence_id"))
        if identity in seen:
            raise RuntimeError("Tool approval already submitted for this interrupt")
        batch = [
            (c["tool_name"], c.get("args_preview")) for c in request["pending_calls"]
        ]
        digest = activity.digest()
        if previous_batch != batch:
            repeats = 0
        else:
            repeats = repeats + 1 if previous_activity == digest else 1
        previous_batch, previous_activity = batch, digest
        # Each resume gets a fresh recursion budget. Keep Deep's 9,999
        # step ceiling across requests even if every batch differs.
        if repeats >= 100 or len(seen) >= 9_999:
            yield {
                "kind": "eval_approval_stop",
                "reason": "model_loop" if repeats >= 100 else "approval_limit",
            }
            return
        seen.add(identity)
        payload = {
            k: v for k, v in payload.items() if k not in {"input", "occurrence_id"}
        }
        payload.update(
            interrupt_id=interrupt,
            resume_payload={"answer": "proceed", "choice_id": "proceed"},
        )
        if request.get("occurrence_id"):
            payload["occurrence_id"] = request["occurrence_id"]
        yield {"kind": "eval_tool_approval", "interrupt_id": interrupt}


def _preview(result: Json) -> str:
    # The English UI adds a display warning to the persisted preview. Only
    # names and document IDs enter attachments_markdown for non-image files.
    labels = (
        Path(__file__).resolve().parents[3]
        / "apps/frontend/src/locales/en/translation.json"
    )
    chat = json.loads(labels.read_text())["chatbot"]
    summary = result["summary_md"] or chat["sessionAttachments"]["noSummary"]
    if result.get("truncated") and not result.get("tabular_available"):
        warning = chat["attachments"]["documentTruncated"].replace(
            "{{agentsNicknameSingular}}", "Agent"
        )
    elif result.get("summary_truncated") or result.get("truncated"):
        warning = chat["attachments"]["previewTruncated"]
    else:
        return summary
    return f"> {warning}\n\n{summary}"


def _context(
    team: str,
    libraries: list[str],
    files: list[Json],
    prep: Json,
    model: Json,
    profile: str | None,
) -> Json:
    # Mirror runtimeContextBuilder, useChatAttachments, useComposerSettings and
    # mergePreparation. Keep the user's prompt separate from attachment metadata.
    controls = {c["widget"]: c.get("params") or {} for c in prep["chat_controls"]}
    scope = controls.get("document_scope", {})
    if files and "attach_files" not in controls:
        raise ValueError("This instance does not offer chat attachments")
    bound = scope.get("bound_library_ids")
    if libraries and not (scope.get("libraries") or bound):
        raise ValueError("This instance does not offer the library picker")
    if bound and libraries and set(bound) != set(libraries):
        raise ValueError(
            "The instance's bound libraries differ from the evaluation scope"
        )
    ctx: Json = {
        "team_id": team,
        "language": "en",
        "auto_title": True,
        "selected_document_libraries_ids": bound or libraries or None,
        "selected_document_uids": None,
        "search_policy": controls.get("search_policy", {}).get("default", "hybrid"),
        "search_rag_scope": controls.get("rag_scope", {}).get("default", "hybrid"),
        "attachments": [
            {key: f[key] for key in ("attachment_id", "name", "mime")} for f in files
        ],
    }
    for key in (
        "context_prompt_text",
        "chat_default_profile_id",
        "reasoning_enabled_model_ids",
    ):
        if prep.get(key) is not None:
            ctx[key] = prep[key]
    if profile:
        ctx["chat_profile_id"] = profile
    if "ask_user_toggle" in controls:
        ctx["ask_user"] = controls["ask_user_toggle"].get("default", True)
    if "reasoning_toggle" in controls and model.get("reasoning_enabled"):
        ctx["reasoning"] = model.get("reasoning_default_on", False)
    if files:
        ctx["attachments_markdown"] = "\n".join(
            [
                "## Attached files for this conversation",
                *(
                    f"- {f['name']} [{f['document_uid']}]: conversation document"
                    for f in files
                ),
            ]
        )
    return ctx


def _artifact(
    part: Json, team: str, instance: str, session: str
) -> tuple[str, Json] | None:
    # Never follow model-supplied URLs with the user's bearer. Reconstruct only
    # the known KF route inside this instance and session.
    href = (
        part.get("xlsx_download_url")
        or part.get("pptx_download_url")
        or part.get("href")
    )
    if not href or "/fs/download/" not in href:
        return None
    key = unquote(href.split("/fs/download/", 1)[1])
    pieces = key.split("/")
    if (
        len(pieces) < 9
        or pieces[:5] != ["teams", team, "agents", instance, "users"]
        or session not in pieces[6:-1]
        or any(p in {"", ".", ".."} or "\\" in p for p in pieces)
    ):
        return None
    name = part.get("file_name") or pieces[-1]
    return quote(key), {
        "file_name": name,
        "workbook_id": part.get("workbook_id"),
        "version": part.get("version"),
    }


def _tool_status(event: Json) -> str:
    # Some tools return ordinary text or JSON for rejected operations. Keep
    # these signals distinct from the runtime's flag and from task success.
    if event.get("is_error"):
        return "error"
    text = (event.get("content") or "").strip()
    if text.lower().startswith(
        ("error:", "no file was written", "tool execution failed")
    ):
        return "suspected_error"
    if text.startswith("{"):
        try:
            data = json.loads(text)
        except ValueError:
            return "returned"
        if (
            data.get("error")
            or data.get("ok") is False
            or data.get("success") is False
            or data.get("status") in ("error", "failed", "failure")
        ):
            return "suspected_error"
    return "returned"


def summarize(
    events: Iterator[Json], team: str, instance: str, session: str
) -> tuple[Json, dict[str, Json]]:
    """Summarize parent SSE in arrival order. Can also replay saved events.jsonl."""
    calls: dict[str, Json] = {}
    pending: set[str] = set()
    peak = 0
    links: dict[str, Json] = {}
    final = None
    pause = None
    approved_usage = Counter()
    approvals = 0
    error = None
    failure_category = None
    for event in events:
        kind = event["kind"]
        if kind in {"tool_call", "tool_result"}:
            key = event["call_id"]
            call = calls.setdefault(
                key,
                {"call_id": key, "name": event.get("tool_name"), "status": "pending"},
            )
            if kind == "tool_call" and call["name"] == "task":
                pending.add(key)
                peak = max(peak, len(pending))
            elif kind == "tool_result":
                pending.discard(key)
                call.update(
                    status=_tool_status(event),
                    latency_ms=event.get("latency_ms"),
                    source_count=len(event.get("sources") or []),
                )
        elif kind in {"execution_error", "node_error", "error"}:
            error = kind
            failure_category = event.get("trace_failure_category") or failure_category
        elif kind in {"awaiting_human", "execution_interrupted"}:
            pause = pause or event
        elif kind == "eval_approval_stop" and pause:
            failure_category = event["reason"]
            pause = {**pause, "kind": failure_category}
        elif kind == "eval_tool_approval" and pause:
            approvals += 1
            approved_usage.update(pause.get("token_usage") or {})
            pause = None
        elif kind == "final":
            final = event
        for part in event.get("ui_parts") or []:
            artifact = _artifact(part, team, instance, session)
            if artifact:
                key, metadata = artifact
                if key not in links or metadata["workbook_id"]:
                    links[key] = metadata
    if not pause and not error and final is None:
        raise RuntimeError(
            "Managed chat ended without a final event, inspect events.jsonl"
        )
    final = final or pause or {}
    if final.get("finish_reason") == "error":
        error = error or "final_error"
    tools = [c["name"] for c in calls.values()]
    usage = final.get("token_usage")
    if approved_usage:
        approved_usage.update(usage or {})
        usage = dict(approved_usage)
    return {
        "status": "execution_error"
        if error
        else pause["kind"]
        if pause
        else "completed",
        "error_kind": error,
        "failure_category": failure_category,
        "session_id": session,
        "answer": final.get("content") or "",
        "tools": tools,
        "tool_calls": list(calls.values()),
        "tool_errors": [c["name"] for c in calls.values() if c["status"] == "error"],
        "suspected_tool_errors": [
            c["name"] for c in calls.values() if c["status"] == "suspected_error"
        ],
        "delegations": tools.count("task"),
        "peak_pending_delegations": peak,
        "usage": usage,
        "tool_approvals": approvals,
        "model_name": final.get("model_name"),
        "finish_reason": final.get("finish_reason"),
    }, links


class FredSession:
    """The caller owns an authenticated, refreshing httpx client and the evaluation team."""

    def __init__(
        self, client: httpx.Client, control_url: str, knowledge_url: str, pod_url: str
    ):
        self.client = client
        self.control = control_url.rstrip("/")
        self.knowledge = knowledge_url.rstrip("/")
        self.pod = pod_url.rstrip("/")

    def index(
        self, team_id: str, files: list[Path], *, library_id: str | None = None
    ) -> list[str]:
        """Upload new files to an isolated library. On resume pass only the remaining files."""
        if not files:
            return []
        tag = (
            library_id
            or (
                self.client.post(
                    f"{self.knowledge}/tags",
                    json={
                        "team_id": team_id,
                        "type": "document",
                        "name": f"evaluation-{uuid4().hex}",
                    },
                )
                .raise_for_status()
                .json()["id"]
            )
        )
        for path in files:
            with path.open("rb") as stream:
                response = self.client.post(
                    f"{self.knowledge}/upload-process-documents",
                    files={"files": (path.name, stream)},
                    data={"metadata_json": json.dumps({"tags": [tag]})},
                    timeout=300,
                ).raise_for_status()
            events = [
                json.loads(line) for line in response.text.splitlines() if line.strip()
            ]
            ids = {e["document_uid"] for e in events if e.get("document_uid")}
            if (
                len(ids) != 1
                or events[-1].get("step") != "done"
                or events[-1].get("status") != "success"
                or any(
                    e.get("status") in {"ignored", "conflict", "failed", "error"}
                    for e in events
                )
            ):
                raise RuntimeError(
                    f"Incomplete Knowledge Flow upload of {path.name} in library {tag}"
                )
            uid = ids.pop()
            pending = {e["task_id"] for e in events if e.get("task_id")}
            self.wait_indexed(team_id, tag, uid, path.stem, pending)
        return [tag]

    def wait_indexed(
        self,
        team_id: str,
        tag: str,
        uid: str,
        question: str,
        tasks: set[str] | None = None,
    ) -> None:
        # KF unions library and document selectors. Search only the requested
        # document and verify its library membership on the returned hit.
        pending = set(tasks or ())
        deadline = time.monotonic() + 1800
        while True:
            for task in list(pending):
                state = (
                    self.client.get(f"{self.knowledge}/tasks/{task}")
                    .raise_for_status()
                    .json()["state"]
                )
                if state == "succeeded":
                    pending.remove(task)
                elif state in {"failed", "cancelled", "canceled"}:
                    raise RuntimeError(
                        f"Knowledge Flow ingestion {task} {state} for {uid}"
                    )
            if not pending:
                hits = (
                    self.client.post(
                        f"{self.knowledge}/vector/search",
                        json={
                            "question": question,
                            "top_k": 1,
                            "rerank": False,
                            "search_policy": "semantic",
                            "owner_filter": "team",
                            "team_id": team_id,
                            "document_uids": [uid],
                            "include_session_scope": False,
                            "include_corpus_scope": True,
                        },
                        timeout=90,
                    )
                    .raise_for_status()
                    .json()
                )
                if any(hit["uid"] == uid and tag in hit["tag_ids"] for hit in hits):
                    break
            if time.monotonic() >= deadline:
                raise TimeoutError(
                    f"Document {uid} in library {tag} not searchable, pending tasks {sorted(pending)}"
                )
            time.sleep(2)

    def _attach(self, sessions: str, session: str, path: Path) -> Json:
        mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if mime.startswith("image/") or path.name.splitlines() != [path.name]:
            raise ValueError(
                "This adapter supports single-line document filenames and no inline images"
            )
        with path.open("rb") as stream:
            result = (
                self.client.post(
                    f"{self.knowledge}/fast/ingest",
                    files={"file": (path.name, stream, mime)},
                    data={
                        "session_id": session,
                        "scope": "session",
                        "options_json": json.dumps({"include_summary": True}),
                    },
                    timeout=300,
                )
                .raise_for_status()
                .json()
            )
        row = (
            self.client.post(
                f"{sessions}/{session}/attachments",
                json={
                    "attachment_id": str(uuid4()),
                    "name": path.name,
                    "mime": mime,
                    "size_bytes": path.stat().st_size,
                    "summary_md": _preview(result),
                    "document_uid": result["document_uid"],
                },
            )
            .raise_for_status()
            .json()
        )
        return {
            **row,
            **{
                k: result.get(k)
                for k in (
                    "truncated",
                    "summary_truncated",
                    "tabular_available",
                    "chunks",
                )
            },
        }

    def _editor_documents(self, outputs: Path, session: str) -> list[str]:
        # Read final published versions, including imports from the Deep workspace.
        url = f"{self.pod}/capabilities/writable_document/sessions/{quote(session, safe='')}/documents"
        documents = self.client.get(url).raise_for_status().json()
        names = []
        for i, document in enumerate(documents):
            if document["session_id"] != session:
                raise ValueError("Unexpected editor session")
            name = f"editor-{i}.md"
            (outputs / name).write_text(document["content_md"])
            names.append(name)
        return names

    def _download(
        self, outputs: Path, links: dict[str, Json], session: str, word: bool
    ) -> tuple[list[str], list[Json]]:
        urls = {
            f"{self.knowledge}/fs/download/{key}": info for key, info in links.items()
        }
        word_url = (
            f"{self.pod}/capabilities/word_template/sessions/{session}/document.docx"
        )
        if word:
            urls[word_url] = {"file_name": "document.docx"}
        saved: dict[str, Json] = {}
        errors: list[Json] = []
        for number, (url, info) in enumerate(urls.items()):
            name = info["file_name"]
            try:
                if (
                    not isinstance(name, str)
                    or name != Path(name).name
                    or name in {"", ".", ".."}
                    or "\\" in name
                ):
                    raise ValueError("Invalid output filename")
                with self.client.stream(
                    "GET", url, timeout=180, follow_redirects=False
                ) as response:
                    if url == word_url and response.status_code == 404:
                        response.read()
                        if (
                            response.json().get("detail")
                            == f"No Word document for session {session}."
                        ):
                            continue
                    response.raise_for_status()
                    # Keep the supplied filename. A distinct download is not
                    # evidence of a revision, even when the names coincide.
                    dest = outputs / f"{number:03}" / name
                    dest.parent.mkdir()
                    with TemporaryDirectory(dir=outputs.parent) as temp:
                        partial = Path(temp) / "download"
                        with partial.open("xb") as out:
                            for chunk in response.iter_bytes():
                                out.write(chunk)
                        partial.replace(dest)
                    saved[str(dest.relative_to(outputs))] = info
            except (httpx.HTTPError, OSError, ValueError, RuntimeError) as exc:
                failure: Json = {"file_name": name, "error": type(exc).__name__}
                if isinstance(exc, httpx.HTTPStatusError):
                    failure["http_status"] = exc.response.status_code
                errors.append(failure)
        (outputs / "artifacts.json").write_text(json.dumps(saved, indent=2))
        return list(saved), errors

    def resolve_model(
        self, team_id: str, instance_id: str, chat_profile_id: str | None
    ) -> tuple[Json, Json]:
        team = f"{self.control}/teams/{team_id}"
        model = (
            self.client.get(
                f"{team}/routing-policy/effective-chat-model",
                params={"agent_instance_id": instance_id},
            )
            .raise_for_status()
            .json()
        )
        selected = next(
            (
                m
                for m in model.get("selectable_models", [])
                if (
                    m["profile_id"] == chat_profile_id
                    if chat_profile_id
                    else m["capability_id"] == model.get("capability_id")
                )
            ),
            None,
        )
        if chat_profile_id and (not selected or model.get("choice_locked")):
            raise ValueError(
                f"Profile {chat_profile_id} is unavailable in the UI model selector"
            )
        selected = selected or model
        return model, selected

    def run(
        self,
        team_id: str,
        instance_id: str,
        prompt: str,
        attachments: list[Path],
        directory: Path,
        *,
        library_ids: list[str] | None = None,
        chat_profile_id: str | None = None,
        trace_eval: bool = False,
    ) -> Json:
        model, selected = self.resolve_model(team_id, instance_id, chat_profile_id)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        outputs = directory / "outputs"
        outputs.mkdir(mode=0o700)
        session = str(uuid4())
        team = f"{self.control}/teams/{team_id}"
        sessions = f"{team}/sessions"
        self.client.post(
            sessions,
            json={
                "session_id": session,
                "agent_instance_id": instance_id,
                "title": "New conversation" if attachments else prompt.strip()[:120],
            },
        ).raise_for_status()
        (directory / "session.json").write_text(
            json.dumps(
                {
                    "session_id": session,
                    "team_id": team_id,
                    "agent_instance_id": instance_id,
                }
            )
        )
        files = [self._attach(sessions, session, path) for path in attachments]
        prep = (
            self.client.post(
                f"{team}/agent-instances/{instance_id}/prepare-execution",
                params={"session_id": session},
            )
            .raise_for_status()
            .json()
        )
        endpoint = f"{self.pod}/agents/execute/stream"
        if (
            prep["team_id"] != team_id
            or prep["agent_instance_id"] != instance_id
            or prep["execute_stream_url"] != urlsplit(endpoint).path
        ):
            raise ValueError(
                "Prepared execution does not match the configured team, instance and pod"
            )
        payload: Json = {
            "agent_instance_id": instance_id,
            "input": prompt.strip(),
            "session_id": session,
            "runtime_context": _context(
                team_id, library_ids or [], files, prep, selected, chat_profile_id
            ),
        }
        if trace_eval:
            # One fresh session per attempt. The pod hashes this seed for Langfuse.
            payload["runtime_context"]["trace_id"] = session
        scope = next(
            (c for c in prep["chat_controls"] if c["widget"] == "document_scope"),
            None,
        )
        if scope and scope["capability_id"] == "document_access":
            payload["turn_options"] = {
                "document_access": {
                    "library_tag_ids": library_ids or [],
                    "document_uids": [],
                }
            }
        (directory / "request.json").write_text(json.dumps(payload, indent=2))
        (directory / "preparation.json").write_text(
            json.dumps(
                {"preparation": prep, "attachments": files, "model": model}, indent=2
            )
        )
        started = time.monotonic()
        trace_path = directory / "events.jsonl"
        # A throttled provider can leave the event stream quiet for a long time.
        wait_for_capacity = os.getenv("FRED_EVAL_MODE", "").lower() == "true"
        timeout = httpx.Timeout(900, read=None if wait_for_capacity else 900)
        with trace_path.open("x") as trace:
            for event in _turn(self.client, endpoint, payload, timeout):
                print(json.dumps(event), file=trace, flush=True)
        elapsed = time.monotonic() - started
        with trace_path.open() as trace:
            result, links = summarize(
                map(json.loads, trace), team_id, instance_id, session
            )
        (directory / "answer.md").write_text(result["answer"])
        result.update(
            latency_s=round(elapsed, 3),
            selected_model=selected,
            turn_status=result["status"],
        )
        record = directory / "result.json"
        record.write_text(json.dumps({**result, "status": "collecting"}, indent=2))
        artifacts, failures = self._download(
            outputs,
            links,
            session,
            "word_template" in prep.get("capability_base_urls", {}),
        )
        if "writable_document" in prep.get("capability_base_urls", {}):
            try:
                artifacts.extend(self._editor_documents(outputs, session))
            except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
                failures.append(dict(file_name="editor", error=type(exc).__name__))
        result.update(artifacts=artifacts, collection_errors=failures)
        if failures:
            result["status"] = "collection_error"
        record.write_text(json.dumps(result, indent=2))
        return result
