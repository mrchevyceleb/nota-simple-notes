-- Enforce 2FA (AAL2) inside Postgres RLS whenever a user has enrolled a verified MFA factor,
-- isolate agent API tokens from managing credentials, support hash-only owner API keys in DB,
-- and create service-role-only salted/hashed single-use MFA recovery codes.

create or replace function public.mfa_satisfied()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    auth.uid() is not null
    and (
      (auth.jwt() ->> 'aal') = 'aal2'
      or not exists (
        select 1
        from auth.mfa_factors
        where user_id = auth.uid()
          and status = 'verified'
      )
    );
$$;

revoke all on function public.mfa_satisfied() from public, anon;
grant execute on function public.mfa_satisfied() to authenticated, service_role;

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

-- Allow pre-provisioned hash-only owner API keys (bound by owner_email until first signup),
-- so plaintext agent keys are never stored in the API server's runtime env or database.
alter table public.api_keys
  alter column user_id drop not null,
  add column if not exists owner_email text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'api_keys_user_or_owner_email_check'
      and conrelid = 'public.api_keys'::regclass
  ) then
    alter table public.api_keys
      add constraint api_keys_user_or_owner_email_check
      check (user_id is not null or (owner_email is not null and length(trim(owner_email)) > 0));
  end if;
end $$;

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
    and public.mfa_satisfied()
    and coalesce(auth.jwt() ->> 'iss', '') <> 'nota-api'
  );

-- Single-use salted/hashed MFA recovery codes (service_role only; never readable by anon/authenticated).
create table if not exists public.mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  code_salt text not null,
  code_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

create index if not exists mfa_recovery_codes_user_id_idx on public.mfa_recovery_codes (user_id);

alter table public.mfa_recovery_codes enable row level security;

revoke all on table public.mfa_recovery_codes from public, anon, authenticated;
grant select, insert, update, delete on table public.mfa_recovery_codes to service_role;
