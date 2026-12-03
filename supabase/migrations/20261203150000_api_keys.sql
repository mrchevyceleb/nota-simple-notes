-- Per-user API keys for AI agents (TARDIS, etc.) plus service-role-only owner lookup.

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null default 'Agent API key',
  key_prefix text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists api_keys_user_id_idx on public.api_keys (user_id);

alter table public.api_keys enable row level security;

revoke all on table public.api_keys from anon;

drop policy if exists "own api keys" on public.api_keys;
create policy "own api keys" on public.api_keys
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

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
