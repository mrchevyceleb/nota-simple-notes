-- Cross-device theme & appearance preferences for Nota.
-- Strictly user-owned, MFA-gated, excluded from agent API JWTs, and Realtime-enabled.

create table if not exists public.user_preferences (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  theme_config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint user_preferences_theme_config_is_object
    check (jsonb_typeof(theme_config) = 'object')
);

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

alter table public.user_preferences enable row level security;

revoke all on table public.user_preferences from public, anon;
grant select, insert, update on table public.user_preferences to authenticated;
grant select, insert, update, delete on table public.user_preferences to service_role;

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
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_preferences'
  ) then
    alter publication supabase_realtime add table public.user_preferences;
  end if;
end $$;

notify pgrst, 'reload schema';
