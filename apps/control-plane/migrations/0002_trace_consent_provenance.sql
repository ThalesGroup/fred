-- Consent remains personal, including the operator's external-consent reference.
-- Fresh installations only: the dormant trace writers are updated with this migration.
alter table conversation_trace_consent
    add column actor_subject text not null,
    add column source text not null,
    add column source_note text,
    add constraint trace_consent_actor check (btrim(actor_subject) <> ''),
    add constraint trace_consent_source check (source in ('owner', 'manual')),
    add constraint trace_consent_source_note check (
        (source = 'owner' and source_note is null)
        or (source = 'manual' and source_note is not null
            and char_length(source_note) between 1 and 2000
            and source_note = btrim(source_note)
            and source_note ~ '[^[:space:]]')
    );
comment on column conversation_trace_consent.source_note is
    'Personal external-consent reference; never exposed in diagnostic reads, exports or logs.';
