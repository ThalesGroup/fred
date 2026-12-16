-- OAuth credentials belong exclusively to Control Plane. Readers receive neither
-- ciphertext nor callback state. A person identifier is not user_identity's cache.
alter table mcp_connection drop constraint mcp_external_authentication;
alter table mcp_connection add constraint mcp_external_authentication check (
    coalesce(configuration #>> '{authentication,kind}', '') in ('none','bearer','api_key','oauth')
);
alter table mcp_connection add column configuration_id uuid not null default gen_random_uuid();
alter table mcp_connection add unique (id, space_id, configuration_id);

create table mcp_oauth_grant (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references space(id) on delete cascade,
    connection_id uuid not null,
    configuration_id uuid not null,
    person text not null check (length(person) between 1 and 256),
    encrypted_payload bytea,
    lease uuid,
    lease_until timestamptz,
    unique (connection_id, person),
    foreign key (connection_id, organization_id, configuration_id)
        references mcp_connection(id, space_id, configuration_id) on delete cascade,
    check ((lease is null) = (lease_until is null))
);
comment on table mcp_oauth_grant is 'secret';
comment on column mcp_oauth_grant.id is 'Grant generation: reconnect replaces it; refresh preserves it.';
create index mcp_oauth_grant_person on mcp_oauth_grant(person, organization_id);

create table mcp_oauth_workforce_session (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references space(id) on delete cascade,
    person text not null check (length(person) between 1 and 256),
    issuer text not null,
    client_id text not null,
    encrypted_payload bytea,
    lease uuid,
    lease_until timestamptz,
    unique (organization_id, person, issuer, client_id),
    check ((lease is null) = (lease_until is null))
);
comment on table mcp_oauth_workforce_session is 'secret';
create index mcp_oauth_workforce_person on mcp_oauth_workforce_session(person, organization_id);

create table mcp_oauth_callback (
    state_hash text primary key check (length(state_hash)=64),
    organization_id uuid not null references space(id) on delete cascade,
    connection_id uuid not null,
    configuration_id uuid not null,
    person text not null check (length(person) between 1 and 256),
    encrypted_payload bytea not null,
    expires_at timestamptz not null,
    foreign key (connection_id, organization_id, configuration_id)
        references mcp_connection(id, space_id, configuration_id) on delete cascade
);
comment on table mcp_oauth_callback is 'secret';
create index mcp_oauth_callback_expiry on mcp_oauth_callback(expires_at);
create index mcp_oauth_callback_person on mcp_oauth_callback(person, organization_id);

alter table mcp_connection_observation add column observed_by text;
