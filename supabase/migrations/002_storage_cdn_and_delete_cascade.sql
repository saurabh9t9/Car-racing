-- TurboDrifter Migration 002: Public CDN Bucket (game-models), Profile Delete Cascade & Auth Cleanup
-- Safe & idempotent: run in Supabase SQL Editor on existing databases.

-- 1. Cascade published tracks when a user's profile/account is deleted
do $$
declare
  fk_name text;
begin
  select tc.constraint_name
  into fk_name
  from information_schema.table_constraints tc
  join information_schema.key_column_usage kcu
    on tc.constraint_name = kcu.constraint_name
   and tc.table_schema = kcu.table_schema
  where tc.table_schema = 'public'
    and tc.table_name = 'tracks'
    and tc.constraint_type = 'FOREIGN KEY'
    and kcu.column_name = 'owner_id'
  limit 1;

  if fk_name is not null then
    execute format('alter table public.tracks drop constraint %I', fk_name);
  end if;

  alter table public.tracks
    add constraint tracks_owner_id_fkey
    foreign key (owner_id) references public.profiles(id) on delete cascade;
exception
  when duplicate_object then null;
end $$;

-- 2. Auto-delete auth.users when a row is deleted from public.profiles
--    (Prevents manually removed users from signing back in with email/password or OAuth)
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

-- 3. Public-read CDN Storage Bucket for 3D vehicle & environment GLB models and textures
--    Only backend service_role can insert/update/delete; anon & authenticated can read via CDN URL.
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
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Game models: public read" on storage.objects;
create policy "Game models: public read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'game-models');
