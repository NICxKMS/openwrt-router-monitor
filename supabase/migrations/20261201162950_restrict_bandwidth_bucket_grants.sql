-- Existing Supabase projects can grant all public-table privileges by
-- default. RLS governs row operations, not TRUNCATE or maintenance.
-- Keep only owner-scoped read access and the existing backend role.
revoke all privileges on table public.bandwidth_buckets from public, anon, authenticated;
grant select on table public.bandwidth_buckets to authenticated;
