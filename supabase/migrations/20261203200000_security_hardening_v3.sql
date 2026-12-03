-- Security hardening v3:
-- 1. Require aal2 on BOTH the signed JWT claim AND live auth.sessions.aal when verified MFA exists
--    so pre-MFA unexpired aal1 tokens never inherit MFA approval after an in-place session upgrade.
-- 2. Split public.api_keys RLS policies so owners can revoke managed_slot keys from Settings while
--    protect_api_keys_immutable_columns() protects slot/binding/hash columns and INSERT/DELETE stay unmanaged-only.
-- 3. Require non-null verified factor_id on all mfa_recovery_codes and validate live aal2 session inside
--    replace_mfa_recovery_codes().
-- 4. Skip delete_events logging when the owning auth.users row is being hard-deleted (cascade-safe).

-- ---------------------------------------------------------------------------
-- 1. Require aal2 on BOTH JWT claim and live auth.sessions row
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
      -- Human GoTrue session path: require live auth.sessions row AND both signed JWT + live session aal2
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

-- ---------------------------------------------------------------------------
-- 2. Split public.api_keys RLS policies so owners can revoke managed keys safely
-- ---------------------------------------------------------------------------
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

-- Owners may revoke (set revoked_at) or rename any key bound to their user_id, including managed_slot keys.
-- protect_api_keys_immutable_columns() trigger guarantees user_id/owner_email/managed_slot/key_hash/revoked_at
-- cannot be tampered with or un-revoked.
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

-- ---------------------------------------------------------------------------
-- 3. Strict factor binding + live aal2 session check for recovery codes
-- ---------------------------------------------------------------------------
-- Backfill factor_id ONLY when a user has exactly one unambiguous verified factor;
-- retire any ambiguous/orphaned legacy rows with NULL factor_id.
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

delete from public.mfa_recovery_codes
where factor_id is null;

alter table public.mfa_recovery_codes
  alter column factor_id set not null;

-- Drop 3-arg signature cleanly before creating 4-arg session-validated replacement RPC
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

-- Require a live verified factor matching rc.factor_id on every recovery claim.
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
      where f.id = rc.factor_id
        and f.user_id = p_user_id
        and f.status = 'verified'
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

-- ---------------------------------------------------------------------------
-- 4. Cascade-safe delete_events trigger (never fails when auth.users is deleted)
-- ---------------------------------------------------------------------------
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
