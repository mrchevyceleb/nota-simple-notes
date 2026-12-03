create table if not exists public.folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  color_index integer,
  created_at timestamptz not null default now()
);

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

create index if not exists folders_user_id_idx on public.folders (user_id);
create unique index if not exists folders_user_id_name_key on public.folders (user_id, name);
create index if not exists notes_user_id_idx on public.notes (user_id);
create index if not exists notes_folder_id_idx on public.notes (folder_id);

create or replace function public.bump_note_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := greatest(now(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;

drop trigger if exists set_notes_updated_at on public.notes;
create trigger set_notes_updated_at
  before update on public.notes
  for each row
  execute function public.bump_note_updated_at();

alter table public.folders enable row level security;
alter table public.notes enable row level security;

revoke all on table public.folders, public.notes from anon;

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

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'folders') then
    alter publication supabase_realtime add table public.folders;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notes') then
    alter publication supabase_realtime add table public.notes;
  end if;
end $$;

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid default auth.uid() references auth.users (id) on delete cascade,
  owner_email text,
  name text not null default 'Agent API key',
  key_prefix text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  constraint api_keys_user_or_owner_email_check
    check (user_id is not null or (owner_email is not null and length(trim(owner_email)) > 0))
);

create index if not exists api_keys_user_id_idx on public.api_keys (user_id);

alter table public.api_keys enable row level security;

revoke all on table public.api_keys from anon;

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
