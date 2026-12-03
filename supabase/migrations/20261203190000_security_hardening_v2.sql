-- Security hardening v2:
-- 1. Live session + live API key verification inside public.mfa_satisfied() (kills revoked/downgraded JWTs & mid-flight revoked keys).
-- 2. Server-owned managed_slot on public.api_keys with single-active partial unique index & column immutability trigger.
-- 3. Factor-bound recovery codes (ON DELETE CASCADE) + atomic single-transaction batch replacement & session-isolating recovery RPCs.
-- 4. RLS-enforced Realtime delete_events channel (removes raw un-RLS-checked DELETE broadcasts from supabase_realtime).

-- ---------------------------------------------------------------------------
-- 1. Managed API key slot + immutable column protection
-- ---------------------------------------------------------------------------
alter table public.api_keys
  add column if not exists owner_email text,
  add column if not exists managed_slot text;

update public.api_keys
set managed_slot = 'self-hosted_secret-store'
where id = (
  select k.id
  from public.api_keys k
  where k.managed_slot is null
    and k.name = 'secret-store (self-hosted)'
    and k.revoked_at is null
    and (k.user_id is null or k.owner_email is not null)
    and not exists (
      select 1 from public.api_keys k2
      where k2.managed_slot = 'self-hosted_secret-store' and k2.revoked_at is null
    )
  order by k.created_at asc
  limit 1
);

create unique index if not exists api_keys_one_active_managed_slot_idx
  on public.api_keys (managed_slot)
  where managed_slot is not null and revoked_at is null;

create or replace function public.protect_api_keys_immutable_columns()
returns trigger
language plpgsql
as $$
begin
  if current_user not in ('postgres', 'supabase_admin', 'service_role') then
    if new.id is distinct from old.id
      or new.user_id is distinct from old.user_id
      or new.owner_email is distinct from old.owner_email
      or new.managed_slot is distinct from old.managed_slot
      or new.key_prefix is distinct from old.key_prefix
      or new.key_hash is distinct from old.key_hash
      or new.created_at is distinct from old.created_at
      or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at)
    then
      raise exception 'immutable api_keys columns cannot be modified' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists api_keys_protect_immutable on public.api_keys;
create trigger api_keys_protect_immutable
  before update on public.api_keys
  for each row execute function public.protect_api_keys_immutable_columns();

-- ---------------------------------------------------------------------------
-- 2. Live session & live API key verification in public.mfa_satisfied()
-- ---------------------------------------------------------------------------
create or replace function public.mfa_satisfied()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    auth.uid() is not null
    and coalesce(auth.jwt() ->> 'aud', '') = 'authenticated'
    and (
      -- Agent path: short-lived nota-api JWT must carry an active, unrevoked key_id owned by auth.uid()
      (
        coalesce(auth.jwt() ->> 'iss', '') = 'nota-api'
        and coalesce(auth.jwt() ->> 'key_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and exists (
          select 1
          from public.api_keys k
          where k.id = (auth.jwt() ->> 'key_id')::uuid
            and k.user_id = auth.uid()
            and k.revoked_at is null
        )
      )
      or
      -- Human GoTrue session path: verify live auth.sessions row, expiry, and live aal against verified factors
      (
        coalesce(auth.jwt() ->> 'iss', '') like '%/auth/v1'
        and coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and exists (
          select 1
          from auth.sessions s
          where s.id = (auth.jwt() ->> 'session_id')::uuid
            and s.user_id = auth.uid()
            and (s.not_after is null or s.not_after > now())
            and (
              s.aal = 'aal2'
              or not exists (
                select 1
                from auth.mfa_factors f
                where f.user_id = auth.uid()
                  and f.status = 'verified'
              )
            )
        )
      )
    );
$$;

revoke all on function public.mfa_satisfied() from public, anon;
grant execute on function public.mfa_satisfied() to authenticated, service_role;

drop policy if exists "own api keys" on public.api_keys;
create policy "own api keys" on public.api_keys
  for all to authenticated
  using (
    user_id = auth.uid()
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  )
  with check (
    user_id = auth.uid()
    and owner_email is null
    and managed_slot is null
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  );

-- Live session inspection RPC for nota-api user-JWT endpoints (service_role only)
create or replace function public.get_live_session_state(p_session_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth
as $$
declare
  v_aal text;
  v_valid boolean := false;
  v_verified_factors uuid[];
begin
  select s.aal::text
    into v_aal
  from auth.sessions s
  where s.id = p_session_id
    and s.user_id = p_user_id
    and (s.not_after is null or s.not_after > now());

  if found then
    v_valid := true;
  end if;

  select coalesce(array_agg(f.id order by f.created_at asc), '{}'::uuid[])
    into v_verified_factors
  from auth.mfa_factors f
  where f.user_id = p_user_id
    and f.status = 'verified';

  return jsonb_build_object(
    'session_valid', v_valid,
    'live_aal', coalesce(v_aal, 'aal1'),
    'verified_factor_ids', to_jsonb(v_verified_factors)
  );
end;
$$;

revoke all on function public.get_live_session_state(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_live_session_state(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Factor-bound recovery codes + atomic batch replacement & recovery RPCs
-- ---------------------------------------------------------------------------
alter table public.mfa_recovery_codes
  add column if not exists factor_id uuid references auth.mfa_factors (id) on delete cascade;

create index if not exists mfa_recovery_codes_factor_id_idx
  on public.mfa_recovery_codes (factor_id);

-- Purge any orphaned legacy recovery codes whose user no longer has a verified factor
delete from public.mfa_recovery_codes rc
where not exists (
  select 1 from auth.mfa_factors f
  where f.user_id = rc.user_id and f.status = 'verified'
);

create or replace function public.replace_mfa_recovery_codes(
  p_user_id uuid,
  p_factor_id uuid,
  p_codes jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_count integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('mfa_rc:' || p_user_id::text));

  if not exists (
    select 1
    from auth.mfa_factors f
    where f.id = p_factor_id
      and f.user_id = p_user_id
      and f.status = 'verified'
  ) then
    raise exception 'verified MFA factor not found for user' using errcode = '22023';
  end if;

  if jsonb_typeof(p_codes) <> 'array' or jsonb_array_length(p_codes) < 1 then
    raise exception 'p_codes must be a non-empty JSON array' using errcode = '22023';
  end if;

  delete from public.mfa_recovery_codes where user_id = p_user_id;

  insert into public.mfa_recovery_codes (user_id, factor_id, code_salt, code_hash)
  select
    p_user_id,
    p_factor_id,
    elem ->> 'code_salt',
    elem ->> 'code_hash'
  from jsonb_array_elements(p_codes) as elem;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.replace_mfa_recovery_codes(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_mfa_recovery_codes(uuid, uuid, jsonb) to service_role;

-- Atomic, single-transaction MFA recovery:
-- Claims the single-use code, revokes ALL OTHER sessions for the user so no other password-only
-- session gains access, and deletes MFA factors (cascading old recovery codes) in ONE transaction.
create or replace function public.complete_mfa_recovery(
  p_user_id uuid,
  p_session_id uuid,
  p_code_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_claimed uuid;
  v_sessions_revoked integer := 0;
  v_factors_removed integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('mfa_recover:' || p_user_id::text));

  if not exists (
    select 1
    from auth.sessions s
    where s.id = p_session_id
      and s.user_id = p_user_id
      and (s.not_after is null or s.not_after > now())
  ) then
    return jsonb_build_object('recovered', false, 'reason', 'invalid_session');
  end if;

  update public.mfa_recovery_codes rc
  set used_at = now()
  where rc.id = p_code_id
    and rc.user_id = p_user_id
    and rc.used_at is null
    and (
      rc.factor_id is null
      or exists (
        select 1 from auth.mfa_factors f
        where f.id = rc.factor_id and f.user_id = p_user_id and f.status = 'verified'
      )
    )
  returning rc.id into v_claimed;

  if v_claimed is null then
    return jsonb_build_object('recovered', false, 'reason', 'code_already_used');
  end if;

  -- Revoke every OTHER session for this account BEFORE removing MFA factors.
  delete from auth.sessions
  where user_id = p_user_id
    and id <> p_session_id;
  get diagnostics v_sessions_revoked = row_count;

  -- Remove all MFA factors (cascades challenges and bound recovery code sets).
  delete from auth.mfa_factors
  where user_id = p_user_id;
  get diagnostics v_factors_removed = row_count;

  -- Clear any remaining recovery codes from this retired enrollment so fresh codes are required on re-enroll.
  delete from public.mfa_recovery_codes
  where user_id = p_user_id;

  return jsonb_build_object(
    'recovered', true,
    'sessions_revoked', v_sessions_revoked,
    'factors_removed', v_factors_removed
  );
end;
$$;

revoke all on function public.complete_mfa_recovery(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_mfa_recovery(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. RLS-enforced Realtime delete channel (never broadcast raw DELETE IDs)
-- ---------------------------------------------------------------------------
create table if not exists public.delete_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  entity_type text not null check (entity_type in ('note', 'folder')),
  entity_id uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists delete_events_user_created_idx
  on public.delete_events (user_id, created_at desc);

alter table public.delete_events enable row level security;

revoke all on table public.delete_events from public, anon, authenticated;
grant select on table public.delete_events to authenticated;
grant select, insert, delete on table public.delete_events to service_role;

drop policy if exists "own delete events" on public.delete_events;
create policy "own delete events" on public.delete_events
  for select to authenticated
  using (user_id = auth.uid() and public.mfa_satisfied());

create or replace function public.record_delete_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.user_id is not null then
    insert into public.delete_events (user_id, entity_type, entity_id)
    values (old.user_id, tg_argv[0], old.id);
  end if;
  delete from public.delete_events where created_at < now() - interval '1 hour';
  return old;
end;
$$;

drop trigger if exists notes_record_delete_event on public.notes;
create trigger notes_record_delete_event
  after delete on public.notes
  for each row execute function public.record_delete_event('note');

drop trigger if exists folders_record_delete_event on public.folders;
create trigger folders_record_delete_event
  after delete on public.folders
  for each row execute function public.record_delete_event('folder');

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'delete_events'
  ) then
    alter publication supabase_realtime add table public.delete_events;
  end if;
  -- Only publish INSERT and UPDATE so Realtime never emits un-RLS-checked DELETE records.
  alter publication supabase_realtime set (publish = 'insert, update');
end $$;
