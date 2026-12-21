-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- The inclusion command remains its own outbox. Persist its existing delivery cadence
-- instead of retaining every pending operation in each dispatcher's memory.
alter table document
    add column retrieval_dispatch_at timestamptz not null default clock_timestamp(),
    add column retrieval_setbacks integer not null default 0 check (retrieval_setbacks >= 0);

drop index document_retrieval_pending;
create index document_retrieval_pending on document (retrieval_dispatch_at,id)
    where retrievable_pending;
