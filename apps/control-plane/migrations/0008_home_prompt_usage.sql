alter table organization_home_settings
    add column show_trends boolean not null default true,
    add column show_responsible_ai boolean not null default true;

-- Aggregated use belongs to the source prompt identity, not to an installation
-- or publication version. Provenance survives removal of the source definition.
create table prompt_usage (
    prompt_id uuid primary key,
    organization_id uuid not null references space(id) on delete cascade,
    usage_count bigint not null default 0 check (usage_count >= 0),
    unique (organization_id, prompt_id)
);
comment on table prompt_usage is 'data: Aggregated prompt uses; no user identity or content.';
create trigger prompt_usage_organization before insert or update on prompt_usage
    for each row execute function require_organization_space();
comment on trigger prompt_usage_organization on prompt_usage is
    'assertion: consistency - prompt totals belong to an organization';

create function protect_prompt_usage_identity() returns trigger language plpgsql as $$
begin
    if (new.prompt_id,new.organization_id) is distinct from (old.prompt_id,old.organization_id) then
        raise exception 'prompt usage identity is immutable' using errcode = '23514';
    end if;
    return new;
end $$;
create trigger prompt_usage_identity before update on prompt_usage
    for each row execute function protect_prompt_usage_identity();
comment on trigger prompt_usage_identity on prompt_usage is
    'assertion: immutability - source prompt identity and organization of its total';

-- Only submitted chat insertions need retry deduplication. No draft is persisted.
-- Conversation purge removes these personal receipts without reducing the total.
create table prompt_use_receipt (
    session_id uuid not null references session_metadata(session_id) on delete cascade,
    occurrence_id uuid not null,
    prompt_id uuid not null references prompt_usage(prompt_id) on delete cascade,
    primary key (session_id, occurrence_id)
);
comment on table prompt_use_receipt is 'personal: First submitted occurrence of a prompt insertion; owned by its conversation.';
create index prompt_use_receipt_prompt on prompt_use_receipt(prompt_id);

create function protect_prompt_use_receipt() returns trigger language plpgsql as $$
begin
    if tg_op = 'UPDATE' and new is distinct from old then
        raise exception 'prompt use receipt is immutable' using errcode = '23514';
    end if;
    if not exists (select 1 from session_metadata m join space s on s.id=m.space_id
        join prompt_usage u on u.organization_id=s.organization_id
        where m.session_id=new.session_id and u.prompt_id=new.prompt_id) then
        raise exception 'prompt use and conversation require the same organization' using errcode = '23514';
    end if;
    return new;
end $$;
create trigger prompt_use_receipt_scope before insert or update on prompt_use_receipt
    for each row execute function protect_prompt_use_receipt();
comment on trigger prompt_use_receipt_scope on prompt_use_receipt is
    'assertion: consistency - immutable insertion receipt in the conversation organization';

alter table marketplace_proposal add column source_prompt_id uuid,
    add constraint marketplace_prompt_usage foreign key (marketplace_space_id, source_prompt_id)
        references prompt_usage(organization_id, prompt_id),
    add constraint marketplace_prompt_source check ((kind = 'prompt') = (source_prompt_id is not null));
-- Source UUIDs are global; this also serves the composite FK's deletion checks.
create index marketplace_proposal_prompt_source on marketplace_proposal(source_prompt_id)
    where source_prompt_id is not null;

create function protect_marketplace_prompt_source() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' and new.kind = 'prompt' and not exists (
        select 1 from prompt p join space s on s.id=p.space_id
        where p.prompt_id=new.source_prompt_id and p.space_id=new.proposing_space_id
        and s.organization_id=new.marketplace_space_id
    ) then
        raise exception 'prompt publication requires its verified source' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and new.source_prompt_id is distinct from old.source_prompt_id then
        raise exception 'prompt publication source is immutable' using errcode = '23514';
    end if;
    return new;
end $$;
create trigger marketplace_prompt_source before insert or update on marketplace_proposal
    for each row execute function protect_marketplace_prompt_source();
comment on trigger marketplace_prompt_source on marketplace_proposal is
    'assertion: immutability - verified prompt source survives independent publication lifecycle';
