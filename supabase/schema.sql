-- Nota Simple Notes schema (idempotent; safe to re-run on an existing database)
-- Run this against a fresh Supabase Postgres database.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Core tables
-- ---------------------------------------------------------------------------
create table if not exists public.folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  color_index integer,
  created_at timestamptz not null default now()
);

create index if not exists folders_user_id_idx on public.folders (user_id);
create unique index if not exists folders_user_name_unique_idx on public.folders (user_id, name);

create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  folder_id uuid not null references public.folders (id) on delete cascade,
  title text not null default 'Untitled Note',
  content jsonb not null default '[]'::jsonb,
  paper_style text not null default 'blank',
  paper_color text not null default 'white',
  font_size text not null default 'medium',
  is_pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notes_user_id_idx on public.notes (user_id);
create index if not exists notes_folder_id_idx on public.notes (folder_id);
create index if not exists notes_updated_at_idx on public.notes (updated_at desc);

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid default auth.uid() references auth.users (id) on delete cascade,
  owner_email text,
  managed_slot text,
  name text not null default 'Agent API key',
  key_prefix text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  constraint api_keys_user_or_owner_email_check
    check (user_id is not null or (owner_email is not null and length(trim(owner_email)) > 0))
);

-- Ensure columns exist when bootstrapping on top of an older api_keys table
alter table public.api_keys
  alter column user_id drop not null,
  add column if not exists owner_email text,
  add column if not exists managed_slot text;

create index if not exists api_keys_user_id_idx on public.api_keys (user_id);
create unique index if not exists api_keys_one_active_managed_slot_idx
  on public.api_keys (managed_slot)
  where managed_slot is not null and revoked_at is null;

create table if not exists public.mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  factor_id uuid not null references auth.mfa_factors (id) on delete cascade,
  code_salt text not null,
  code_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

-- Ensure factor_id exists, backfilled unambiguously, and NOT NULL when re-running schema.sql over an earlier table
alter table public.mfa_recovery_codes
  add column if not exists factor_id uuid references auth.mfa_factors (id) on delete cascade;

update public.mfa_recovery_codes rc
set factor_id = single_factor.factor_id
from (
  select user_id, min(id::text)::uuid as factor_id
  from auth.mfa_factors
  where status = 'verified'
  group by user_id
  having count(*) = 1
) as single_factor
where rc.factor_id is null
  and rc.user_id = single_factor.user_id;

delete from public.mfa_recovery_codes where factor_id is null;

alter table public.mfa_recovery_codes
  alter column factor_id set not null;

create index if not exists mfa_recovery_codes_user_id_idx on public.mfa_recovery_codes (user_id);
create index if not exists mfa_recovery_codes_factor_id_idx on public.mfa_recovery_codes (factor_id);

create table if not exists public.delete_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  entity_type text not null check (entity_type in ('note', 'folder')),
  entity_id uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists delete_events_user_created_idx
  on public.delete_events (user_id, created_at desc);

create table if not exists public.user_preferences (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  theme_config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint user_preferences_theme_config_is_object
    check (jsonb_typeof(theme_config) = 'object')
);

-- ---------------------------------------------------------------------------
-- 2. Triggers & security helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_notes_updated_at()
returns trigger
language plpgsql
as $$
begin
  if old.updated_at is not null and now() <= old.updated_at then
    new.updated_at = old.updated_at + interval '1 microsecond';
  else
    new.updated_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists notes_set_updated_at on public.notes;
create trigger notes_set_updated_at
  before update on public.notes
  for each row execute function public.set_notes_updated_at();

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
              (
                coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
                and s.aal = 'aal2'
              )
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

drop function if exists public.replace_mfa_recovery_codes(uuid, uuid, jsonb);

create or replace function public.replace_mfa_recovery_codes(
  p_user_id uuid,
  p_session_id uuid,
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
    from auth.sessions s
    where s.id = p_session_id
      and s.user_id = p_user_id
      and s.aal = 'aal2'
      and (s.not_after is null or s.not_after > now())
  ) then
    raise exception 'live aal2 session required to replace recovery codes' using errcode = '42501';
  end if;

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

revoke all on function public.replace_mfa_recovery_codes(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_mfa_recovery_codes(uuid, uuid, uuid, jsonb) to service_role;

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
    and exists (
      select 1 from auth.mfa_factors f
      where f.id = rc.factor_id and f.user_id = p_user_id and f.status = 'verified'
    )
  returning rc.id into v_claimed;

  if v_claimed is null then
    return jsonb_build_object('recovered', false, 'reason', 'code_already_used');
  end if;

  delete from auth.sessions
  where user_id = p_user_id
    and id <> p_session_id;
  get diagnostics v_sessions_revoked = row_count;

  delete from auth.mfa_factors
  where user_id = p_user_id;
  get diagnostics v_factors_removed = row_count;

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

create or replace function public.resolve_user_id_by_email(target_email text)
returns uuid
language sql
security definer
set search_path = public, auth
as $$
  select id
  from auth.users
  where lower(email) = lower(trim(target_email))
  order by created_at asc
  limit 1;
$$;

revoke all on function public.resolve_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.resolve_user_id_by_email(text) to service_role;

create or replace function public.record_delete_event()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if old.user_id is not null and exists (select 1 from auth.users where id = old.user_id) then
    insert into public.delete_events (user_id, entity_type, entity_id)
    values (old.user_id, tg_argv[0], old.id);
    delete from public.delete_events where created_at < now() - interval '1 hour';
  end if;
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

create or replace function public.set_user_preferences_updated_at()
returns trigger
language plpgsql
as $$
begin
  if old.updated_at is not null and now() <= old.updated_at then
    new.updated_at = old.updated_at + interval '1 microsecond';
  else
    new.updated_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists user_preferences_set_updated_at on public.user_preferences;
create trigger user_preferences_set_updated_at
  before update on public.user_preferences
  for each row execute function public.set_user_preferences_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Row Level Security & Realtime publication
-- ---------------------------------------------------------------------------
alter table public.folders enable row level security;
alter table public.notes enable row level security;
alter table public.api_keys enable row level security;
alter table public.mfa_recovery_codes enable row level security;
alter table public.delete_events enable row level security;
alter table public.user_preferences enable row level security;

revoke all on table public.api_keys from anon;
revoke all on table public.mfa_recovery_codes from public, anon, authenticated;
grant select, insert, update, delete on table public.mfa_recovery_codes to service_role;
revoke all on table public.delete_events from public, anon, authenticated;
grant select on table public.delete_events to authenticated;
grant select, insert, delete on table public.delete_events to service_role;
revoke all on table public.user_preferences from public, anon;
grant select, insert, update on table public.user_preferences to authenticated;
grant select, insert, update, delete on table public.user_preferences to service_role;

drop policy if exists "own folders" on public.folders;
create policy "own folders" on public.folders
  for all to authenticated
  using (user_id = auth.uid() and public.mfa_satisfied())
  with check (user_id = auth.uid() and public.mfa_satisfied());

drop policy if exists "own notes" on public.notes;
create policy "own notes" on public.notes
  for all to authenticated
  using (user_id = auth.uid() and public.mfa_satisfied())
  with check (
    user_id = auth.uid()
    and public.mfa_satisfied()
    and exists (
      select 1 from public.folders f
      where f.id = folder_id and f.user_id = auth.uid()
    )
  );

drop policy if exists "own api keys" on public.api_keys;
drop policy if exists "own api keys select" on public.api_keys;
drop policy if exists "own api keys insert" on public.api_keys;
drop policy if exists "own api keys update" on public.api_keys;
drop policy if exists "own api keys delete" on public.api_keys;

create policy "own api keys select" on public.api_keys
  for select to authenticated
  using (
    user_id = auth.uid()
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  );

create policy "own api keys insert" on public.api_keys
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and owner_email is null
    and managed_slot is null
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  );

create policy "own api keys update" on public.api_keys
  for update to authenticated
  using (
    user_id = auth.uid()
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  )
  with check (
    user_id = auth.uid()
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  );

create policy "own api keys delete" on public.api_keys
  for delete to authenticated
  using (
    user_id = auth.uid()
    and managed_slot is null
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  );

drop policy if exists "own delete events" on public.delete_events;
create policy "own delete events" on public.delete_events
  for select to authenticated
  using (user_id = auth.uid() and public.mfa_satisfied());

drop policy if exists "own user preferences" on public.user_preferences;
create policy "own user preferences" on public.user_preferences
  for all to authenticated
  using (
    user_id = auth.uid()
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  )
  with check (
    user_id = auth.uid()
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  );

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'folders') then
    alter publication supabase_realtime add table public.folders;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notes') then
    alter publication supabase_realtime add table public.notes;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'delete_events') then
    alter publication supabase_realtime add table public.delete_events;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'user_preferences') then
    alter publication supabase_realtime add table public.user_preferences;
  end if;
  alter publication supabase_realtime set (publish = 'insert, update');
end $$;
