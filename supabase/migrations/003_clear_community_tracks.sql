-- Clear all existing community and legacy track records from public.tracks.
-- Official built-in tracks live directly in application code (STARTER_TRACKS).
-- The empty public.tracks table, RLS policies, and indexes remain intact for future publishing.

delete from public.tracks;
