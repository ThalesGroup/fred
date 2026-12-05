-- Guided-tour progress belongs to the authenticated person's existing preferences.
alter table users_preferences
    add column completed_tours jsonb not null default '{}' check (jsonb_typeof(completed_tours) = 'object'),
    add column onboarding_state text check (onboarding_state in ('seen', 'starter', 'done')),
    add column announced_discover_tours text[] not null default '{}' check (cardinality(announced_discover_tours) <= 51);

-- Platform-wide presentation settings have an independent lifecycle from bootstrap evidence.
create table platform_ui_settings (
    singleton boolean primary key default true check (singleton),
    default_theme text,
    hidden_themes text[] not null default '{}',
    onboarding_tour_enabled boolean not null default false,
    updated_by text,
    updated_at timestamptz not null default now()
);
insert into platform_ui_settings (singleton) values (true);
