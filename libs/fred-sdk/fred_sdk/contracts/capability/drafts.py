# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""The drafts a conversation holds in its pod, as an agent's save proposal names them."""

from typing import Literal

from pydantic import BaseModel, ConfigDict

# The draft kinds Control Plane copies from a pod, named as its proposals name them.
DraftKind = Literal["writable_document", "word_template", "workspace_file"]


class ConversationDrafts(BaseModel):
    """Every draft of one kind a conversation holds now; empty refs: none.

    A ref names a draft as the proposal does: a written document's id, a workspace
    file's path, or the conversation id for its one Word document from a template.
    It only spares the person a card for a draft that does not exist; it grants
    nothing, and the draft is still read with the person's own credential.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: DraftKind
    refs: frozenset[str] = frozenset()
