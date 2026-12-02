-- TurboDrifter Authentication, Profiles, Track Ownership, Session Revocation & Storage RLS
-- Run in Supabase SQL Editor or via `supabase db push`

create extension if not exists "pgcrypto";

-- 1. User Profiles (canonical identity keyed by auth.users UUID)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text not null default 'Apex Driver',
  avatar_url text,
  role text not null default 'racer'
    check (role in ('racer', 'track_creator', 'administrator')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Automatically provision a least-privilege 'racer' profile when a user signs up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, avatar_url, role)
  values (
    new.id,
    new.email,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      split_part(coalesce(new.email, 'Driver'), '@', 1)
    ),
    new.raw_user_meta_data ->> 'avatar_url',
    'racer'
  )
  on conflict (id) do update
    set email = excluded.email,
        display_name = coalesce(nullif(public.profiles.display_name, ''), excluded.display_name),
        avatar_url = coalesce(public.profiles.avatar_url, excluded.avatar_url),
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Prevent non-service-role callers from self-escalating profile.role
create or replace function public.prevent_role_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('role', true) = 'authenticated' and new.role is distinct from old.role then
    raise exception 'Permission denied: role cannot be changed from client context';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_prevent_role_escalation on public.profiles;
create trigger trg_prevent_role_escalation
  before update on public.profiles
  for each row execute function public.prevent_role_escalation();

-- Auto-delete auth.users login when public.profiles row is deleted (prevents removed users from re-logging in)
create or replace function public.handle_profile_deleted()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  delete from auth.users where id = old.id;
  return old;
end;
$$;

drop trigger if exists on_profile_deleted on public.profiles;
create trigger on_profile_deleted
  after delete on public.profiles
  for each row execute function public.handle_profile_deleted();

-- 2. Published Community Tracks (owner_id strictly bound to profiles/auth.users UUID)
create table if not exists public.tracks (
  id text primary key,
  map_code text not null unique,
  version integer not null default 1 check (version >= 1),
  status text not null default 'published' check (status in ('published', 'deleted')),
  owner_id uuid references public.profiles(id) on delete cascade,
  author_name text not null,
  name text not null,
  theme text not null,
  road_width integer not null check (road_width between 10 and 24),
  control_points jsonb not null,
  boost_pads jsonb not null default '[0.15, 0.55]'::jsonb,
  obstacles jsonb not null default '[]'::jsonb,
  elevation_scale real,
  curb_style text,
  prop_count integer not null default 0,
  asset_key text,
  is_built_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_tracks_status on public.tracks (status);
create index if not exists idx_tracks_owner_id on public.tracks (owner_id);
create index if not exists idx_tracks_map_code on public.tracks (map_code);

-- 3. Server-Side Session Revocation Log (blocks replayed tokens after logout/rotation)
create table if not exists public.revoked_sessions (
  token_hash text primary key,
  user_id uuid references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  revoked_at timestamptz not null default now()
);

create index if not exists idx_revoked_sessions_exp on public.revoked_sessions (expires_at);

-- 4. Enable Row Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.tracks enable row level security;
alter table public.revoked_sessions enable row level security;

-- Helper function checking admin role safely without recursive RLS overhead
create or replace function public.is_admin(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = uid and p.role = 'administrator'
  );
$$;

-- Profiles RLS Policies
drop policy if exists "Profiles: self or admin read" on public.profiles;
create policy "Profiles: self or admin read"
  on public.profiles for select
  to authenticated
  using (id = auth.uid() or public.is_admin(auth.uid()));

drop policy if exists "Profiles: self update" on public.profiles;
create policy "Profiles: self update"
  on public.profiles for update
  to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Tracks RLS Policies
drop policy if exists "Tracks: public read published" on public.tracks;
create policy "Tracks: public read published"
  on public.tracks for select
  to anon, authenticated
  using (status = 'published');

drop policy if exists "Tracks: owners and admins read own" on public.tracks;
create policy "Tracks: owners and admins read own"
  on public.tracks for select
  to authenticated
  using (owner_id = auth.uid() or public.is_admin(auth.uid()));

drop policy if exists "Tracks: authenticated owner insert" on public.tracks;
create policy "Tracks: authenticated owner insert"
  on public.tracks for insert
  to authenticated
  with check (
    owner_id = auth.uid()
    and is_built_in = false
    and status = 'published'
  );

drop policy if exists "Tracks: owner or admin update" on public.tracks;
create policy "Tracks: owner or admin update"
  on public.tracks for update
  to authenticated
  using (
    is_built_in = false
    and (owner_id = auth.uid() or public.is_admin(auth.uid()))
  )
  with check (
    is_built_in = false
    and (owner_id = auth.uid() or public.is_admin(auth.uid()))
  );

drop policy if exists "Tracks: owner or admin delete" on public.tracks;
create policy "Tracks: owner or admin delete"
  on public.tracks for delete
  to authenticated
  using (
    is_built_in = false
    and (owner_id = auth.uid() or public.is_admin(auth.uid()))
  );

-- Revoked sessions: backend service-role only (no client access)
drop policy if exists "Revoked sessions: deny all client access" on public.revoked_sessions;
create policy "Revoked sessions: deny all client access"
  on public.revoked_sessions for all
  to anon, authenticated
  using (false)
  with check (false);

-- 5. Supabase Storage Bucket & Policies for compressed track assets
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'track-assets',
  'track-assets',
  false,
  5242880,
  array['application/json', 'application/gzip', 'application/octet-stream']
)
on conflict (id) do nothing;

drop policy if exists "Track assets: read published or own" on storage.objects;
create policy "Track assets: read published or own"
  on storage.objects for select
  to anon, authenticated
  using (
    bucket_id = 'track-assets'
    and (
      (auth.uid() is not null and (storage.foldername(name))[1] = auth.uid()::text)
      or exists (
        select 1 from public.tracks t
        where t.asset_key = (storage.foldername(name))[2]
          and t.status = 'published'
      )
      or public.is_admin(auth.uid())
    )
  );

drop policy if exists "Track assets: owner upload" on storage.objects;
create policy "Track assets: owner upload"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'track-assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Track assets: owner or admin update" on storage.objects;
create policy "Track assets: owner or admin update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'track-assets'
    and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin(auth.uid()))
  );

drop policy if exists "Track assets: owner or admin delete" on storage.objects;
create policy "Track assets: owner or admin delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'track-assets'
    and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin(auth.uid()))
  );

-- 5b. Public CDN Storage Bucket for 3D car and environment models + GLB textures
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'game-models',
  'game-models',
  true,
  15728640,
  array[
    'model/gltf-binary',
    'model/gltf+json',
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/json',
    'application/octet-stream'
  ]
)
on conflict (id) do nothing;

drop policy if exists "Game models: public read" on storage.objects;
create policy "Game models: public read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'game-models');

-- 6. Driver Vehicle Customization & Cloud Studio Drafts (moved from localStorage to Supabase)
alter table public.profiles
  add column if not exists car_config jsonb;

create table if not exists public.studio_drafts (
  id text primary key,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  track jsonb not null,
  environment jsonb not null,
  props jsonb not null default '[]'::jsonb,
  source_track_id text,
  map_code text,
  version integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_studio_drafts_owner on public.studio_drafts (owner_id, updated_at desc);

alter table public.studio_drafts enable row level security;

drop policy if exists "Studio drafts: owner read" on public.studio_drafts;
create policy "Studio drafts: owner read"
  on public.studio_drafts for select
  to authenticated
  using (owner_id = auth.uid());

drop policy if exists "Studio drafts: owner insert" on public.studio_drafts;
create policy "Studio drafts: owner insert"
  on public.studio_drafts for insert
  to authenticated
  with check (owner_id = auth.uid());

drop policy if exists "Studio drafts: owner update" on public.studio_drafts;
create policy "Studio drafts: owner update"
  on public.studio_drafts for update
  to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "Studio drafts: owner delete" on public.studio_drafts;
create policy "Studio drafts: owner delete"
  on public.studio_drafts for delete
  to authenticated
  using (owner_id = auth.uid());

-- 7. Explicit Schema & Table Grants (required so service_role / PostgREST never hits 42501 permission denied)
grant usage on schema public to anon, authenticated, service_role;

grant all on table public.profiles to service_role;
grant select, update on table public.profiles to authenticated;

grant all on table public.tracks to service_role;
grant select on table public.tracks to anon;
grant select, insert, update, delete on table public.tracks to authenticated;

grant all on table public.studio_drafts to service_role;
grant select, insert, update, delete on table public.studio_drafts to authenticated;

grant all on table public.revoked_sessions to service_role;
