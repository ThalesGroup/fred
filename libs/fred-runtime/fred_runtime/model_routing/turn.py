# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Non-serializable, single-use authority owned by the existing RunScope."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from fred_core.documents.selection import DocumentScope
from fred_core.documents.transport import DocumentAccessContext
from fred_core.history.history_schema import ChatTokenUsage
from fred_sdk.contracts.context import PortableContext, RuntimeContext
from fred_sdk.contracts.weaver import (
    InferenceAdmission,
    InferenceSelection,
    ModelOfferKey,
    RuntimeAttachment,
    WeaverRuntimeBinding,
)

from fred_runtime.runtime_support.authority import AuthorityLostError
from fred_runtime.runtime_support.model_metadata import sum_token_usage
from fred_runtime.runtime_support.request_context_helpers import (
    get_document_library_tags_ids,
    get_document_uids,
    get_rag_knowledge_scope,
    get_vector_search_scopes,
)
from fred_runtime.runtime_support.run_scope import RunScope

if TYPE_CHECKING:
    from langchain_core.language_models.chat_models import BaseChatModel

    from fred_runtime.common.vision import TurnImages
    from fred_runtime.runtime_support.activity import TurnActivity


class InferenceAuthority:
    """One admitted inference scope; shared by agent turns and creation drafts."""

    def __init__(self, admissions: tuple[InferenceAdmission, ...]):
        self.admissions = admissions
        self._scope: RunScope | None = None
        self._ended = False
        self.models: dict[InferenceSelection, BaseChatModel] = {}

    def start(self, scope: RunScope) -> None:
        if self._scope is not None or self._ended:
            raise AuthorityLostError()
        self._scope = scope

    def close(self) -> None:
        self._ended = True
        self.models.clear()

    def check(self) -> None:
        scope = self._scope
        if (
            self._ended
            or scope is None
            or scope.closed
            or RunScope.current() is not scope
        ):
            raise AuthorityLostError()
        scope.raise_if_stopped()

    def check_admission(self, admission: InferenceAdmission) -> None:
        self.check()
        if admission not in self.admissions:
            raise AuthorityLostError()


class TurnAuthority(InferenceAuthority):
    def __init__(
        self,
        binding: WeaverRuntimeBinding,
        choice: ModelOfferKey | None,
    ):
        super().__init__(
            (binding.inference,) + ((binding.title.inference,) if binding.title else ())
        )
        self.binding = binding
        self.usage_report_id = str(uuid4())
        self.activity: TurnActivity | None = None
        self.model_usage: dict[ModelOfferKey, ChatTokenUsage] = {}
        self.choice = choice
        self._documents: DocumentAccessContext | None = None
        self.attachments: tuple[RuntimeAttachment, ...] = ()
        self.historical_attachment_ids: set[str] = set()
        self.images: TurnImages | None = None

    def select_attachments(self, identifiers: list[str]) -> None:
        ready = {str(item.document_id): item for item in self.binding.attachments}
        if any(identifier not in ready for identifier in identifiers):
            raise ValueError("An attachment is unavailable in this conversation")
        self.attachments = tuple(ready[key] for key in dict.fromkeys(identifiers))

    def close(self) -> None:
        if self.images is not None:
            self.images.release()
        self.images = None
        super().close()

    def record_usage(
        self, usage: dict[str, int] | None, *, offer: ModelOfferKey | None = None
    ) -> None:
        """Retain consumption by admitted offer, including unfinished/error turns."""
        if usage is not None:
            key = offer or self.binding.inference.selection.key
            previous = self.model_usage.get(key)
            self.model_usage[key] = ChatTokenUsage.model_validate(
                sum_token_usage(previous.model_dump() if previous else None, usage)
            )

    def bind_documents(
        self,
        context: RuntimeContext,
        scope: DocumentScope,
        *,
        attachments_enabled: bool,
    ) -> None:
        """Fix source choices once; retries and descendants inherit this ceiling."""
        self.check_context(context, self.binding.agent.template_key)
        if self._documents is None:
            base = self.document_context(context, scope)
            session, _ = get_vector_search_scopes(context)
            selected = (
                self.historical_attachment_ids
                | {str(file.document_id) for file in self.attachments}
                | set(context.selected_document_uids or ())
            )
            attachments = (
                tuple(
                    item.document_id
                    for item in self.binding.attachments
                    if str(item.document_id) in selected
                )
                if attachments_enabled
                and session
                and get_rag_knowledge_scope(context) != "general_only"
                else ()
            )
            self._documents = DocumentAccessContext(
                space_id=base.space_id,
                authorized_space_ids=base.authorized_space_ids,
                document_scope=base.document_scope,
                conversation_id=UUID(self.binding.conversation_id)
                if attachments
                else None,
                attachment_ids=attachments,
            )

    def document_context(
        self,
        context: RuntimeContext,
        bound: DocumentScope = DocumentScope(),
        *,
        include_attachments: bool = True,
        include_corpus: bool = True,
    ) -> DocumentAccessContext:
        """One source filter for HTTP, MCP and prompts; callers can only narrow it."""
        self.check_context(context, self.binding.agent.template_key)
        scope = bound.intersect(
            DocumentScope.from_ids(
                get_document_library_tags_ids(context), get_document_uids(context)
            )
        )
        attachments = ()
        conversation = None
        if self._documents is not None:
            scope = self._documents.document_scope.intersect(scope)
            attachments = self._documents.attachment_ids
            conversation = self._documents.conversation_id
        session, corpus = get_vector_search_scopes(context)
        general_only = get_rag_knowledge_scope(context) == "general_only"
        if general_only or not (corpus and include_corpus):
            scope = scope.intersect(DocumentScope.from_ids([], []))
        if general_only or not (session and include_attachments):
            attachments = ()
        return DocumentAccessContext(
            space_id=self.binding.space.id,
            authorized_space_ids=self.binding.authorized_space_ids,
            document_scope=scope,
            conversation_id=conversation,
            attachment_ids=attachments,
        )

    def check(self, *, agent_id: str | None = None) -> None:
        super().check()
        # M3 admits one template. It confers no authority over another template.
        if agent_id is not None and agent_id != self.binding.agent.template_key:
            raise AuthorityLostError()

    def check_context(
        self, context: RuntimeContext | PortableContext, agent_id: str
    ) -> None:
        self.check(agent_id=agent_id)
        b = self.binding
        if isinstance(context, PortableContext):
            space_id = context.space_id
            instance_id = context.baggage.get("agent_instance_id")
        else:
            space_id = context.space_id
            instance_id = context.agent_instance_id
        if (
            context.user_id != b.subject_id
            or context.session_id != b.conversation_id
            or space_id != str(b.space.id)
            or instance_id != str(b.agent.instance_id)
        ):
            raise AuthorityLostError()


def current_turn() -> TurnAuthority:
    scope = RunScope.current()
    authority = scope.turn_authority if scope is not None else None
    if authority is None:
        raise AuthorityLostError()
    authority.check()
    return authority
