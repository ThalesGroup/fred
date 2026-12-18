-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Generation overrides change only the protocol of the approved connection.
create function effective_model_connection(configuration jsonb, upstream_model_id text)
returns jsonb language sql immutable strict as $$
    select case when configuration->'model_wires'->upstream_model_id is null
           then configuration->'inference'
           else jsonb_set(configuration->'inference', '{wire}', configuration->'model_wires'->upstream_model_id)
           end
$$;
revoke execute on function effective_model_connection(jsonb,text) from public;
grant execute on function effective_model_connection(jsonb,text) to fred_kf_reader;

create or replace view cp_read.organization_model as
select s.id as space_id, p.organization_id, u.use, u.source_id, u.upstream_model_id,
       case when u.use = 'chat' then effective_model_connection(m.configuration, u.upstream_model_id)
            else m.configuration->'inference' end as connection,
       (m.configuration->>'revision')::bigint as source_revision,
       b.snapshot_revision, p.revision as policy_revision,
       coalesce((m.configuration->>'enabled')::boolean, false)
           and b.snapshot_source_revision is not distinct from (m.configuration->>'revision')::bigint
           and coalesce(o.advertised, false)
           and coalesce(model_use_options(effective_model_metadata(p.organization_id,o.source_id,o.upstream_model_id)) -> u.use = 'true'::jsonb, false)
           and (u.use<>'embedding' or not exists(select 1 from organization_vector_reindex r where r.id=p.corpus_generation and r.status<>'succeeded')) as available,
       encode(k.encrypted_token,'base64') as encrypted_credential, p.corpus_generation
from space s
join organization_model_policy p on p.organization_id = s.organization_id
cross join lateral (values
    ('embedding', p.embedding_source_id, p.embedding_upstream_model_id, p.embedding_locked_at is not null),
    ('chat', p.default_source_id, p.default_upstream_model_id, true),
    ('rerank', p.reranker_source_id, p.reranker_upstream_model_id, true)
) as u(use, source_id, upstream_model_id, applies)
join model_source m on m.source_id = u.source_id
join model_source_observation b on b.source_id = m.source_id
left join organization_model_catalog c on c.source_id=m.source_id and c.organization_id=p.organization_id and c.deleted_at is null
left join organization_model_credential k on k.source_id=c.source_id
left join model_offer o on o.source_id = u.source_id and o.upstream_model_id = u.upstream_model_id
where u.applies;
