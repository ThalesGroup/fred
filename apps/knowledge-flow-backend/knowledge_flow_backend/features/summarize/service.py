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

import asyncio
import logging
import time
from typing import List, Optional

from fred_core.documents.transport import DocumentAccessContext
from fred_core.security.delegation import AssertedUser
from fred_knowledge.text.smart_llm_summarizer import SmartDocSummarizer
from langchain_core.documents import Document
from pydantic import BaseModel, ConfigDict, Field

from knowledge_flow_backend.application_context import ApplicationContext
from knowledge_flow_backend.common.organization_models import organization_chat_model
from knowledge_flow_backend.features.content.published_markdown import published_markdown

logger = logging.getLogger(__name__)


class SummarizeDocumentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instruction: Optional[str] = Field(
        default=None,
        description="Free-text instruction steering the summary: focus area, audience, what to look for, desired length/tone.",
    )
    max_chars: int = Field(
        default=2000,
        ge=200,
        le=20_000,
        description="Target summary length in characters, not a guaranteed ceiling. One corrective pass is attempted if exceeded.",
    )


class SummarizeDocumentResponse(BaseModel):
    document_uid: str
    summary: str
    shrunk_for_budget: bool = Field(description="True when a corrective rewriting pass completed. This does not guarantee that the result is within max_chars.")
    keywords: List[str] = Field(default_factory=list)


class SummarizeService:
    """
    On-demand, steerable document summarization.

    Fred rationale:
    - Reuses the same size-aware map-reduce summarizer used at ingestion time
      (SmartDocSummarizer), so there is exactly one summarization implementation,
      now instruction-aware. The persisted ingestion-time abstract stays fixed
      and generic; this path is for callers (agents) who need a deep, targeted
      summary on demand.
    """

    def __init__(self):
        self.context = ApplicationContext.get_instance()

    async def _build_summarizer(self, context: DocumentAccessContext) -> SmartDocSummarizer:
        model, name = await organization_chat_model(context)
        return SmartDocSummarizer(model=model, model_name=name, splitter=self.context.get_text_splitter())

    async def summarize_document(self, user: AssertedUser, document_uid: str, request: SummarizeDocumentRequest, context: DocumentAccessContext) -> SummarizeDocumentResponse:
        started = time.monotonic()
        markdown = (await published_markdown(user, document_uid, context)).content
        fetch_ms = (time.monotonic() - started) * 1000
        document = Document(page_content=markdown, metadata={})

        summarizer = await self._build_summarizer(context)
        # SmartDocSummarizer is synchronous (LLM calls via .invoke()); offload so it
        # doesn't block the event loop, matching vector_search_service.py's pattern.
        #
        # compute_keywords=False: this on-demand path returns only the abstract to
        # the caller (the agent discards keywords), so skipping the separate keyword
        # LLM call halves the number of round-trips and roughly halves latency.
        summarize_started = time.monotonic()
        abstract, keywords = await asyncio.to_thread(
            summarizer.summarize_document,
            document,
            instruction=request.instruction,
            compute_keywords=False,
        )
        summarize_ms = (time.monotonic() - summarize_started) * 1000
        abstract = abstract or ""
        logger.info(
            "Summarize %s: chars_in=%d fetch_ms=%.0f summarize_ms=%.0f abstract_chars=%d",
            document_uid,
            len(markdown or ""),
            fetch_ms,
            summarize_ms,
            len(abstract),
        )

        shrunk = False
        if len(abstract) > request.max_chars:
            shrink_instruction = f"This summary is currently ~{len(abstract)} characters; rewrite it to fit within ~{request.max_chars} characters while preserving the key points."
            try:
                abstract = await asyncio.to_thread(summarizer.summarize_abstract, abstract, instruction=shrink_instruction)
                shrunk = True
            except Exception:
                logger.warning("Shrink-to-fit pass failed for document %s (returning as-is).", document_uid)

        return SummarizeDocumentResponse(
            document_uid=document_uid,
            summary=abstract,
            shrunk_for_budget=shrunk,
            keywords=keywords or [],
        )
