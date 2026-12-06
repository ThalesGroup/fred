-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Cases own their adopted method and review snapshots. Source references are
-- provenance, not FKs: deleting a Wiki source or document does not erase a decision.
set local lock_timeout = '5s';

create table business_process_case (
    id uuid primary key,
    space_id uuid not null references space(id) on delete cascade,
    request_id uuid not null,
    request jsonb not null,
    name text not null check (char_length(name) between 1 and 200 and btrim(name)<>''),
    method jsonb not null check (jsonb_typeof(method)='object'),
    method_source jsonb not null check (jsonb_typeof(method_source)='object'),
    current_review_id uuid not null,
    created_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp(),
    unique(space_id,request_id)
);
create index business_process_case_space on business_process_case(space_id,updated_at desc,id);

create table business_process_review (
    id uuid primary key,
    case_id uuid not null references business_process_case(id) on delete cascade,
    number integer not null check (number between 1 and 100),
    status text not null check (status in ('preparing','submitted','decided','abandoned')),
    revision integer not null default 1 check (revision>0),
    input jsonb not null check (jsonb_typeof(input)='object'),
    preview jsonb not null check (jsonb_typeof(preview)='object'),
    reviewer_user_id text,
    submitted_at timestamptz,
    created_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    unique(case_id,number),
    unique(id,case_id),
    check ((reviewer_user_id is null)=(submitted_at is null)),
    check (status not in ('submitted','decided') or reviewer_user_id is not null)
);
alter table business_process_case add constraint business_process_current_review
    foreign key(current_review_id,id) references business_process_review(id,case_id)
    deferrable initially deferred;
create unique index business_process_active_review on business_process_review(case_id)
    where status in ('preparing','submitted');

create table business_process_decision (
    review_id uuid primary key references business_process_review(id) on delete cascade,
    actor_user_id text not null,
    decided_at timestamptz not null default clock_timestamp(),
    outcome text not null check (outcome in ('approved','changes_requested','rejected')),
    comment text not null check (char_length(comment)<=10000),
    snapshot jsonb not null check (jsonb_typeof(snapshot)='object')
);

create function protect_business_process() returns trigger language plpgsql as $$
begin
    if tg_table_name='business_process_case' then
        if (new.id,new.space_id,new.request_id,new.request,new.method,new.method_source,new.created_by,new.created_at)
           is distinct from (old.id,old.space_id,old.request_id,old.request,old.method,old.method_source,old.created_by,old.created_at) then
            raise exception 'case provenance is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    elsif tg_table_name='business_process_review' then
        if old.status in ('decided','abandoned') or
           (new.id,new.case_id,new.number,new.created_by,new.created_at) is distinct from
           (old.id,old.case_id,old.number,old.created_by,old.created_at) or
           new.revision<>old.revision+1 or
           (old.status='submitted' and ((new.input,new.preview,new.reviewer_user_id,new.submitted_at)
             is distinct from (old.input,old.preview,old.reviewer_user_id,old.submitted_at)
             or new.status not in ('decided','abandoned'))) or
           (old.status='preparing' and new.status not in ('preparing','submitted','abandoned')) then
            raise exception 'review snapshot or transition is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    elsif tg_op='UPDATE' then
        raise exception 'decision is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    elsif not exists(select 1 from business_process_review where id=new.review_id
        and status='submitted' and reviewer_user_id=new.actor_user_id) then
        raise exception 'decision requires the nominated reviewer' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger business_process_case_immutable before update on business_process_case
    for each row execute function protect_business_process();
create trigger business_process_review_immutable before update on business_process_review
    for each row execute function protect_business_process();
create trigger business_process_decision_immutable before insert or update on business_process_decision
    for each row execute function protect_business_process();
comment on trigger business_process_case_immutable on business_process_case is
    'assertion: immutability - adopted method and creation request remain unchanged';
comment on trigger business_process_review_immutable on business_process_review is
    'assertion: immutability - submitted input and terminal reviews remain unchanged';
comment on trigger business_process_decision_immutable on business_process_decision is
    'assertion: consistency - only the nominated reviewer owns an immutable decision';
