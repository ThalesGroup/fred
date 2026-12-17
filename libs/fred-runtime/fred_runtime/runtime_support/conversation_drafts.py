# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""The drafts a conversation holds in this pod, sent with each proposed action."""

import json
import logging
from collections.abc import Sequence

from fred_sdk.contracts.capability import AgentCapability
from fred_sdk.contracts.capability.drafts import ConversationDrafts

from fred_runtime.conversation_filesystem import ConversationTextNamespacePort

logger = logging.getLogger(__name__)

# The `_meta` key of the manifest: per kind reported, the refs of its drafts.
DRAFTS_META_KEY = "fred/drafts"
# The tool `_meta` key by which a native tool asks for the manifest with its calls.
READS_DRAFTS_META_KEY = "fred/reads_drafts"
# A kind with more refs than this is left unreported.
MAX_KIND_BYTES = 32 * 1024


async def conversation_drafts(
    capabilities: Sequence[AgentCapability],
    workspace: ConversationTextNamespacePort | None,
    *,
    session_id: str,
    user_id: str,
    agent_instance_id: str,
) -> dict[str, list[str]] | None:
    """The agent's capabilities' drafts and the workspace files, by kind.

    Control Plane only spares the person a card for a draft missing here: the
    manifest grants nothing. Any failure leaves every kind unreported.
    """
    reported: list[ConversationDrafts] = []
    try:
        for capability in capabilities:
            drafts = await capability.conversation_drafts(
                session_id, user_id, agent_instance_id
            )
            if drafts is not None:
                reported.append(drafts)
        if workspace is not None:
            files = await workspace.list_metadata()
            # The runtime's own Deep mount is no workspace file.
            refs = frozenset(f.path for f in files if f.path.split("/")[0] != ".deep")
            reported.append(ConversationDrafts(kind="workspace_file", refs=refs))
    except Exception as exc:  # noqa: BLE001 - an advisory manifest never fails a call
        logger.warning(
            "event=conversation_drafts outcome=unreported error_type=%s",
            type(exc).__name__,
        )
        return None
    kinds: dict[str, set[str]] = {}
    for drafts in reported:
        kinds.setdefault(drafts.kind, set()).update(drafts.refs)
    manifest = {kind: sorted(refs) for kind, refs in kinds.items()}
    return {
        kind: refs
        for kind, refs in manifest.items()
        if len(json.dumps(refs).encode()) <= MAX_KIND_BYTES
    }
