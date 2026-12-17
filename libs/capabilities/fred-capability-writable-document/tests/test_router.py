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

"""Router tests: list/get/put/export happy paths + authz (404 missing, 403 foreign).

The auth dependency and the store are both overridden so the routes run offline:
`authenticate_request` returns a chosen `KeycloakUser`, and the store is the in-memory fake.
"""

from __future__ import annotations

import asyncio
import io
from datetime import datetime, timezone
from urllib.parse import unquote

import pytest
from docx import Document
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fred_capability_writable_document import store as store_module
from fred_capability_writable_document.router import build_router
from fred_capability_writable_document.store import WritableDocumentRecord
from fred_core import AssertedUser, KeycloakUser
from fred_core.security.oidc import authenticate_request
from port_fakes import FakeWritableDocumentStore

_PREFIX = "/capabilities/writable_document"


def _user(uid: str) -> KeycloakUser:
    return KeycloakUser(uid=uid, username=uid, roles=[])


def _seed(fake: FakeWritableDocumentStore, **overrides) -> None:
    record = WritableDocumentRecord(
        session_id=overrides.get("session_id", "s-1"),
        document_id=overrides.get("document_id", "doc-1"),
        user_id=overrides.get("user_id", "u-1"),
        title=overrides.get("title", "Report"),
        content_md=overrides.get("content_md", "# Report\n\nBody"),
        updated_by=overrides.get("updated_by", "agent"),
        agent_notified_at=overrides.get("agent_notified_at"),
        created_at=overrides.get("created_at"),
    )
    asyncio.run(fake.upsert(record))


@pytest.fixture()
def app_client():
    fake = FakeWritableDocumentStore()
    store_module.set_store_provider(lambda: fake)
    app = FastAPI()
    app.include_router(build_router(), prefix=_PREFIX)
    app.dependency_overrides[authenticate_request] = lambda: _user("u-1")
    client = TestClient(app)
    try:
        yield client, fake, app
    finally:
        store_module.clear_store_provider()


def test_list_scopes_to_the_authenticated_user(app_client):
    client, fake, _app = app_client
    _seed(fake, document_id="mine-1", user_id="u-1", title="Mine 1")
    _seed(fake, document_id="mine-2", user_id="u-1", title="Mine 2")
    _seed(fake, document_id="theirs", user_id="u-2", title="Theirs")

    resp = client.get(f"{_PREFIX}/sessions/s-1/documents")
    assert resp.status_code == 200
    ids = sorted(d["document_id"] for d in resp.json())
    assert ids == ["mine-1", "mine-2"]


def test_get_returns_the_document(app_client):
    client, fake, _app = app_client
    _seed(fake)
    resp = client.get(f"{_PREFIX}/sessions/s-1/documents/doc-1")
    assert resp.status_code == 200
    body = resp.json()
    assert body["document_id"] == "doc-1"
    assert body["content_md"] == "# Report\n\nBody"
    assert body["updated_by"] == "agent"


def test_get_missing_is_404(app_client):
    client, _fake, _app = app_client
    resp = client.get(f"{_PREFIX}/sessions/s-1/documents/nope")
    assert resp.status_code == 404


def test_get_foreign_user_is_403(app_client):
    client, fake, _app = app_client
    _seed(fake, user_id="u-2")  # owned by someone else; auth is u-1
    resp = client.get(f"{_PREFIX}/sessions/s-1/documents/doc-1")
    assert resp.status_code == 403


def test_put_marks_user_and_clears_agent_notified_at(app_client):
    client, fake, _app = app_client
    created = datetime(2026, 1, 1, tzinfo=timezone.utc)
    _seed(
        fake,
        updated_by="agent",
        agent_notified_at=datetime(2026, 6, 1, tzinfo=timezone.utc),
        created_at=created,
    )

    resp = client.put(
        f"{_PREFIX}/sessions/s-1/documents/doc-1",
        json={"content_md": "user rewrote it", "title": "Report v2"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["updated_by"] == "user"
    assert body["content_md"] == "user rewrote it"
    assert body["title"] == "Report v2"
    # created_at preserved across the edit.
    assert body["created_at"].startswith("2026-01-01")

    # agent_notified_at cleared so the middleware re-notifies next turn.
    stored = asyncio.run(fake.get("s-1", "doc-1"))
    assert stored is not None
    assert stored.agent_notified_at is None


def test_put_foreign_user_is_403(app_client):
    client, fake, _app = app_client
    _seed(fake, user_id="u-2")
    resp = client.put(
        f"{_PREFIX}/sessions/s-1/documents/doc-1",
        json={"content_md": "hax"},
    )
    assert resp.status_code == 403


@pytest.mark.parametrize(
    "first_name,last_name,username,expected_author",
    [
        ("Jane", "Doe", "jdoe", "Jane Doe"),
        (None, None, "jdoe", "jdoe"),
        ("Jane", None, "jdoe", "jdoe"),
        (None, "Doe", "jdoe", "jdoe"),
        ("  Jane  ", " Doe\t", "jdoe", "Jane Doe"),
        ("Élodie", "Dùpont", "edupont", "Élodie Dùpont"),
        ("Jane", " \t", " jdoe\n", "jdoe"),
        (" \t", "Doe", " jdoe ", "jdoe"),
        (None, None, "", ""),  # Missing username claim is normalized to empty.
        ("Jane", None, " \t", ""),
        ("Jane", "Doe", "", "Jane Doe"),
        (None, None, "é" * 256, "é" * 255),
    ],
)
def test_export_docx(
    app_client,
    first_name: str | None,
    last_name: str | None,
    username: str,
    expected_author: str,
) -> None:
    client, fake, app = app_client
    app.dependency_overrides[authenticate_request] = lambda: KeycloakUser(
        uid="u-1",
        username=username,
        roles=[],
        first_name=first_name,
        last_name=last_name,
    )
    _seed(fake, content_md="# Title\n\nBody", title="My Doc")
    resp = client.get(
        f"{_PREFIX}/sessions/s-1/documents/doc-1/export",
        params={"format": "docx", "author": "Untrusted browser name"},
    )
    assert resp.status_code == 200
    assert (
        resp.headers["content-type"]
        == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    assert "My_Doc.docx" in resp.headers["content-disposition"]
    assert resp.content[:2] == b"PK"  # docx is a zip
    doc = Document(io.BytesIO(resp.content))
    assert doc.core_properties.author == expected_author
    assert doc.core_properties.last_modified_by == expected_author
    assert [p.text for p in doc.paragraphs] == ["My Doc", "Title", "Body"]
    stored = asyncio.run(fake.get("s-1", "doc-1"))
    assert stored is not None
    assert (stored.user_id, stored.updated_by, stored.content_md) == (
        "u-1",
        "agent",
        "# Title\n\nBody",
    )


@pytest.mark.parametrize("format", ["docx", "md"])
@pytest.mark.parametrize("owner", ["u-1", "u-2", None])
def test_export_identity_and_access(app_client, format: str, owner: str | None) -> None:
    client, fake, _app = app_client
    if owner is not None:
        _seed(fake, user_id=owner)
    resp = client.get(
        f"{_PREFIX}/sessions/s-1/documents/doc-1/export", params={"format": format}
    )
    expected_status = 404 if owner is None else 403 if owner != "u-1" else 200
    assert resp.status_code == expected_status
    if expected_status != 200:
        return
    if format == "md":
        assert resp.text == "# Report\n\nBody"
    else:
        doc = Document(io.BytesIO(resp.content))
        assert doc.core_properties.author == "u-1"
        assert doc.core_properties.last_modified_by == "u-1"


_ROUTES = [
    ("GET", "/sessions/s-1/documents"),
    ("GET", "/sessions/s-1/documents/doc-1"),
    ("PUT", "/sessions/s-1/documents/doc-1"),
    ("DELETE", "/sessions/s-1/documents/doc-1"),
    ("GET", "/sessions/s-1/documents/doc-1/export?format=md"),
]


@pytest.mark.parametrize("method,path", _ROUTES)
@pytest.mark.parametrize(
    "caller",
    [
        # A run speaking for the owner could otherwise reach every conversation.
        AssertedUser(uid="u-1", client_id="workload", run_id="run-1", agent_id="a-1"),
        KeycloakUser(uid="u-1", username="u-1", roles=["service_agent"]),
        KeycloakUser(uid="u-1", username="u-1", roles=[], service_account=True),
    ],
)
def test_only_the_persons_own_credential_reaches_a_draft(
    app_client, method: str, path: str, caller
) -> None:
    client, fake, app = app_client
    _seed(fake, user_id="u-1")
    app.dependency_overrides[authenticate_request] = lambda: caller
    resp = client.request(method, f"{_PREFIX}{path}", json={"content_md": "edit"})
    assert resp.status_code == 403
    assert resp.json() == {"detail": "Person credential required"}
    assert asyncio.run(fake.get("s-1", "doc-1")).content_md == "# Report\n\nBody"


def test_export_md_passthrough(app_client):
    client, fake, _app = app_client
    _seed(fake, content_md="# Title\n\nBody")
    resp = client.get(
        f"{_PREFIX}/sessions/s-1/documents/doc-1/export", params={"format": "md"}
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/markdown")
    assert resp.text == "# Title\n\nBody"


@pytest.mark.parametrize("format", ["docx", "md"])
@pytest.mark.parametrize(
    ("title", "expected_stem"),
    [
        ("Örnek Ürün Yapısı", "Örnek_Ürün_Yapısı"),
        ("日本語", "日本語"),
        ("Résumé", "Résumé"),
        ("My Doc-v2.1", "My_Doc-v2.1"),
        ('  Report/\\: *?"<>|\r\n  ', "Report"),
        ('  日本語/\\: *?"<>|\r\n  ', "日本語"),
        ('/\\:*?"<>|\r\n', "document"),
    ],
)
def test_export_filename_and_content(
    app_client, format: str, title: str, expected_stem: str
) -> None:
    client, fake, _app = app_client
    content_md = "# Résumé\n\nÖrnek Ürün Yapısı - 日本語"
    _seed(fake, title=title, content_md=content_md)

    resp = client.get(
        f"{_PREFIX}/sessions/s-1/documents/doc-1/export", params={"format": format}
    )

    assert resp.status_code == 200
    disposition = resp.headers["content-disposition"]
    expected_filename = f"{expected_stem}.{format}"
    assert disposition.isascii()
    if expected_filename.isascii():
        assert disposition == f'attachment; filename="{expected_filename}"'
    else:
        prefix = "attachment; filename*=utf-8''"
        assert disposition.startswith(prefix)
        assert unquote(disposition[len(prefix) :], errors="strict") == expected_filename

    if format == "md":
        assert resp.headers["content-type"] == "text/markdown; charset=utf-8"
        assert resp.content == content_md.encode("utf-8")
    else:
        assert resp.headers["content-type"] == (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        )
        doc = Document(io.BytesIO(resp.content))
        assert [paragraph.text for paragraph in doc.paragraphs][-2:] == [
            "Résumé",
            "Örnek Ürün Yapısı - 日本語",
        ]


@pytest.mark.parametrize("format", ["docx", "md"])
@pytest.mark.parametrize("missing", [False, True])
def test_export_requires_owned_document(app_client, format: str, missing: bool) -> None:
    client, fake, _app = app_client
    if not missing:
        _seed(fake, user_id="u-2", title="日本語")

    resp = client.get(
        f"{_PREFIX}/sessions/s-1/documents/doc-1/export", params={"format": format}
    )

    assert resp.status_code == (404 if missing else 403)
    assert "content-disposition" not in resp.headers


def test_markdown_export_contains_the_acknowledged_human_edit(app_client):
    client, fake, _app = app_client
    _seed(fake)
    corrected = "# Mayonnaise\n\nCorrection humaine : deux jaunes d'œuf.\n"
    route = f"{_PREFIX}/sessions/s-1/documents/doc-1"
    saved = client.put(route, json={"content_md": corrected})
    assert saved.status_code == 200
    reviewed = client.get(route).json()
    exported = client.get(f"{route}/export", params={"format": "md"})
    assert reviewed["updated_by"] == "user"
    assert (
        exported.content
        == reviewed["content_md"].encode("utf-8")
        == corrected.encode("utf-8")
    )


@pytest.mark.parametrize("format", ["md", "docx"])
def test_export_checks_saved_digest_before_conversion(app_client, format):
    import hashlib

    client, fake, _app = app_client
    content = "# Human correction\n\nTwo yolks."
    _seed(fake, title="Recipe.docx", content_md=content, updated_by="user")
    digest = hashlib.sha256(content.encode()).hexdigest()
    path = f"{_PREFIX}/sessions/s-1/documents/doc-1/export"
    response = client.get(path, params={"format": format, "expected_sha256": digest})
    assert response.status_code == 200
    assert response.headers["x-source-sha256"] == digest
    assert f"Recipe.{format}" in response.headers["content-disposition"]
    if format == "docx":
        document = Document(io.BytesIO(response.content))
        assert "Two yolks." in "\n".join(p.text for p in document.paragraphs)
    else:
        assert response.content == content.encode()
    _seed(fake, title="Recipe.docx", content_md="Changed since confirmation")
    assert (
        client.get(
            path, params={"format": format, "expected_sha256": digest}
        ).status_code
        == 409
    )


def test_delete_document_checks_owner_and_survives_reload(app_client):
    client, fake, _app = app_client
    _seed(fake)
    _seed(fake, document_id="foreign", user_id="u-2")
    url = f"{_PREFIX}/sessions/s-1/documents"
    assert client.delete(f"{url}/foreign").status_code == 403
    assert client.delete(f"{url}/doc-1").status_code == 204
    assert client.get(url).json() == []
    assert client.get(f"{url}/doc-1").status_code == 404
    assert (
        client.put(f"{url}/doc-1", json={"content_md": "late save"}).status_code == 404
    )
    assert asyncio.run(fake.get("s-1", "foreign")) is not None


def test_update_cannot_recreate_document_deleted_after_authorization(
    app_client, monkeypatch
):
    client, fake, _app = app_client
    _seed(fake)
    original = fake.upsert

    async def concurrent_delete(record, *, require_existing=False):
        await fake.delete(record.session_id, record.document_id, record.user_id)
        return await original(record, require_existing=require_existing)

    monkeypatch.setattr(fake, "upsert", concurrent_delete)
    response = client.put(
        f"{_PREFIX}/sessions/s-1/documents/doc-1", json={"content_md": "late save"}
    )
    assert response.status_code == 404
    assert asyncio.run(fake.get("s-1", "doc-1")) is None
