"""Exercise the managed UI wire contract offline, including both Knowledge Flow paths."""

import json
import sys
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

with patch.object(sys, "path", [str(Path(__file__).resolve().parent), *sys.path]):
    from runner.artifacts import final_files
    from runner.session import FredSession, summarize


def test_index_waits_for_task_and_searchable_document(tmp_path):
    path = tmp_path / "policy.txt"
    path.write_text("source")
    responses = iter(
        [
            ("/tags", {"id": "lib"}),
            (
                "/upload-process-documents",
                '{"document_uid":"doc","task_id":"job"}\n{"step":"done","status":"success"}',
            ),
            ("/tasks/job", {"state": "running"}),
            ("/tasks/job", {"state": "succeeded"}),
            ("/vector/search", []),
            ("/vector/search", [{"uid": "doc", "tag_ids": ["lib"]}]),
        ]
    )

    def handle(request):
        route, body = next(responses)
        assert str(request.url) == "http://kf" + route
        if route == "/vector/search":
            scope = json.loads(request.content)
            assert scope["team_id"] == "team"
            assert not scope.get("document_library_tags_ids")
            assert scope["document_uids"] == ["doc"]
        if isinstance(body, str):
            assert b"source" in request.content
            return httpx.Response(200, text=body)
        return httpx.Response(200, json=body)

    with (
        httpx.Client(transport=httpx.MockTransport(handle)) as client,
        patch("time.sleep"),
    ):
        assert FredSession(client, "", "http://kf", "").index("team", [path]) == ["lib"]
    assert list(responses) == []


@pytest.mark.parametrize(
    "end",
    [
        "final",
        "awaiting_human",
        "execution_interrupted",
        "execution_error",
        "collection_error",
        "truncated",
    ],
)
@pytest.mark.parametrize("eval_mode", [False, True])
def test_managed_turn(tmp_path, end, monkeypatch, eval_mode):
    monkeypatch.setenv("FRED_EVAL_MODE", str(eval_mode).lower())
    path = tmp_path / "policy.txt"
    path.write_text("private document contents")
    directory = tmp_path / "attempt"
    session = None

    def handle(request):
        nonlocal session
        url = request.url.path
        if request.url.host == "cp":
            if url.endswith("/sessions"):
                session = json.loads(request.content)["session_id"]
                return httpx.Response(201, json={})
            if url.endswith(f"/sessions/{session}/attachments"):
                return httpx.Response(200, json=json.loads(request.content))
            if url.endswith("/prepare-execution"):
                assert request.url.params["session_id"] == session
                return httpx.Response(
                    200,
                    json={
                        "team_id": "team",
                        "agent_instance_id": "instance",
                        "execute_stream_url": "/pod/agents/execute/stream",
                        "context_prompt_text": "prepared prompt",
                        "chat_controls": [
                            {"widget": "attach_files"},
                            {
                                "widget": "document_scope",
                                "capability_id": "document_access",
                                "params": {"libraries": True},
                            },
                            {"widget": "ask_user_toggle"},
                            {"widget": "reasoning_toggle"},
                        ],
                        "capability_base_urls": {
                            "word_template": "/pod/capabilities/word_template"
                        },
                        "reasoning_enabled_model_ids": ["model"],
                    },
                )
            if url.endswith("/effective-chat-model"):
                return httpx.Response(
                    200,
                    json={
                        "selectable_models": [
                            {
                                "profile_id": "profile",
                                "capability_id": "model",
                                "reasoning_enabled": True,
                                "reasoning_default_on": True,
                            }
                        ]
                    },
                )
        key = f"/fs/download/teams/team/agents/instance/users/user/spreadsheets/{session}/result.xlsx"
        if request.url.host == "kf":
            if url == "/fast/ingest":
                assert (
                    session.encode() in request.content
                    and path.read_bytes() in request.content
                )
                return httpx.Response(
                    200, json={"document_uid": "uid", "summary_md": "preview"}
                )
            if url == key:
                pending = json.loads((directory / "result.json").read_text())
                assert pending["status"] == "collecting"
                assert pending["delegations"] == 2
                if end == "collection_error":
                    return httpx.Response(503)
                return httpx.Response(200, content=b"published workbook")
        if request.url.host == "pod":
            if url.endswith(f"/sessions/{session}/document.docx"):
                return httpx.Response(
                    404, json={"detail": f"No Word document for session {session}."}
                )
            if url == "/pod/agents/execute/stream":
                assert request.extensions["timeout"] == {
                    "connect": 900,
                    "pool": 900,
                    "write": 900,
                    "read": None if eval_mode else 900,
                }
                payload = json.loads(request.content)
                assert (
                    payload["agent_instance_id"] == "instance"
                    and payload["session_id"] == session
                )
                assert (
                    payload["input"] == "question"
                    and path.read_bytes() not in request.content
                )
                assert payload["turn_options"]["document_access"][
                    "library_tag_ids"
                ] == ["lib"]
                ctx = payload["runtime_context"]
                assert ctx.get("trace_id") == (session if end == "final" else None)
                assert ctx["selected_document_libraries_ids"] == ["lib"]
                assert ctx["attachments"][0]["name"] == path.name
                assert ctx["attachments_markdown"].endswith(
                    "- policy.txt [uid]: conversation document"
                )
                assert (
                    ctx["ask_user"]
                    and ctx["reasoning"]
                    and ctx["chat_profile_id"] == "profile"
                )
                assert ctx["context_prompt_text"] == "prepared prompt"
                events = [
                    {"kind": "tool_call", "tool_name": "task", "call_id": "a"},
                    {"kind": "tool_call", "tool_name": "task", "call_id": "b"},
                    {"kind": "tool_result", "call_id": "a", "is_error": True},
                    {"kind": "tool_call", "tool_name": "read_file", "call_id": "c"},
                    {
                        "kind": "tool_result",
                        "call_id": "c",
                        "is_error": False,
                        "content": "Error: file not found",
                    },
                    {
                        "kind": "tool_result",
                        "call_id": "b",
                        "ui_parts": [
                            {
                                "xlsx_download_url": "/knowledge-flow/v1" + key,
                                "file_name": "out.xlsx",
                            },
                            {"href": "https://other.example/download/anything"},
                            {"href": key.replace(session, "other-session")},
                            {"href": key.replace("result.xlsx", "%2e%2e/other.xlsx")},
                        ],
                    },
                ]
                if end != "truncated":
                    events.append(
                        {
                            "kind": "final" if end == "collection_error" else end,
                            "content": "answer",
                            "token_usage": {"input_tokens": 7},
                        }
                    )
                wire = (
                    ": heartbeat\n\n"
                    + "".join(f"data: {json.dumps(e)}\n\n" for e in events)
                    + "data: [DONE]\n\n"
                )
                return httpx.Response(200, text=wire)
        raise AssertionError(str(request.url))

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        runner = FredSession(client, "http://cp", "http://kf", "http://pod/pod")

        def run():
            return runner.run(
                "team",
                "instance",
                "question",
                [path],
                directory,
                library_ids=["lib"],
                chat_profile_id="profile",
                trace_eval=end == "final",
            )

        if end == "truncated":
            with pytest.raises(RuntimeError, match="final event"):
                run()
            return
        result = run()
    assert result["status"] == ("completed" if end == "final" else end)
    assert result["delegations"] == result["peak_pending_delegations"] == 2
    assert result["tool_errors"] == ["task"]
    assert result["suspected_tool_errors"] == ["read_file"]
    assert [c["status"] for c in result["tool_calls"]] == [
        "error",
        "returned",
        "suspected_error",
    ]
    assert json.loads((directory / "result.json").read_text()) == result
    if end == "collection_error":
        assert result["turn_status"] == "completed"
        assert result["collection_errors"][0]["http_status"] == 503
        assert not result["artifacts"]
        return
    assert result["artifacts"] == ["000/out.xlsx"]
    assert (directory / "outputs/000/out.xlsx").read_bytes() == b"published workbook"
    if end == "awaiting_human":
        assert result["usage"] == {"input_tokens": 7}
    if end == "final":
        assert (directory / "answer.md").read_text() == "answer"
        assert result["usage"] == {"input_tokens": 7}


def test_native_workbook_identity_overrides_filenames(tmp_path):
    def preview(key, name, workbook, version):
        return {
            "type": "spreadsheet_preview",
            "file_name": name,
            "xlsx_download_url": f"/fs/download/teams/t/agents/i/users/u/spreadsheets/s/{key}.xlsx",
            "workbook_id": workbook,
            "version": version,
        }

    parts = [
        preview("a", "out.xlsx", "first", 1),
        preview("b", "renamed.xlsx", "first", 2),
        preview("c", "renamed.xlsx", "second", 1),
        preview("d", "renamed-v2.xlsx", None, None),
    ]
    events = iter(
        [
            {"kind": "tool_result", "call_id": "a", "ui_parts": parts},
            {"kind": "final", "ui_parts": parts},
        ]
    )
    _, links = summarize(events, "t", "i", "s")
    outputs = tmp_path / "outputs"
    outputs.mkdir()

    def handle(request):
        return httpx.Response(200, content=Path(request.url.path).stem.encode())

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        saved, errors = FredSession(client, "", "http://kf", "")._download(
            outputs, links, "s", False
        )
    assert not errors
    assert len(saved) == 4
    assert {p.read_bytes() for p in final_files(outputs, ".xlsx")} == {b"b", b"c", b"d"}


def test_unavailable_profile_never_creates_a_session_or_uploads(tmp_path):
    def handle(request):
        assert request.method == "GET" and request.url.path.endswith(
            "/effective-chat-model"
        )
        return httpx.Response(200, json={"selectable_models": []})

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        runner = FredSession(client, "http://cp", "http://kf", "http://pod")
        with pytest.raises(ValueError, match="unavailable"):
            runner.run(
                "team",
                "instance",
                "question",
                [tmp_path / "private.xlsx"],
                tmp_path / "attempt",
                chat_profile_id="missing",
            )
    assert not (tmp_path / "attempt").exists()


def test_tool_approvals_resume_the_same_session_and_stop_at_questions():
    from runner.session import _turn

    initial = dict(
        agent_instance_id="i",
        session_id="s",
        input="review",
        runtime_context={"chat_profile_id": "m"},
        turn_options={"document_access": {}},
    )

    def handle(request):
        body = json.loads(request.content)
        assert request.url.path == "/execute"
        n = len(sent)
        sent.append(body)
        if n:
            assert "input" not in body
            assert body["session_id"] == "s" and body["agent_instance_id"] == "i"
            assert body["runtime_context"] == initial["runtime_context"]
            assert body["turn_options"] == initial["turn_options"]
            assert body["interrupt_id"] == str(n - 1)
            assert body.get("occurrence_id") == ("once" if n == 1 else None)
            assert body["resume_payload"] == dict(answer="proceed", choice_id="proceed")
        event = dict(
            kind="awaiting_human" if n < 2 or question else "final",
            token_usage=dict(input_tokens=2),
        )
        if event["kind"] == "awaiting_human":
            event["request"] = dict(
                stage="agent_question" if n == 2 else "tool_approval",
                choices=[dict(id="proceed")],
                interrupt_id=str(n),
                pending_calls=[dict(tool_name="extract_from_document")],
            )
            if not n:
                event["request"]["occurrence_id"] = "once"
        else:
            event.update(content="done", model_name="m")
        return httpx.Response(200, text="data: " + json.dumps(event) + "\n")

    for question in (True, False):
        sent = []
        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            events = list(_turn(client, "http://pod/execute", initial, 30))
        result, _ = summarize(iter(events), "t", "i", "s")
        assert len(sent) == 3
        assert result["status"] == ("awaiting_human" if question else "completed")
        assert result["tool_approvals"] == 2
        assert result["usage"] == {"input_tokens": 6}


def test_approval_excludes_ask_user_and_mixed_tools():
    from runner.session import _approval

    assert not _approval(
        dict(
            stage="tool_approval",
            interrupt_id="id",
            choices=[dict(id="proceed")],
            pending_calls=[
                dict(tool_name="extract_from_document"),
                dict(tool_name="ask_user"),
            ],
        )
    )


def test_repeated_approval_stops_without_blocking_distinct_agreements():
    from runner.execution import verdict
    from runner.session import _turn

    def handle(request):
        n = int(json.loads(request.content).get("interrupt_id", -1)) + 1
        assert n <= 201
        prompt = dict(
            stage="tool_approval",
            interrupt_id=str(n),
            choices=[dict(id="proceed")],
            pending_calls=[
                dict(tool_name="extract_from_document", args_preview=str(min(n, 101)))
            ],
        )
        events = [dict(kind="awaiting_human", request=prompt)]
        if n:
            events.insert(
                0,
                dict(
                    kind="tool_result",
                    tool_name="extract_from_document",
                    call_id=str(n),
                    content="unchanged",
                ),
            )
        return httpx.Response(
            200, text="".join("data: " + json.dumps(e) + "\n" for e in events)
        )

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        events = _turn(client, "http://pod/execute", {}, 30)
        result, _ = summarize(events, "t", "i", "s")
    assert result["tool_approvals"] == 201
    assert result["status"] == "model_loop"
    assert verdict(result["status"], {}) == "fail"
