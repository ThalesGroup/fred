-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Orders projection commands even when an abandoned external writer is still alive.
-- Keep this document counter across publication and command retirement.
alter table document add column retrieval_revision bigint not null default 0
    check (retrieval_revision >= 0);
