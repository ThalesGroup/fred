-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- A person reviews an agent's Engagement (`tuning.usage_statement`, which the
-- organization's security team reads) before the agent can be enabled. Control
-- Plane stamps the reviewer and the server time on an edit of the agent; changing
-- the text clears the stamp and disables the agent. A time without a reviewer marks
-- an agent that existed before this review: it keeps its state.
set local lock_timeout = '5s';

alter table agent_instance
    add column usage_validated_by text check (btrim(usage_validated_by) <> ''),
    add column usage_validated_at timestamptz,
    add check (usage_validated_by is null or usage_validated_at is not null);

update agent_instance set usage_validated_at = now();
