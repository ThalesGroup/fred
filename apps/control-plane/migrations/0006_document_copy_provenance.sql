-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Copying a document into a folder, and where a created document came from.
-- Fresh databases only, like the baseline.
set local lock_timeout = '5s';

-- Provenance lives on the journal row that created the document (a document's ID is
-- its first upload's ID). A copy made from a conversation records it and that
-- conversation's agent with its name at the time, like wiki_revision. No foreign
-- keys: provenance outlives the conversation and the agent.
alter table document_upload
    add column origin_session_id uuid,
    add column agent_instance_id uuid,
    add column agent_name varchar(255),
    add constraint upload_agent_provenance check (
        (agent_instance_id is null) = (agent_name is null)
        and (agent_instance_id is null or origin_session_id is not null));

-- A copy into a folder identifies its request like a Wiki copy: its final name may
-- carry a number, so a replay is matched by the request, not by the stored name.
alter table document_upload
    drop constraint document_upload_request_fingerprint,
    add constraint document_upload_request_fingerprint check (
        (purpose not in ('wiki','marketplace') or request_fingerprint is not null)
        and (request_fingerprint is null or request_fingerprint ~ '^[0-9a-f]{64}$')
        and (request_fingerprint is null or purpose in ('wiki','marketplace','source')));

-- What a receipt's request was: a file sent as a new document, a copy (of a document or
-- of a conversation's draft) or a new version. Only an upload is sent again from the
-- person's device; a copy or a version is made again from where it came from.
alter table document_upload add column kind text not null generated always as (
    case when target_document_id is not null then 'version'
        when request_fingerprint is not null then 'copy'
        else 'upload' end) stored;
