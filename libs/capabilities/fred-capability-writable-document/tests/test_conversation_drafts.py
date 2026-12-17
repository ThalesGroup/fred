# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""The written documents a proposed save may name: the person's, in this conversation."""

import asyncio

from fred_capability_writable_document import store as store_module
from fred_capability_writable_document.capability import WritableDocumentCapability
from fred_capability_writable_document.store import WritableDocumentRecord
from fred_sdk.contracts.capability.drafts import ConversationDrafts
from port_fakes import FakeWritableDocumentStore


def test_reports_the_persons_documents_of_the_conversation_only():
    fake = FakeWritableDocumentStore()
    store_module.set_store_provider(lambda: fake)
    try:
        for session, document, user in [
            ("s-1", "mine", "u-1"),
            ("s-1", "foreign", "u-2"),
            ("s-2", "elsewhere", "u-1"),
        ]:
            asyncio.run(
                fake.upsert(WritableDocumentRecord(session, document, user, "T", "x"))
            )
        capability = WritableDocumentCapability()
        drafts = asyncio.run(capability.conversation_drafts("s-1", "u-1", "a-1"))
        empty = asyncio.run(capability.conversation_drafts("s-3", "u-1", "a-1"))
    finally:
        store_module.clear_store_provider()
    assert drafts == ConversationDrafts(
        kind="writable_document", refs=frozenset({"mine"})
    )
    assert empty == ConversationDrafts(kind="writable_document")
