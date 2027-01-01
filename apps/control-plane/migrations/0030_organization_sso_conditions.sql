-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Preserve every single-field rule as a conjunction of one condition.
alter table organization_sso_rule
    add column match_any boolean not null default false,
    add column conditions jsonb;
update organization_sso_rule set conditions = jsonb_build_array(
    jsonb_build_object('claim', claim, 'expected_value', expected_value)
);
alter table organization_sso_rule
    alter column conditions set not null,
    add check (jsonb_typeof(conditions) = 'array' and jsonb_array_length(conditions) between 1 and 4),
    drop column claim,
    drop column expected_value,
    add unique (issuer, match_any, conditions);

-- Collection remains an explicit choice for each field.
alter table organization_sso_discovery
    drop constraint organization_sso_discovery_pkey,
    add primary key (organization_id, issuer, claim);
