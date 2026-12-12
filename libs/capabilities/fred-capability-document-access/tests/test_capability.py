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

"""
`DocumentAccessCapability` — the #1906 pilot (CAPAB-01, RFC §3, §10).

Covers the runtime half of the pilot:
- registration through the `fred.capabilities` entry point + boot validation,
  and the double-registration boot invariant;
- the computed `document_scope` chat control;
- scoping precedence `turn_option ⊆ capability_config ⊆ session_binding`, split
  across the capability and adapter seams;
- the port/adapter privacy contract (token + binding stay private, scope params
  only);
- "multiple tools from one capability" via assembly (a fake capability — no
  mock tools shipped by the pilot).
"""

from __future__ import annotations

import dataclasses
import json
from collections.abc import Sequence
from importlib.metadata import EntryPoint
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fred_capability_document_access import (
    DOCUMENT_ACCESS_TOOL_REF,
    DocumentAccessCapability,
    DocumentAccessConfig,
    narrow_scope_ids,
)
from fred_core.documents.selection import DocumentScope
from fred_core.store.vector_search import DATASET_POINTER_CHUNK_KIND, VectorSearchHit
from fred_runtime.capabilities import (
    CapabilityRegistry,
    DuplicateCapabilityIdError,
    build_capability_agent_block,
    build_capability_context,
)
from fred_runtime.capabilities.copy import (
    CapabilityCopyRejectedError,
    prepare_capability_export,
)
from fred_runtime.capabilities.registry import FRED_CAPABILITIES_ENTRY_POINT_GROUP
from fred_runtime.integrations.v2_runtime import adapters as adapters_module
from fred_runtime.integrations.v2_runtime.adapters import DocumentSearchAdapter
from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityConfigExportRequest,
    CapabilityContext,
    CapabilityIdentity,
    CapabilityManifest,
    EmptyModel,
    SaveContext,
    StoredCapabilityConfig,
    reset_scope_private,
)
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
    ToolFailure,
    ToolFailureCode,
)
from fred_sdk.contracts.runtime import (
    DocumentPortCallError,
    DocumentSearchPort,
    DocumentSearchResult,
    DocumentTreePort,
    DocumentTreeResult,
    RuntimeServices,
)
from langchain.agents.middleware import AgentMiddleware
from langchain_core.tools import tool
from pydantic import BaseModel

_ENTRY_POINT_VALUE = (
    "fred_capability_document_access.capability:DocumentAccessCapability"
)


def _hit(uid: str, score: float = 1.0) -> VectorSearchHit:
    return VectorSearchHit(
        uid=uid, title=f"Doc {uid}", content="body", score=score, type="document"
    )


def _identity() -> CapabilityIdentity:
    return CapabilityIdentity(user_id="u-1", session_id="s-1", team_id=None)


# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------


class _FakePort(DocumentSearchPort):
    """Fake `DocumentSearchPort` recording the scope params it received."""

    def __init__(
        self,
        hits: Sequence[VectorSearchHit] = (),
        error: Exception | None = None,
    ) -> None:
        self.calls: list[dict[str, Any]] = []
        self._hits = tuple(hits)
        self._error = error

    async def search(
        self,
        query: str,
        *,
        top_k: int = 8,
        document_scope=None,
        library_tag_ids=None,
        document_uids=None,
        search_policy=None,
        include_attachments: bool = True,
        include_team_documents: bool = True,
        rerank: bool = False,
    ) -> DocumentSearchResult:
        self.calls.append(
            {
                "query": query,
                "top_k": top_k,
                "document_scope": document_scope,
                "library_tag_ids": library_tag_ids,
                "document_uids": document_uids,
                "search_policy": search_policy,
                "include_attachments": include_attachments,
                "include_team_documents": include_team_documents,
                "rerank": rerank,
            }
        )
        if self._error is not None:
            raise self._error
        return DocumentSearchResult(hits=self._hits)


def _settings(team_id: str | None = None) -> Any:
    return SimpleNamespace(
        id="agent.doc",
        team_id=team_id,
        tuning=None,
        active_mcp_servers=(),
    )


def _binding(**runtime_fields: Any) -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=RuntimeContext(**runtime_fields),
        portable_context=PortableContext(
            request_id="request-1",
            correlation_id="correlation-1",
            actor="u-1",
            tenant="team-1",
            environment=PortableEnvironment.DEV,
        ),
    )


class _FakeTreePort(DocumentTreePort):
    """Fake `DocumentTreePort` recording the scope params it received."""

    def __init__(
        self,
        result: DocumentTreeResult | None = None,
        error: Exception | None = None,
    ) -> None:
        self.calls: list[dict[str, Any]] = []
        self._result = result or DocumentTreeResult()
        self._error = error

    async def tree(
        self,
        *,
        folder_id: str | None = None,
        document_scope=None,
        limit: int = 1000,
    ) -> DocumentTreeResult:
        self.calls.append(
            {
                "folder_id": folder_id,
                "document_scope": document_scope,
                "limit": limit,
            }
        )
        if self._error is not None:
            raise self._error
        return self._result


def _capability_tools(
    cap: DocumentAccessCapability, ctx: CapabilityContext[Any, Any]
) -> dict[str, Any]:
    middleware = cap.middleware(ctx)
    assert len(middleware) == 1
    return {t.name: t for t in middleware[0].tools}  # type: ignore[attr-defined]


async def _invoke_named_tool(
    cap: DocumentAccessCapability,
    ctx: CapabilityContext[Any, Any],
    name: str,
    args: dict[str, Any],
):
    the_tool = _capability_tools(cap, ctx)[name]
    return await the_tool.ainvoke(
        {"type": "tool_call", "name": name, "args": args, "id": "call-1"}
    )


async def _invoke_tool(cap: DocumentAccessCapability, ctx: CapabilityContext[Any, Any]):
    return await _invoke_named_tool(
        cap,
        ctx,
        "search_documents",
        {"question": "what is fred?"},
    )


# ---------------------------------------------------------------------------
# Registration + boot invariant
# ---------------------------------------------------------------------------


def test_capability_registers_via_entry_point_and_boots() -> None:
    registry = CapabilityRegistry()
    entry = EntryPoint(
        name="document_access",
        value=_ENTRY_POINT_VALUE,
        group=FRED_CAPABILITIES_ENTRY_POINT_GROUP,
    )
    registered = registry.discover(entry_points=[entry])

    assert registered == ["document_access"]
    assert isinstance(registry.capability("document_access"), DocumentAccessCapability)
    # Boot validation must pass (default_on with no required team settings, no
    # owned tables, no chat-part collisions) — the boot invariant.
    registry.validate(env={})


def test_double_registration_trips_boot_invariant() -> None:
    registry = CapabilityRegistry()
    registry.register(DocumentAccessCapability())
    with pytest.raises(DuplicateCapabilityIdError):
        registry.register(DocumentAccessCapability())


def test_reranking_is_default_off_in_advanced_agent_settings() -> None:
    field = next(
        item
        for item in DocumentAccessCapability.manifest.config_fields
        if item.key == "rerank"
    )
    assert field.default is False
    assert field.ui is not None and field.ui.advanced is True
    assert DocumentAccessConfig.model_validate({}).rerank is False
    assert DocumentAccessConfig.model_validate({"rerank": True}).rerank is True


@pytest.mark.asyncio
@pytest.mark.parametrize("stored,expected", [({}, False), ({"rerank": True}, True)])
async def test_agent_reranking_setting_reaches_document_search_port(
    stored, expected
) -> None:
    cap = DocumentAccessCapability()
    port = _FakePort(hits=(_hit("d1"),))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config=stored,
    )
    await _invoke_tool(cap, ctx)
    assert port.calls[0]["rerank"] is expected


# ---------------------------------------------------------------------------
# Computed chat controls (RFC §3.3) — legacy-parity stock set
# ---------------------------------------------------------------------------


LEGACY_SOURCES = [
    # (stored legacy keys, expected (attachments, team_documents))
    ({"show_attach_files_control": False}, (False, True)),
    (
        {"show_attach_files_control": False, "search_attachments_only": True},
        (False, True),
    ),
    (
        {"show_attach_files_control": True, "search_attachments_only": True},
        (True, False),
    ),
    (
        {"show_attach_files_control": True, "search_attachments_only": False},
        (True, True),
    ),
    ({"show_attach_files_control": True}, (True, True)),
    # An absent paperclip key takes the attachments field default.
    ({"search_attachments_only": True}, (True, False)),
    ({}, (True, True)),
    # String booleans parse like the former bool fields, not as truthy text.
    ({"show_attach_files_control": "false"}, (False, True)),
    (
        {"show_attach_files_control": "true", "search_attachments_only": "false"},
        (True, True),
    ),
]


@pytest.mark.parametrize("stored,expected", LEGACY_SOURCES)
def test_legacy_keys_map_onto_the_two_sources(
    stored: dict[str, Any], expected: tuple[bool, bool]
) -> None:
    config = DocumentAccessConfig.model_validate(stored)
    assert (config.attachments, config.team_documents) == expected
    dumped = config.model_dump()
    assert "show_attach_files_control" not in dumped
    assert "search_attachments_only" not in dumped


def test_new_source_keys_win_over_leftover_legacy_keys() -> None:
    config = DocumentAccessConfig.model_validate(
        {"team_documents": True, "search_attachments_only": True}
    )
    assert (config.attachments, config.team_documents) == (True, True)
    config = DocumentAccessConfig.model_validate(
        {"attachments": True, "show_attach_files_control": False}
    )
    assert (config.attachments, config.team_documents) == (True, True)


def test_both_sources_off_is_rejected() -> None:
    with pytest.raises(ValueError, match="at least one source"):
        DocumentAccessConfig.model_validate(
            {"attachments": False, "team_documents": False}
        )


def test_manifest_puts_sources_first_and_gates_corpus_fields() -> None:
    fields = {f.key: f for f in DocumentAccessCapability.manifest.config_fields}
    keys = list(fields)
    assert keys[:2] == ["attachments", "team_documents"]
    assert fields["attachments"].ui is not None
    assert fields["attachments"].ui.group == "sources"
    for key in ("show_library_selection", "bind_libraries", "show_document_selection"):
        ui = fields[key].ui
        assert ui is not None and ui.visible_when == "team_documents"
    library_ui = fields["library_tag_ids"].ui
    assert library_ui is not None and library_ui.visible_when == "bind_libraries"
    assert not {"show_attach_files_control", "search_attachments_only"} & set(keys)


def _widgets(controls) -> list[str]:
    return [c.widget for c in controls]


def test_chat_controls_default_to_the_corpus_controls() -> None:
    cap = DocumentAccessCapability()
    assert _widgets(cap.chat_controls(DocumentAccessConfig())) == [
        "attach_files",
        "document_scope",
        "search_policy",
        "rag_scope",
    ]
    with_attachments = DocumentAccessConfig(attachments=True)
    assert _widgets(cap.chat_controls(with_attachments))[0] == "attach_files"


def test_manifest_and_config_share_the_attachments_default() -> None:
    fields = {f.key: f for f in DocumentAccessCapability.manifest.config_fields}
    assert fields["attachments"].default is True
    assert fields["team_documents"].default is True
    config = DocumentAccessConfig()
    assert (config.attachments, config.team_documents) == (True, True)


@pytest.mark.asyncio
async def test_validate_config_accepts_the_defaults() -> None:
    cap = DocumentAccessCapability()
    ctx = SaveContext(identity=_identity(), services=_full_services())
    config = DocumentAccessConfig.model_validate({})
    assert await cap.validate_config(config, {}, ctx) == config


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [False, True])
async def test_validate_config_preserves_explicit_attachment_choice(
    enabled: bool,
) -> None:
    cap = DocumentAccessCapability()
    ctx = SaveContext(identity=_identity(), services=_full_services())
    config = await cap.validate_config(
        DocumentAccessConfig(attachments=enabled), {}, ctx
    )
    assert config.attachments is enabled


def test_chat_control_document_scope_bound_to_config_libraries() -> None:
    # A pre-0.3 slice with a library scope and no bind flag stays binding
    # (upgrade validator), and binding pins the picker read-only.
    cap = DocumentAccessCapability()
    controls = cap.chat_controls(
        DocumentAccessConfig.model_validate(
            {
                "library_tag_ids": [
                    "00000000-0000-0000-0000-00000000012d",
                    "00000000-0000-0000-0000-00000000012e",
                ]
            }
        )
    )
    scope = next(c for c in controls if c.widget == "document_scope")
    assert scope.params is not None
    params = scope.params.model_dump()
    assert params["bound_library_ids"] == [
        "00000000-0000-0000-0000-00000000012d",
        "00000000-0000-0000-0000-00000000012e",
    ]
    # Bound → the libraries row shows (pinned) even without free selection.
    assert params["libraries"] is True


def test_bound_libraries_inert_while_binding_is_off() -> None:
    # The tree's value is kept but ignored when "Bind to specific libraries"
    # is off — same semantics as the legacy tool.
    cap = DocumentAccessCapability()
    config = DocumentAccessConfig.model_validate(
        {
            "bind_libraries": False,
            "library_tag_ids": [
                "00000000-0000-0000-0000-00000000012d",
                "00000000-0000-0000-0000-00000000012e",
            ],
        }
    )
    scope = next(c for c in cap.chat_controls(config) if c.widget == "document_scope")
    assert scope.params is not None
    assert scope.params.model_dump()["bound_library_ids"] is None


def test_chat_controls_each_toggle_hides_its_widget() -> None:
    cap = DocumentAccessCapability()
    # Legacy single-toggle slices map onto the split library/document toggles.
    config = DocumentAccessConfig.model_validate({"show_document_scope_control": False})
    assert "document_scope" not in _widgets(cap.chat_controls(config))
    all_off = DocumentAccessConfig.model_validate(
        {
            "show_library_selection": False,
            "show_document_selection": False,
            "attachments": False,
            "show_search_policy_control": False,
            "show_rag_scope_control": False,
        }
    )
    assert cap.chat_controls(all_off) == []


def test_chat_controls_config_values_become_picker_defaults() -> None:
    cap = DocumentAccessCapability()
    config = DocumentAccessConfig.model_validate(
        {"search_policy": "strict", "default_rag_scope": "corpus_only"}
    )
    controls = {c.widget: c for c in cap.chat_controls(config)}
    assert controls["search_policy"].params is not None
    assert controls["search_policy"].params.model_dump()["default"] == "strict"
    assert controls["rag_scope"].params is not None
    assert controls["rag_scope"].params.model_dump()["default"] == "corpus_only"


# ---------------------------------------------------------------------------
# Scope precedence — capability seam (turn_option ⊆ capability_config)
# ---------------------------------------------------------------------------


def test_narrow_scope_ids_primitive() -> None:
    # inner empty → inherit outer
    assert narrow_scope_ids(
        [
            "00000000-0000-0000-0000-00000000012d",
            "00000000-0000-0000-0000-00000000012e",
        ],
        None,
    ) == [
        "00000000-0000-0000-0000-00000000012d",
        "00000000-0000-0000-0000-00000000012e",
    ]
    # outer empty (unbounded) → keep inner
    assert narrow_scope_ids(None, ["00000000-0000-0000-0000-00000000012d"]) == [
        "00000000-0000-0000-0000-00000000012d"
    ]
    # both present → intersection, order of inner preserved
    assert narrow_scope_ids(
        [
            "00000000-0000-0000-0000-00000000012d",
            "00000000-0000-0000-0000-00000000012e",
            "00000000-0000-0000-0000-00000000012f",
        ],
        [
            "00000000-0000-0000-0000-00000000012f",
            "00000000-0000-0000-0000-00000000012d",
            "00000000-0000-0000-0000-000000000131",
        ],
    ) == [
        "00000000-0000-0000-0000-00000000012f",
        "00000000-0000-0000-0000-00000000012d",
    ]


@pytest.mark.asyncio
async def test_tool_adds_only_the_turn_pick_to_the_runtime_scope() -> None:
    cap = DocumentAccessCapability()
    port = _FakePort(hits=(_hit("d1"),))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={
            "library_tag_ids": [
                "00000000-0000-0000-0000-00000000012d",
                "00000000-0000-0000-0000-00000000012e",
                "00000000-0000-0000-0000-000000000130",
            ],
            "document_uids": [
                "00000000-0000-0000-0000-000000000132",
                "00000000-0000-0000-0000-000000000133",
            ],
        },
        turn_options={
            "library_tag_ids": [
                "00000000-0000-0000-0000-00000000012d",
                "00000000-0000-0000-0000-000000000130",
                "00000000-0000-0000-0000-000000000131",
            ]
        },
    )

    message = await _invoke_tool(cap, ctx)

    # The runtime binds the configured selection to the port (it knows which
    # spaces it narrows); the tool only adds the turn's pick, unions intact.
    assert port.calls[0]["document_scope"] == DocumentScope.from_ids(
        [
            "00000000-0000-0000-0000-00000000012d",
            "00000000-0000-0000-0000-000000000130",
            "00000000-0000-0000-0000-000000000131",
        ]
    )
    # sources ride the tool artifact for the chat Sources panel.
    assert message.artifact.tool_ref == DOCUMENT_ACCESS_TOOL_REF
    assert message.artifact.sources[0].uid == "d1"
    payload = json.loads(message.content)
    assert payload["hits"][0]["uid"] == "d1"
    assert message.artifact.blocks[0].data == payload


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "folder_path,is_attachment",
    [("Engineering / Guides", False), (None, False), (None, True)],
)
async def test_search_tool_json_preserves_verified_citation_provenance(
    folder_path, is_attachment
) -> None:
    cap = DocumentAccessCapability()
    hit = _hit("d1").model_copy(
        update={
            "file_name": "Current name.pdf",
            "folder_path": folder_path,
            "is_attachment": is_attachment,
            "file_path": "/tmp/internal-source",
        }
    )
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=_FakePort(hits=(hit,))),
        config={},
    )
    message = await _invoke_tool(cap, ctx)
    payload = json.loads(message.content)
    citation = payload["hits"][0]
    assert (
        citation["file_name"],
        citation["folder_path"],
        citation["is_attachment"],
    ) == ("Current name.pdf", folder_path, is_attachment)
    assert "file_path" not in citation
    assert message.artifact.blocks[0].data == payload
    assert message.artifact.sources == (hit,)


@pytest.mark.asyncio
async def test_search_policy_enforced_only_when_picker_hidden() -> None:
    """With the search-policy picker shown, the configured policy is only the
    picker's default (the port gets None and the per-turn RuntimeContext value
    wins in the adapter); with the picker hidden, it is enforced as-is."""

    cap = DocumentAccessCapability()

    port = _FakePort(hits=(_hit("d1"),))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={"search_policy": "strict", "show_search_policy_control": True},
    )
    await _invoke_tool(cap, ctx)
    assert port.calls[0]["search_policy"] is None

    port = _FakePort(hits=(_hit("d1"),))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={"search_policy": "strict", "show_search_policy_control": False},
    )
    await _invoke_tool(cap, ctx)
    assert port.calls[0]["search_policy"] == "strict"


@pytest.mark.asyncio
async def test_unbound_library_scope_not_applied_at_search_time() -> None:
    """With `bind_libraries` off, the stored tree selection is inert — the
    port must not receive it as a scope (legacy-tool semantics)."""

    cap = DocumentAccessCapability()
    port = _FakePort(hits=(_hit("d1"),))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={
            "bind_libraries": False,
            "library_tag_ids": [
                "00000000-0000-0000-0000-00000000012d",
                "00000000-0000-0000-0000-00000000012e",
            ],
        },
    )
    await _invoke_tool(cap, ctx)
    assert port.calls[0]["document_scope"] == DocumentScope()


@pytest.mark.asyncio
async def test_dataset_pointer_hit_excluded_from_sources_but_kept_for_the_model() -> (
    None
):
    """
    A dataset-pointer chunk (RAG-DATASET-DISCOVERY-RFC.md) carries no real
    content — the model must still see it to know to pivot to the tabular
    tool, but it must never be shown to the user as a citable source. Found
    live (2026-07-19): a SQL-derived answer was "citing" the pointer's raw
    anti-injection template text in the chat Sources panel.
    """
    pointer_hit = VectorSearchHit(
        uid="dataset-1",
        title="Some dataset",
        content="[DATASET POINTER — descriptive data ...]",
        score=0.5,
        type="csv",
        chunk_kind=DATASET_POINTER_CHUNK_KIND,
    )
    real_hit = _hit("d1")
    cap = DocumentAccessCapability()
    port = _FakePort(hits=(pointer_hit, real_hit))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={},
        turn_options={},
    )

    message = await _invoke_tool(cap, ctx)

    # The model still sees both hits — it needs the pointer to pivot.
    assert "DATASET POINTER" in message.content
    # Only the real content hit is citable as a source.
    assert [hit.uid for hit in message.artifact.sources] == ["d1"]
    assert message.artifact.blocks[1].document_context_uids == ["d1"]


@pytest.mark.asyncio
async def test_low_relevance_hit_excluded_from_sources_by_default_score_ratio() -> None:
    """
    A real (non-pointer) hit that scores far below the best hit in the same
    call is noise relative to the strongest match, not a citable basis for
    the answer. Found live (2026-07-19): near-zero-relevance paragraphs from
    an unrelated document were cited as "sources" for a SQL-derived answer.
    """
    strong = _hit("d1", score=0.5)
    noise = _hit("d2", score=0.05)  # 10% of the top score — well under default 50%
    cap = DocumentAccessCapability()
    port = _FakePort(hits=(strong, noise))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={},
        turn_options={},
    )

    message = await _invoke_tool(cap, ctx)

    # The model still sees both hits.
    assert "d1" in message.content and "d2" in message.content
    # Only the strong hit clears the default 0.5 ratio.
    assert [hit.uid for hit in message.artifact.sources] == ["d1"]
    assert message.artifact.blocks[1].document_context_uids == ["d1", "d2"]


@pytest.mark.asyncio
async def test_min_source_score_ratio_is_configurable_per_instance() -> None:
    """
    `min_source_score_ratio` is agent-creation config (a real `FieldSpec`), not
    a hardcoded constant — an operator who wants a more permissive Sources
    panel can lower it per instance.
    """
    strong = _hit("d1", score=0.5)
    noise = _hit("d2", score=0.05)
    cap = DocumentAccessCapability()
    port = _FakePort(hits=(strong, noise))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={"min_source_score_ratio": 0.01},
        turn_options={},
    )

    message = await _invoke_tool(cap, ctx)

    # A permissive ratio lets the previously-excluded hit through.
    assert {hit.uid for hit in message.artifact.sources} == {"d1", "d2"}


# ---------------------------------------------------------------------------
# Capability scope narrowing and local-search failure contract
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_search_failure_is_an_error_artifact() -> None:
    port = _FakePort(error=DocumentPortCallError("search failed"))
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={"attachments": False},
    )
    message = await _invoke_tool(cap, ctx)
    assert message.artifact.is_error is True
    assert "Knowledge Flow" in message.content
    assert message.artifact.sources == ()


@pytest.mark.asyncio
async def test_tool_passes_the_turn_pick_without_the_stored_binding() -> None:
    port = _FakePort()
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={
            "attachments": False,
            "bind_libraries": True,
            "library_tag_ids": [
                "00000000-0000-0000-0000-00000000012d",
                "00000000-0000-0000-0000-00000000012e",
                "00000000-0000-0000-0000-000000000130",
            ],
            "document_uids": [
                "00000000-0000-0000-0000-000000000132",
                "00000000-0000-0000-0000-000000000133",
            ],
        },
        turn_options={
            "library_tag_ids": [
                "00000000-0000-0000-0000-00000000012d",
                "00000000-0000-0000-0000-000000000130",
            ]
        },
    )
    await _invoke_tool(cap, ctx)
    assert port.calls[0]["document_scope"] == DocumentScope.from_ids(
        [
            "00000000-0000-0000-0000-00000000012d",
            "00000000-0000-0000-0000-000000000130",
        ]
    )


@pytest.mark.asyncio
async def test_team_documents_only_never_reaches_attachments() -> None:
    cap = DocumentAccessCapability()
    port = _FakePort(hits=(_hit("d1"),))
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config={"attachments": False},
    )
    await _invoke_tool(cap, ctx)

    assert port.calls[0]["include_attachments"] is False
    assert port.calls[0]["include_team_documents"] is True
    widgets = _widgets(cap.chat_controls(DocumentAccessConfig(attachments=False)))
    assert "attach_files" not in widgets
    assert "document_scope" in widgets


@pytest.mark.asyncio
async def test_stored_binding_is_inert_without_team_documents() -> None:
    cap = DocumentAccessCapability()
    port = _FakePort(hits=(_hit("d1"),))
    stored = {
        "attachments": True,
        "team_documents": False,
        "bind_libraries": True,
        "library_tag_ids": ["00000000-0000-0000-0000-00000000012d"],
    }
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=port),
        config=stored,
    )
    await _invoke_tool(cap, ctx)

    # No space documents: no corpus, wherever the agent runs; the runtime scope
    # is empty and the tool adds no selection of its own.
    assert port.calls[0]["document_scope"] == DocumentScope()
    assert port.calls[0]["include_team_documents"] is False
    config = DocumentAccessConfig.model_validate(stored)
    assert "document_scope" not in _widgets(cap.chat_controls(config))
    # Kept in storage for when team documents is turned back on.
    assert config.model_dump()["library_tag_ids"] == [
        "00000000-0000-0000-0000-00000000012d"
    ]


def _rag_params(config: DocumentAccessConfig) -> dict[str, Any]:
    control = next(
        c
        for c in DocumentAccessCapability().chat_controls(config)
        if c.widget == "rag_scope"
    )
    assert control.params is not None
    return control.params.model_dump()


def test_rag_scope_offers_every_choice_with_team_documents() -> None:
    params = _rag_params(DocumentAccessConfig(default_rag_scope="corpus_only"))
    assert params["options"] is None
    assert params["default"] == "corpus_only"


@pytest.mark.parametrize("default", ["corpus_only", "hybrid", "general_only"])
def test_rag_scope_offers_document_only_with_attachments(default: str) -> None:
    params = _rag_params(
        DocumentAccessConfig(
            attachments=True, team_documents=False, default_rag_scope=default
        )
    )
    assert params["options"] is None
    assert params["default"] == default


# ---------------------------------------------------------------------------
# Privacy contract — token + binding never reach the capability
# ---------------------------------------------------------------------------


def test_adapter_keeps_binding_and_token_private(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(adapters_module, "VectorSearchClient", lambda **_kw: object())
    binding = _binding(access_token="secret-token")  # nosec B106 # test fixture
    adapter = DocumentSearchAdapter(binding=binding, settings=_settings())

    # No PUBLIC attribute exposes the binding/token/client — all private.
    public = [name for name in vars(adapter) if not name.startswith("_")]
    assert public == []

    # The capability receives neither the private binding nor infrastructure clients.
    services = RuntimeServices(document_search=adapter)
    ctx = build_capability_context(
        DocumentAccessCapability(),
        identity=_identity(),
        services=services,
        config={},
    )
    field_names = {f.name for f in dataclasses.fields(ctx)}
    assert "token" not in field_names and "binding" not in field_names
    assert not hasattr(ctx.services, "access_token")
    assert "secret-token" not in repr(ctx.services)


# ---------------------------------------------------------------------------
# list_document_tree (summarize_document split out into its own capability,
# document_summarize, now in the fred-capability-documents package — see its
# tests/test_capability_document_summarize.py)
# ---------------------------------------------------------------------------


def _full_services(
    tree: _FakeTreePort | None = None,
    search: DocumentSearchPort | None = None,
) -> RuntimeServices:
    return RuntimeServices(
        document_search=search or _FakePort(hits=(_hit("d1"),)),
        document_tree=tree or _FakeTreePort(),
    )


def test_missing_tree_port_omits_tree_tool() -> None:
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=RuntimeServices(document_search=_FakePort()),
        config={"attachments": False},
    )
    assert list(_capability_tools(cap, ctx)) == ["search_documents"]


def test_both_tools_registered_by_default() -> None:
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_full_services(), config={}
    )
    assert set(_capability_tools(cap, ctx)) == {
        "search_documents",
        "list_document_tree",
    }


def test_search_description_does_not_assume_reading_tools_are_bound() -> None:
    """read_document/summarize_document belong to other capabilities, often not
    selected: the search guidance must stay valid without them."""
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_full_services(), config={}
    )
    description = " ".join(
        _capability_tools(cap, ctx)["search_documents"].description.split()
    )
    assert "when read_document is available" in description
    assert "when no reading tool is available" in description
    assert "argument of a document reading tool, when one is available" in (description)


def test_team_documents_off_drops_the_tree_tool() -> None:
    """Without team documents the corpus is out of scope, and there is no
    session-attachment enumeration yet, so the listing tool is not registered."""

    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=_full_services(),
        config={"attachments": True, "team_documents": False},
    )
    assert list(_capability_tools(cap, ctx)) == ["search_documents"]

    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=_full_services(),
        config={"attachments": False},
    )
    assert "list_document_tree" in _capability_tools(cap, ctx)


@pytest.mark.asyncio
async def test_tree_tool_carries_the_turn_document_selection() -> None:
    """A document-level pick must prune the listing too - not only the search.
    Selecting one file and being handed the whole corpus is what sent the model
    back to asking which document was meant."""

    tree_port = _FakeTreePort()
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=_full_services(tree=tree_port),
        config={},
        turn_options={"document_uids": ["00000000-0000-0000-0000-000000000132"]},
    )

    await _invoke_named_tool(cap, ctx, "list_document_tree", {})

    assert tree_port.calls[0]["document_scope"] == DocumentScope.from_ids(
        document_ids=["00000000-0000-0000-0000-000000000132"]
    )


@pytest.mark.asyncio
async def test_tree_tool_scopes_by_bound_libraries_and_clamps_budget() -> None:
    tree_port = _FakeTreePort()
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=_full_services(tree=tree_port),
        config={
            "bind_libraries": True,
            "library_tag_ids": [
                "00000000-0000-0000-0000-00000000012d",
                "00000000-0000-0000-0000-00000000012e",
            ],
        },
    )

    message = await _invoke_named_tool(
        cap,
        ctx,
        "list_document_tree",
        {"folder_id": "00000000-0000-0000-0000-00000000012d", "max_chars": 50},
    )

    call = tree_port.calls[0]
    assert call["folder_id"] == "00000000-0000-0000-0000-00000000012d"
    # The hard binding is the runtime's port scope, not a tool-side filter.
    assert call["document_scope"] == DocumentScope()
    assert call["limit"] == 1000
    assert message.content == "(empty)"
    assert message.artifact.tool_ref == "list_document_tree"
    assert message.artifact.is_error is False
    # CAPAB-02: the tree text must also live in `blocks` — a Graph agent's
    # plain-dict invocation keeps only the artifact half of a
    # `content_and_artifact` return (`_adapt_capability_tool_for_graph`), so an
    # artifact with no payload would silently lose the tree for a Graph node.
    assert message.artifact.blocks[0].text == message.content


@pytest.mark.asyncio
async def test_tree_metadata_and_incomplete_notice_reach_both_carriers() -> None:
    result = DocumentTreeResult.model_validate(
        {
            "spaces": [
                {"space_id": "00000000-0000-0000-0000-000000000001", "name": "Docs"}
            ],
            "documents": [
                {
                    "space_id": "00000000-0000-0000-0000-000000000001",
                    "document_uid": "00000000-0000-0000-0000-000000000002",
                    "folder_id": None,
                    "name": "Report.pdf",
                    "mime": "application/pdf",
                    "added_at": "2026-10-12T09:00:00+00:00",
                }
            ],
            "truncated": True,
        }
    )
    tree = '{"folder":"Docs"}\n  {"uid":"00000000-0000-0000-0000-000000000002","name":"Report.pdf","mime":"application/pdf","added_to_kb":"2026-10-12T09:00:00+00:00"}'
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=_full_services(tree=_FakeTreePort(result=result)),
        config={},
    )
    message = await _invoke_named_tool(cap, ctx, "list_document_tree", {})
    assert (
        message.content
        == "Listing incomplete: omitted documents may be more recent.\n" + tree
    )
    assert message.artifact.blocks[0].text == message.content
    assert not message.artifact.is_error


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "requested,expected", [(None, 20_000), (50, 500), (999_999, 60_000)]
)
async def test_tree_tool_clamps_render_budget_locally(
    monkeypatch, requested, expected
) -> None:
    from fred_capability_document_access import capability as module

    budgets = []

    def render(root, *, max_chars):
        budgets.append(max_chars)
        return "(empty)", False

    monkeypatch.setattr(module, "render_tree", render)
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_full_services(), config={}
    )
    await _invoke_named_tool(
        cap,
        ctx,
        "list_document_tree",
        {} if requested is None else {"max_chars": requested},
    )
    assert budgets == [expected]


def test_tree_manifest_and_model_schema_expose_only_navigation() -> None:
    cap = DocumentAccessCapability()
    assert cap.manifest.version == "0.4.2"
    ctx = build_capability_context(
        cap, identity=_identity(), services=_full_services(), config={}
    )
    tool = _capability_tools(cap, ctx)["list_document_tree"]
    assert set(tool.args) == {"folder_id", "max_chars"}


@pytest.mark.asyncio
async def test_tree_tool_failure_returns_is_error_result() -> None:
    """A Knowledge Flow failure must surface as an `is_error` tool result with
    actionable detail — never a raised exception (Kea #1801)."""

    tree_port = _FakeTreePort(
        error=DocumentPortCallError("upstream boom", status_code=503)
    )
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_full_services(tree=tree_port), config={}
    )

    message = await _invoke_named_tool(cap, ctx, "list_document_tree", {})

    assert message.artifact.failure == ToolFailure(
        code=ToolFailureCode.service_busy, status=503
    )
    assert "HTTP 503" in message.content
    # CAPAB-02: the diagnostic must also live in `blocks` — a Graph agent's
    # plain-dict invocation keeps only the artifact half of a
    # `content_and_artifact` return, so an artifact with `is_error=True` but
    # no message tells a Graph node THAT it failed but not WHY.
    assert message.artifact.blocks[0].text == message.content
    assert "list the document tree" in message.content


@pytest.mark.asyncio
async def test_search_tool_failure_returns_is_error_result() -> None:
    """The same contract as `list_document_tree`, for the most-used RAG tool.

    Observed live as an expired-token 401 (#2073 Item 3): this tool had no
    try/except, so the exception escaped the default ToolNode handler and took
    the whole turn down with a raw `401 Unauthorized` and an empty error detail,
    while its siblings degraded gracefully on the identical failure.
    """

    port = _FakePort(error=DocumentPortCallError("expired token", status_code=401))
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_full_services(search=port), config={}
    )

    message = await _invoke_named_tool(cap, ctx, "search_documents", {"question": "q"})

    assert message.artifact.failure == ToolFailure(
        code=ToolFailureCode.authentication_required, status=401
    )
    assert "HTTP 401" in message.content
    assert "search documents" in message.content
    # CAPAB-02: the diagnostic must reach a Graph node too, which keeps only
    # the artifact half of a `content_and_artifact` return.
    assert message.artifact.blocks[0].text == message.content


@pytest.mark.asyncio
@pytest.mark.parametrize("wrapped", [False, True], ids=["direct", "wrapped"])
async def test_search_authority_loss_escapes_instead_of_becoming_an_artifact(
    wrapped: bool,
) -> None:
    stop = AuthorityLostError()
    error: Exception = stop
    if wrapped:
        try:
            raise stop
        except AuthorityLostError as exc:
            try:
                raise DocumentPortCallError("port wrapper") from exc
            except DocumentPortCallError as wrapper:
                error = wrapper
    port = _FakePort(error=error)
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap, identity=_identity(), services=_full_services(search=port), config={}
    )

    with pytest.raises(AuthorityLostError):
        await _invoke_named_tool(cap, ctx, "search_documents", {"question": "q"})


# ---------------------------------------------------------------------------
# Multiple tools from one capability — proven via assembly (RFC §10)
# ---------------------------------------------------------------------------


class _TwoToolConfig(BaseModel):
    pass


class _TwoToolMiddleware(AgentMiddleware):
    def __init__(self) -> None:
        super().__init__()

        @tool
        def alpha_tool(x: str) -> str:
            """First tool."""
            return x

        @tool
        def beta_tool(y: str) -> str:
            """Second tool."""
            return y

        self.tools = [alpha_tool, beta_tool]


class _TwoToolCapability(AgentCapability[_TwoToolConfig, _TwoToolConfig, EmptyModel]):
    manifest = CapabilityManifest(
        id="two_tool_probe",
        version="1.0.0",
        name="cap.two_tool.name",
        description="cap.two_tool.description",
        icon="extension",
    )
    ConfigModel = _TwoToolConfig

    def middleware(
        self, ctx: CapabilityContext[_TwoToolConfig, EmptyModel]
    ) -> list[AgentMiddleware]:
        return [_TwoToolMiddleware()]


def test_multiple_tools_from_one_capability_assemble() -> None:
    registry = CapabilityRegistry()
    registry.register(_TwoToolCapability())
    ctx = build_capability_context(
        registry.capability("two_tool_probe"),
        identity=_identity(),
        services=RuntimeServices(),
        config={},
    )
    block = build_capability_agent_block(registry, {"two_tool_probe": ctx})

    tool_names = {
        getattr(t, "name", None)
        for mw in block.middleware
        for t in (getattr(mw, "tools", None) or [])
    }
    assert {"alpha_tool", "beta_tool"} <= tool_names


def test_copy_to_another_scope_drops_the_library_restriction_switch() -> None:
    # Copied with its list emptied, a switch left on would hide the chat's
    # library picker while restricting nothing.
    stored = DocumentAccessConfig(
        bind_libraries=True,
        library_tag_ids=["00000000-0000-0000-0000-000000000134"],
        default_top_k=5,
    )
    copied = reset_scope_private(stored)
    assert copied.bind_libraries is False
    assert copied.library_tag_ids == []
    assert copied.default_top_k == 5


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "config,refused",
    [
        ({"bind_libraries": True, "library_tag_ids": [str(UUID(int=201))]}, True),
        ({"library_tag_ids": [str(UUID(int=201))]}, True),
        ({"bind_libraries": True}, True),
        ({"document_uids": [str(UUID(int=101))]}, True),
        ({"document_uids": []}, True),
        ({}, False),
        ({"bind_libraries": False, "library_tag_ids": [str(UUID(int=201))]}, False),
        (
            {
                "team_documents": False,
                "bind_libraries": True,
                "library_tag_ids": [str(UUID(int=201))],
                "document_uids": [str(UUID(int=101))],
            },
            False,
        ),
    ],
)
async def test_export_preserves_active_corpus_semantics(config, refused) -> None:
    capability = DocumentAccessCapability()
    request = CapabilityConfigExportRequest(
        config=StoredCapabilityConfig(
            schema_version=capability.manifest.version,
            config={**config, "default_top_k": 5},
        ),
        space_id="source",
        agent_instance_id="original",
    )
    if refused:
        with pytest.raises(CapabilityCopyRejectedError, match="source corpus"):
            await prepare_capability_export(capability, request)
    else:
        exported = await prepare_capability_export(capability, request)
        portable = DocumentAccessConfig.model_validate(exported.config)
        assert portable.bind_libraries is False
        assert portable.library_tag_ids == []
        assert portable.document_uids is None
        assert portable.default_top_k == 5
        assert portable.team_documents is config.get("team_documents", True)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stored",
    [
        {"bind_libraries": True, "library_tag_ids": [str(UUID(int=201))]},
        {"document_uids": [str(UUID(int=101))]},
        {"bind_libraries": True},
        {"document_uids": []},
    ],
)
async def test_validate_config_accepts_weaver_selections_including_empty(
    stored: dict[str, Any],
) -> None:
    cap = DocumentAccessCapability()
    config = DocumentAccessConfig.model_validate(stored)
    assert (
        await cap.validate_config(
            config, {}, SaveContext(identity=_identity(), services=_full_services())
        )
        == config
    )


def test_invalid_weaver_identifiers_are_rejected() -> None:
    from fred_capability_document_access.capability import DocumentAccessTurnOptions

    with pytest.raises(ValueError):
        DocumentAccessConfig(document_uids=["not-a-weaver-id"])
    with pytest.raises(ValueError):
        DocumentAccessTurnOptions(library_tag_ids=["old-tag"])


@pytest.mark.asyncio
async def test_tree_truncation_notice_fits_inside_clamped_budget() -> None:
    from fred_core.documents.tree import DocumentTreeSpace

    result = DocumentTreeResult(
        spaces=(DocumentTreeSpace(space_id=UUID(int=1), name="long" * 200),)
    )
    cap = DocumentAccessCapability()
    ctx = build_capability_context(
        cap,
        identity=_identity(),
        services=_full_services(tree=_FakeTreePort(result=result)),
        config={},
    )
    message = await _invoke_named_tool(
        cap, ctx, "list_document_tree", {"max_chars": 50}
    )
    assert len(message.content) <= 500
    assert message.content.startswith("Listing incomplete:")
    assert "more item(s)" in message.content
    assert message.artifact.blocks[0].text == message.content
