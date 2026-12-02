-- Fix track-assets Storage SELECT RLS policy path expression
-- Previous policy checked (storage.foldername(name))[2], which evaluated to NULL
-- for objects stored at `<owner_uuid>/<asset_key>.json.gz` (single folder depth).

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
        where t.status = 'published'
          and t.asset_key is not null
          and storage.filename(name) = (t.asset_key || '.json.gz')
          and (
            (t.owner_id is not null and (storage.foldername(name))[1] = t.owner_id::text)
            or (t.owner_id is null and (storage.foldername(name))[1] = 'shared')
          )
      )
      or public.is_admin(auth.uid())
    )
  );
