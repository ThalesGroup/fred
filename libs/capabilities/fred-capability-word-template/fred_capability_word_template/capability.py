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


"""`WordTemplateCapability`: the Word template engine as a Fred capability.

The model's tools (read, edit, undo, base choice), the ReAct middleware that
adds the engine's prompt and checks each model step, and the template library
configuration. A session's document is its base plus the replayed operation
log.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast

from fred_sdk.contracts.capability import (
    AgentCapability,
    AssetSlot,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
    HitlGateRequest,
    HitlSpec,
    PreparationContext,
    PreparationResult,
    PreparationSpec,
    SaveContext,
    SidePanelSpec,
    UploadedFile,
)
from fred_sdk.contracts.models import FieldSpec, UIHints
from langchain.agents.middleware import AgentMiddleware
from langchain_core.tools import BaseTool
from pydantic import ValidationError
from sqlalchemy import Table, column, func, insert, literal, select, true
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.sql import Select

from fred_capability_word_template.analysis import analysis_messages, parse_analysis
from fred_capability_word_template.config import (
    TEMPLATE_LIBRARY_SLOT,
    WordTemplateConfig,
    resolve_library,
)
from fred_capability_word_template.config import (
    normalized as normalize_template_label,
)
from fred_capability_word_template.docmap import build_map, render_map, render_parts
from fred_capability_word_template.documents import (
    Documents,
)
from fred_capability_word_template.images import batch_image_ids
from fred_capability_word_template.middleware import (
    PREFLIGHT,
    WordTemplateMiddleware,
)
from fred_capability_word_template.operations import (
    normalized,
    parse_operation,
)
from fred_capability_word_template.router import build_router
from fred_capability_word_template.store import (
    WORD_TEMPLATE_CAPABILITY_ID,
    WordTemplateAnalysis,
    WordTemplateAsset,
    WordTemplateBatch,
    WordTemplateImage,
    WordTemplateSession,
    WordTemplateSnapshot,
    get_word_template_store,
)
from fred_capability_word_template.tools import (
    build_tools,
)

logger = logging.getLogger(__name__)

_MAX_VERSION_ASSET_BYTES = 96 * 1024 * 1024
_MAX_VERSION_JOURNAL_BYTES = 192 * 1024 * 1024
_MAX_VERSION_BATCHES = 10000


def _used_batch_images(operations: Sequence[bytes]) -> set[str]:
    return batch_image_ids(json.loads(batch) for batch in operations)


def _replay_checkpoint(
    base: bytes,
    batches: Sequence[str],
    images: Mapping[str, str],
    assets: Mapping[str, bytes],
) -> bytes:
    from fred_capability_word_template.operations import replay

    decoded = {digest: json.loads(assets[digest]) for digest in set(batches)}
    return replay(
        base,
        [decoded[digest] for digest in batches],
        {image_id: assets[digest] for image_id, digest in images.items()},
    )


def _analysis_input(content: bytes) -> tuple[str, str]:
    doc_map = build_map(content)
    return render_map(doc_map), render_parts(doc_map)[:3000]


class WordTemplateCapability(
    AgentCapability[WordTemplateConfig, WordTemplateConfig, EmptyModel]
):
    """Fill and write a configured Word template in chat. The use case - tone,
    sources, what to ask - lives in each agent's own system prompt, never
    here."""

    conversation_state_tables = (
        "cap_word_template_sessions",
        "cap_word_template_batches",
        "cap_word_template_images",
    )
    conversation_cleanup_tables = (
        "cap_word_template_snapshots",
        "cap_word_template_assets",
    )
    conversation_export = (
        "document.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )

    async def conversation_state_keys(
        self, connection: AsyncConnection, session_id: str
    ) -> Mapping[tuple[str, str], Sequence[str]] | None:
        base = await connection.scalar(
            select(WordTemplateSession.base_sha256).where(
                WordTemplateSession.session_id == session_id
            )
        )
        if base is None:
            return None
        batches = (
            await connection.execute(
                select(WordTemplateBatch.operations_sha256, WordTemplateAsset.size)
                .outerjoin_from(
                    WordTemplateBatch,
                    WordTemplateAsset,
                    (WordTemplateAsset.session_id == WordTemplateBatch.session_id)
                    & (WordTemplateAsset.sha256 == WordTemplateBatch.operations_sha256),
                )
                .where(WordTemplateBatch.session_id == session_id)
                .limit(_MAX_VERSION_BATCHES + 1)
            )
        ).all()
        if any(size is None for _, size in batches):
            raise ValueError("editing_version_unavailable")
        if (
            len(batches) > _MAX_VERSION_BATCHES
            or sum(size for _, size in batches) > _MAX_VERSION_JOURNAL_BYTES
        ):
            raise ValueError("editing_version_limit")
        batch_digests = {digest for digest, _ in batches}
        digests = {base}
        operations = await connection.scalars(
            select(WordTemplateAsset.content).where(
                WordTemplateAsset.session_id == session_id,
                WordTemplateAsset.sha256.in_(batch_digests),
            )
        )
        used = await asyncio.to_thread(_used_batch_images, operations.all())
        if used:
            image_digests = (
                await connection.scalars(
                    select(WordTemplateImage.sha256).where(
                        WordTemplateImage.session_id == session_id,
                        WordTemplateImage.image_id.in_(used),
                    )
                )
            ).all()
            if len(image_digests) != len(used):
                raise ValueError("editing_version_unavailable")
            digests.update(image_digests)
        scope = (
            WordTemplateAsset.session_id == session_id,
            WordTemplateAsset.sha256.in_(digests),
        )
        count, size = (
            await connection.execute(
                select(func.count(), func.sum(WordTemplateAsset.size)).where(*scope)
            )
        ).one()
        if count != len(digests):
            raise ValueError("editing_version_unavailable")
        if size > _MAX_VERSION_ASSET_BYTES:
            raise ValueError("editing_version_limit")
        return {(WordTemplateImage.__tablename__, "image_id"): sorted(used)}

    async def copy_conversation_version_assets(
        self,
        connection: AsyncConnection,
        source_session_id: str,
        target_session_id: str,
        versions: Select[tuple[Any]],
        max_bytes: int,
    ) -> int:
        states = versions.subquery()
        base = states.c.state[WordTemplateSession.__tablename__][0][
            "base_sha256"
        ].astext
        images = (
            func.jsonb_array_elements(states.c.state[WordTemplateImage.__tablename__])
            .table_valued(column("value", JSONB))
            .lateral()
        )
        batches = (
            func.jsonb_array_elements(states.c.state[WordTemplateBatch.__tablename__])
            .table_valued(column("value", JSONB))
            .lateral()
        )
        required = (
            select(base.label("sha256"))
            .union(
                select(images.c.value["sha256"].astext).select_from(
                    states.join(images, true())
                ),
                select(batches.c.value["operations_sha256"].astext).select_from(
                    states.join(batches, true())
                ),
            )
            .subquery()
        )
        scope = (
            WordTemplateAsset.session_id == source_session_id,
            WordTemplateAsset.sha256.in_(select(required.c.sha256)),
        )
        count, size = (
            await connection.execute(
                select(
                    func.count(),
                    func.coalesce(func.sum(WordTemplateAsset.size), 0),
                ).where(*scope)
            )
        ).one()
        if count != await connection.scalar(select(func.count()).select_from(required)):
            raise ValueError("editing_version_unavailable")
        if size > max_bytes:
            raise ValueError("editing_version_limit")
        table = cast(Table, WordTemplateAsset.__table__)
        await connection.execute(
            insert(table).from_select(
                ["session_id", "sha256", "content", "size", "retained"],
                select(
                    literal(target_session_id),
                    WordTemplateAsset.sha256,
                    WordTemplateAsset.content,
                    WordTemplateAsset.size,
                    literal(True),
                ).where(*scope),
            )
        )
        return size

    async def render_conversation_version(
        self, session_id: str, state: Mapping[str, Any]
    ) -> bytes | None:
        bases = state.get("cap_word_template_sessions", [])
        base = bases[0].get("base_sha256") if bases else None
        if not base:
            return None
        batches = sorted(
            state.get("cap_word_template_batches", []), key=lambda row: row["seq"]
        )
        image_digests = {
            row["image_id"]: row["sha256"]
            for row in state.get("cap_word_template_images", [])
        }
        batch_digests: list[str] = []
        for batch in batches:
            digest = batch.get("operations_sha256")
            if not isinstance(digest, str):
                return None
            batch_digests.append(digest)
        digests = {base, *image_digests.values(), *batch_digests}
        assets = await get_word_template_store().get_assets(session_id, digests)
        if len(assets) != len(digests):
            return None
        if (
            sum(len(assets[digest]) for digest in batch_digests)
            > _MAX_VERSION_JOURNAL_BYTES
        ):
            return None
        return await asyncio.to_thread(
            _replay_checkpoint, assets[base], batch_digests, image_digests, assets
        )

    manifest = CapabilityManifest(
        id=WORD_TEMPLATE_CAPABILITY_ID,
        version="0.1.2",
        name="capability.word_template.name",
        description="capability.word_template.description",
        icon="description",
        config_fields=[
            # Owned by the frontend plugin's custom widget (upload + names).
            FieldSpec(
                key="template_library",
                type="array",
                title="capability.word_template.fields.template_library.title",
                description=(
                    "capability.word_template.fields.template_library.description"
                ),
                required=False,
                ui=UIHints(widget="word_template_library"),
            ),
        ],
        assets=[
            # One file per NEW library entry, same order. min_count=0: an
            # ordinary edit with no re-upload must pass the slot gate.
            AssetSlot(
                key=TEMPLATE_LIBRARY_SLOT,
                accepted_types=[".docx"],
                min_count=0,
                max_count=8,
            ),
        ],
        preparation=PreparationSpec(
            asset_slots=(TEMPLATE_LIBRARY_SLOT,),
            min_assets=1,
            activation_field="preparation_hashes",
            config_fields=("preparation_hashes", "template_labels"),
            asset_sha256_field="preparation_hashes",
            parallel_assets=True,
            public_config_fields=("preparation_hashes", "template_labels"),
            rules_version="1",
            timeout_seconds=3600,
        ),
        side_panels=[SidePanelSpec(widget="word_template_pane")],
        router=build_router(),
        # The guards and prompt fragments are ReAct middleware: a Graph agent
        # would get the tools unguarded.
        execution_models=("react",),
        tables=[
            WordTemplateSession,
            WordTemplateBatch,
            WordTemplateAnalysis,
            WordTemplateSnapshot,
            WordTemplateAsset,
            WordTemplateImage,
        ],
    )
    ConfigModel = WordTemplateConfig

    @classmethod
    def migrations_location(cls) -> str:
        return str(Path(__file__).resolve().parent / "word_template_migrations")

    async def prepare(self, ctx: PreparationContext) -> PreparationResult:
        """Analyse the saved library on the shared preparation worker."""
        if ctx.text is None:
            raise RuntimeError("Knowledge Flow text model is unavailable")
        hashes = ctx.work.config.get("preparation_hashes")
        if (
            not isinstance(hashes, list)
            or len(hashes) != 1
            or not isinstance(hashes[0], str)
            or len(ctx.work.assets) != 1
        ):
            raise ValueError("Word template preparation assets are incomplete")
        prefix = f"capability-results/{ctx.work.preparation_id}/{ctx.work.attempt}/"
        expected, asset = str(hashes[0]), ctx.work.assets[0]
        if asset.slot_key != TEMPLATE_LIBRARY_SLOT or expected != asset.sha256:
            raise ValueError("Word template preparation asset mismatch")
        content = await ctx.assets.read(asset.asset_id)
        if hashlib.sha256(content).hexdigest() != expected:
            raise ValueError("Word template preparation asset changed")
        template_map, parts = await asyncio.to_thread(_analysis_input, content)
        messages = analysis_messages(template_map, parts)
        answer = await ctx.text.complete(
            str(messages[0].content), str(messages[1].content)
        )
        analysis = parse_analysis(answer).model_dump(mode="json")
        await ctx.artifacts.write(prefix + f"template-{expected}.docx", content)
        reference = prefix + f"analysis-{asset.asset_id}.json"
        await ctx.artifacts.write(
            reference, json.dumps({expected: analysis}).encode("utf-8")
        )
        return PreparationResult(reference=reference)

    async def combine_preparations(
        self, ctx: PreparationContext, results: Sequence[PreparationResult]
    ) -> PreparationResult:
        hashes = ctx.work.config.get("preparation_hashes")
        if (
            not isinstance(hashes, list)
            or len(hashes) != len(results)
            or any(not isinstance(sha, str) for sha in hashes)
        ):
            raise ValueError("Word template preparation results are incomplete")
        hashes = [str(sha) for sha in hashes]
        if ctx.work.owner_kind == "platform":
            labels = ctx.work.config.get("template_labels")
            if (
                not isinstance(labels, list)
                or len(labels) != len(hashes)
                or any(
                    not isinstance(label, str) or not label.strip() for label in labels
                )
                or len({normalize_template_label(str(label)) for label in labels})
                != len(labels)
            ):
                raise ValueError("Word template platform labels are incomplete")
        prefix = f"capability-results/{ctx.work.preparation_id}/{ctx.work.attempt}/"
        analyses: dict[str, object] = {}
        for expected, result in zip(hashes, results):
            if not result.reference.startswith(prefix + "analysis-"):
                raise ValueError("Word template analysis reference is invalid")
            content = json.loads(await ctx.artifacts.read(result.reference))
            if list(content) != [expected]:
                raise ValueError("Word template analysis hash mismatch")
            analyses.update(content)
        reference = prefix + "analyses.json"
        await ctx.artifacts.write(reference, json.dumps(analyses).encode("utf-8"))
        return PreparationResult(
            reference=reference, summary=f"Analysed {len(analyses)} Word templates"
        )

    async def validate_config(
        self,
        config: WordTemplateConfig,
        uploads: Mapping[str, list[UploadedFile]],
        ctx: SaveContext,
    ) -> WordTemplateConfig:
        """Store new library files; the shared worker analyses them."""
        files = list(uploads.get(TEMPLATE_LIBRARY_SLOT, ()))
        if config.template_library is None and not files:
            return config.model_copy(update={"preparation_hashes": None})
        library = await resolve_library(config.template_library or [], files, ctx)
        hashes = [entry.sha256 for entry in library]
        if ctx.preparation_enabled and any(sha is None for sha in hashes):
            raise ValueError("Re-upload existing Word templates to enable preparation")
        return config.model_copy(
            update={
                "template_library": library or None,
                "preparation_hashes": hashes if library and all(hashes) else None,
            }
        )

    def hitl_specs(self) -> Sequence[HitlSpec]:
        """The acts the collaborator approves through the platform gate: a
        batch that changes the document's structure (removes content, or
        declares changes_template: adds a chapter, changes fixed wording),
        removing the template's unused parts, and undoing an earlier turn's edit on the
        collaborator's request. All read the call itself (and whether it was
        found refused when planned); the prompt rules stay as the second
        layer."""
        return [
            HitlSpec(
                tool="edit_document",
                require=False,
                when=_batch_changes_structure,
                question=_STRUCTURE_QUESTION,
            ),
            HitlSpec(
                tool="remove_unused_template_parts",
                require=True,
                question=_CLEANUP_QUESTION,
            ),
            HitlSpec(
                tool="undo_last_edit",
                require=False,
                when=_undo_asked_by_collaborator,
                question=_UNDO_QUESTION,
            ),
        ]

    def tools(
        self, ctx: CapabilityContext[WordTemplateConfig, EmptyModel]
    ) -> Sequence[BaseTool]:
        return build_tools(Documents(ctx))

    def middleware(
        self, ctx: CapabilityContext[WordTemplateConfig, EmptyModel]
    ) -> list[AgentMiddleware]:
        return [WordTemplateMiddleware(ctx)]


# The gate's question is fixed text (the platform renders it as is): it
# points to the agent's message, which says what exactly will change.
_STRUCTURE_QUESTION = (
    "Modifier la structure de votre document : supprimer ou "
    "déplacer du contenu, ajouter un chapitre ou un sous-chapitre, ou changer "
    "un texte fixe du "
    "modèle. Le message "
    "ci-dessus indique exactement ce qui va changer. Acceptez seulement si "
    "c'est ce que vous avez demandé."
)


_CLEANUP_QUESTION = (
    "Retirer de votre document les parties du modèle qui n'ont "
    "pas été utilisées. Le message ci-dessus indique lesquelles. Acceptez "
    "seulement si vous ne comptez plus les rédiger ; vous pourrez annuler."
)
_UNDO_QUESTION = (
    "Annuler la dernière modification de votre document, faite "
    "lors d'un échange précédent. Acceptez seulement si c'est ce que vous avez "
    "demandé."
)


def _undo_asked_by_collaborator(request: HitlGateRequest) -> bool:
    """An undo of an earlier turn's edit (declared as asked for) is approved
    by the collaborator; the middleware refuses it undeclared."""
    args = request.tool_call.get("args") or {}
    return isinstance(args, Mapping) and args.get("collaborator_asked") is True


def _parses(op: Any) -> bool:
    try:
        parse_operation(op)
    except (ValidationError, TypeError, ValueError):
        return False
    return True


def _batch_changes_structure(request: HitlGateRequest) -> bool:
    """Gate an `edit_document` batch that removes content or declares a
    change to the template (`changes_template`: fixed wording, a chapter),
    read from the call's arguments. Not gated: a malformed batch, or one found refused when the
    model planned it; the tool refuses them without changing anything, and
    the collaborator would accept them for nothing."""
    identity = getattr(request.context, "identity", None)
    planned = (
        getattr(identity, "session_id", None),
        str(request.tool_call.get("id") or ""),
    )
    if PREFLIGHT.get(planned) is not None:
        return False
    args = request.tool_call.get("args") or {}
    if not isinstance(args, Mapping):
        return False
    operations = args.get("operations")
    if not isinstance(operations, list):
        return False
    operations = [normalized(op) for op in operations]
    # An operation the engine will refuse: no approval for a batch that
    # cannot run (the collaborator would accept it for nothing).
    if not all(_parses(op) for op in operations):
        return False
    # A chapter is added only with changes_template (refused otherwise).
    return args.get("changes_template") is True or any(
        isinstance(op, Mapping)
        and str(op.get("op", "")).strip().lower() in ("remove", "move")
        for op in operations
    )
