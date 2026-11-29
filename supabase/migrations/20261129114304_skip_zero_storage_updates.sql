-- Avoid rewriting the singleton budget row when logical size is unchanged.
-- Preserve the exact same size estimator and transaction/trigger permissions.
create or replace function private.account_storage() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare delta bigint:=0;begin
 if tg_op<>'DELETE' then delta:=octet_length(to_jsonb(new)::text)+256;end if;
 if tg_op<>'INSERT' then delta:=delta-octet_length(to_jsonb(old)::text)-256;end if;
 if delta<>0 then
  update private.storage_budget set live_bytes=greatest(0,live_bytes+delta) where singleton;
 end if;
 return null;
end $$;
