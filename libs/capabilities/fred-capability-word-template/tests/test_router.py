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

"""Router tests: session state, download (.docx) and preview (PDF), offline
- the store is the fake, the template fetch and the KF PDF conversion are
stubbed."""

from __future__ import annotations

import asyncio

import pytest
from conftest import form_document, load, to_bytes
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fred_capability_word_template import router as router_module
from fred_capability_word_template import store as store_module
from fred_capability_word_template.router import build_router
from fred_capability_word_template.session_document import save_snapshot
from fred_capability_word_template.store import BaseRef, Writer
from fred_core import AssertedUser, KeycloakUser
from fred_core.security.oidc import authenticate_request
from port_fakes import FakeWordTemplateStore

_PREFIX = "/capabilities/word_template"
_AUTH = {"Authorization": "Bearer token-1"}


@pytest.fixture()
def client(monkeypatch, form_bytes):
    fake = FakeWordTemplateStore()
    store_module.set_store_provider(lambda: fake)
    fetched: list[dict] = []
    get_base_content = fake.get_base_content

    async def fetch(session_id, template_key):
        saved = await get_base_content(session_id, template_key)
        if saved is not None:
            return saved
        fetched.append({"session_id": session_id, "template_key": template_key})
        return form_bytes if template_key == "tpl" else None

    monkeypatch.setattr(
        fake,
        "get_base_content",
        fetch,
    )
    app = FastAPI()
    app.include_router(build_router(), prefix=_PREFIX)
    app.dependency_overrides[authenticate_request] = lambda: KeycloakUser(
        uid="u-1", username="u-1", roles=[], first_name="Ada", last_name="Lovelace"
    )
    try:
        yield TestClient(app), fake, fetched
    finally:
        store_module.clear_store_provider()


def _seed(
    fake: FakeWordTemplateStore, *, key: str = "tpl", instance: str | None = "a-1"
):
    writer = Writer(user_id="u-1", team_id="team-1", agent_instance_id=instance)
    asyncio.run(
        fake.append_batch(
            "s-1",
            BaseRef("template", key),
            [{"op": "set_text", "address": "T1.R1.C2", "text": "Week 41"}],
            writer,
            expected_count=0,
        )
    )


def test_session_state(client):
    http, fake, _ = client
    assert http.get(f"{_PREFIX}/sessions/s-1").json()["edit_count"] == 0
    _seed(fake)
    body = http.get(f"{_PREFIX}/sessions/s-1").json()
    assert body["template_key"] == "tpl" and body["pinned"] is True
    assert body["edit_count"] == 1


def test_download_replays_the_log_on_the_pinned_template(client, form_bytes):
    http, fake, fetched = client
    _seed(fake)
    response = http.get(f"{_PREFIX}/sessions/s-1/document.docx", headers=_AUTH)
    assert response.status_code == 200
    assert (
        response.headers["content-disposition"]
        == 'attachment; filename="document.docx"'
    )
    document = load(response.content)
    assert document.tables[0].cell(0, 1).text == "Week 41"
    assert document.core_properties.author == "Ada Lovelace"
    assert document.core_properties.last_modified_by == "Ada Lovelace"
    assert fetched == [
        {
            "session_id": "s-1",
            "template_key": "tpl",
        }
    ]
    # The replay is persisted: the next refresh does not redo it.
    snapshot = fake.snapshots["s-1"]
    assert snapshot.seq == 1
    stored = load(snapshot.docx).core_properties
    source = load(form_bytes).core_properties
    assert stored.author == source.author
    assert stored.last_modified_by == source.last_modified_by


@pytest.mark.parametrize("delegated", [False, True])
def test_download_uses_the_session_snapshot(client, monkeypatch, delegated):
    http, fake, fetched = client
    expected_author = "Ada Lovelace"
    if delegated:
        http.app.dependency_overrides[authenticate_request] = lambda: AssertedUser(
            uid="u-1", client_id="caller", run_id="run-1", agent_id="a-1"
        )
        expected_author = "u-1"

    _seed(fake)
    marker = form_document()
    marker.tables[0].cell(0, 1).text = "From the snapshot"
    marker.core_properties.author = "Template author"
    marker.core_properties.last_modified_by = "Template editor"
    snapshot = to_bytes(marker)
    asyncio.run(
        save_snapshot(
            "s-1",
            BaseRef("template", "tpl"),
            asyncio.run(fake.list_batches("s-1")),
            snapshot,
        )
    )
    response = http.get(f"{_PREFIX}/sessions/s-1/document.docx", headers=_AUTH)
    assert response.status_code == 200
    document = load(response.content)
    assert document.tables[0].cell(0, 1).text == "From the snapshot"
    assert document.core_properties.author == expected_author
    assert document.core_properties.last_modified_by == expected_author
    assert fake.snapshots["s-1"].docx == snapshot
    assert fetched == []  # neither the template fetch nor a replay


def test_platform_base_download_survives_library_replacement(client, form_bytes):
    http, fake, fetched = client
    key = "prepared-old-template-hash"
    writer = Writer(user_id="u-1", team_id="team-1", agent_instance_id="a-1")
    asyncio.run(
        fake.select_base(
            "s-1",
            BaseRef("template", key),
            writer,
            expected_count=0,
            base_content=form_bytes,
        )
    )

    response = http.get(f"{_PREFIX}/sessions/s-1/document.docx")
    assert response.status_code == 200
    assert load(response.content).tables[0].cell(0, 0).text == "Weekly report"
    assert fetched == []


def test_download_unknown_session_is_404(client):
    http, _fake, _ = client
    response = http.get(f"{_PREFIX}/sessions/nope/document.docx", headers=_AUTH)
    assert response.status_code == 404


def test_download_uses_session_original_without_agent_instance(client):
    http, fake, _ = client
    _seed(fake, instance=None)
    assert (
        http.get(f"{_PREFIX}/sessions/s-1/document.docx", headers=_AUTH).status_code
        == 200
    )


def test_download_without_template_is_409(client):
    http, fake, _ = client
    _seed(fake, key="gone")
    response = http.get(f"{_PREFIX}/sessions/s-1/document.docx", headers=_AUTH)
    assert response.status_code == 409


def test_preview_converts_in_the_pod(client, monkeypatch):
    http, fake, _ = client
    _seed(fake)
    converted: list[bytes] = []

    async def convert(data, *, suffix):
        assert suffix == ".docx"
        converted.append(data)
        return b"%PDF-1.7 fake"

    monkeypatch.setattr(router_module, "convert_office_bytes_to_pdf", convert)
    response = http.get(f"{_PREFIX}/sessions/s-1/preview.pdf", headers=_AUTH)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert response.content == b"%PDF-1.7 fake"
    assert load(converted[0]).tables[0].cell(0, 1).text == "Week 41"


def test_preview_conversion_failure_is_502(client, monkeypatch):
    http, fake, _ = client
    _seed(fake)

    async def convert(data, *, suffix):
        return None

    monkeypatch.setattr(router_module, "convert_office_bytes_to_pdf", convert)
    response = http.get(f"{_PREFIX}/sessions/s-1/preview.pdf", headers=_AUTH)
    assert response.status_code == 502


@pytest.fixture(autouse=True)
def admitted_session(monkeypatch):
    from unittest.mock import AsyncMock

    from fred_capability_word_template import router as owner

    monkeypatch.setattr(owner, "authorize_history_read", AsyncMock())
