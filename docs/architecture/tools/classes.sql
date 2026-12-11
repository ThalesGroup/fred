-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Run in the same disposable database as tbls, after every migration. The table comment
-- starts with the class; a column comment starting with `anchor:` declares a reference
-- from configuration to data. Only anchor comments and foreign keys from configuration
-- tables are exported; a foreign key carries the comment of its first column.
select json_build_object(
    'tables', (
        select coalesce(json_agg(json_build_object(
            'table', c.relname, 'comment', obj_description(c.oid, 'pg_class')
        ) order by c.relname), '[]'::json)
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='control_plane' and c.relkind in ('r', 'p')
    ),
    'columns', (
        select coalesce(json_agg(json_build_object(
            'table', c.relname, 'column', a.attname, 'comment', d.description
        ) order by c.relname, a.attname), '[]'::json)
        from pg_description d
        join pg_class c on c.oid=d.objoid and d.classoid='pg_class'::regclass
        join pg_namespace n on n.oid=c.relnamespace
        join pg_attribute a on a.attrelid=c.oid and a.attnum=d.objsubid
        where n.nspname='control_plane' and d.objsubid > 0 and d.description like 'anchor:%'
    ),
    'foreign_keys', (
        select coalesce(json_agg(json_build_object(
            'table', f.relname, 'columns', k.columns, 'references', t.relname,
            'comment', col_description(f.oid, k.conkey[1])
        ) order by f.relname, k.columns::text, t.relname), '[]'::json)
        from (
            select conrelid, confrelid, conkey, (
                select array_agg(a.attname::text order by u.ord)
                from unnest(conkey) with ordinality u(attnum, ord)
                join pg_attribute a on a.attrelid=conrelid and a.attnum=u.attnum
            ) as columns
            from pg_constraint where contype='f'
        ) k
        join pg_class f on f.oid=k.conrelid
        join pg_class t on t.oid=k.confrelid
        join pg_namespace n on n.oid=f.relnamespace
        where n.nspname='control_plane'
            and split_part(obj_description(f.oid, 'pg_class'), ':', 1)='configuration'
    )
);
