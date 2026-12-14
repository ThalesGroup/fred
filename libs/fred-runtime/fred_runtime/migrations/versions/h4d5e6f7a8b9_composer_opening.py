# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Consume a managed opening in the same commit as its files and session."""

from alembic import op

revision = "h4d5e6f7a8b9"  # pragma: allowlist secret
down_revision = "g3c4d5e6f7a8"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    # The runtime owns these writes. No runtime tables are granted to the
    # Control Plane. Fix the function search path and qualify all relations.
    op.execute("""
        create function runtime.accept_composer_turn() returns trigger
        language plpgsql security definer set search_path = pg_catalog as $$
        begin
            if tg_table_schema <> 'control_plane' or tg_table_name <> 'composer_submission' then
                raise exception 'invalid composer source';
            end if;
            if new.turn_token is null then return new; end if;
            if new.first_message then
                insert into runtime.v2_checkpoint_thread_owner(thread_id,user_id,binding_json)
                values(new.session_id::text,new.user_id,jsonb_build_object(
                    'subject_id',new.user_id,'space_id',new.space_id::text,
                    'instance_id',new.agent_instance_id::text,'runtime_id',new.runtime_id,
                    'template_id',new.template_id::text));
            end if;
            insert into runtime.session_active_turn(session_id,owner_token,expires_at)
            values(new.session_id,new.turn_token,clock_timestamp()+interval '60 seconds')
            on conflict(session_id) do update
                set owner_token=excluded.owner_token,expires_at=excluded.expires_at
                where runtime.session_active_turn.expires_at<=clock_timestamp();
            if not found or exists(select from runtime.session_history where
                session_id=new.session_id::text and delivery_state='pending') then
                raise exception 'conversation busy' using errcode='23514',constraint='composer_busy';
            end if;
            select greatest(
                (select max(rank) from runtime.session_history where session_id=new.session_id::text),
                (select max(last_rank) from runtime.session_trace_incidents where session_id=new.session_id::text),
                -1)+1 into new.opening_rank;
            insert into runtime.session_history(session_id,user_id,rank,timestamp,role,channel,
                exchange_id,space_id,agent_instance_id,parts_json,metadata_json)
            values(new.session_id::text,new.user_id,new.opening_rank,new.accepted_at,'user','final',
                new.id::text,new.space_id::text,new.agent_instance_id::text,
                jsonb_build_array(jsonb_build_object('type','text','text',new.body)),'{}');
            return new;
        end $$;
    """)
    op.execute("revoke all on function runtime.accept_composer_turn() from public")
    op.execute("""
        create trigger runtime_composer_opening before insert on control_plane.composer_submission
        for each row execute function runtime.accept_composer_turn()
    """)


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("drop function runtime.accept_composer_turn() cascade")
