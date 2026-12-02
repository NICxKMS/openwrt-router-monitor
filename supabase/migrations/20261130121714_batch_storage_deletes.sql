-- Retention and device removal delete many rows in one statement. Account
-- for their logical bytes once, rather than rewriting the singleton per row.
-- Keep the existing estimator, INSERT/UPDATE triggers, and budget thresholds.
create function private.account_storage_deleted_rows() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare removed_bytes bigint;
begin
 select coalesce(sum(octet_length(to_jsonb(r)::text)::bigint+256),0)
 into removed_bytes from deleted_rows r;
 if removed_bytes>0 then
  update private.storage_budget set live_bytes=greatest(0,live_bytes-removed_bytes) where singleton;
 end if;
 return null;
end $$;
revoke execute on function private.account_storage_deleted_rows() from public,anon,authenticated;

do $$ declare relation text;begin
 foreach relation in array array['public.metric_samples','public.system_logs','public.metric_rollups','public.bandwidth_buckets','private.ingest_batches'] loop
  execute format('drop trigger storage_accounting on %s',relation);
  execute format('create trigger storage_accounting after insert or update on %s for each row execute function private.account_storage()',relation);
  execute format('create trigger storage_accounting_delete after delete on %s referencing old table as deleted_rows for each statement execute function private.account_storage_deleted_rows()',relation);
 end loop;
end $$;
