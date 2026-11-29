-- Requires temporary migration_cutover and recovered_daily_at_cutover.
-- Import exact source records and frozen overlap only. No future runtime read of bandwidth_daily.
insert into public.bandwidth_history_days(device_id,day,interface_name,role,rx_bytes,tx_bytes,coverage_s,cutover_at,recovered_rx_bytes,recovered_tx_bytes)
select h.device_id,h.day,h.interface_name,h.role,h.rx_bytes,h.tx_bytes,h.coverage_s,c.cutoff,
 case when r.device_id is null then 0 else r.recovered_rx_bytes end,
 case when r.device_id is null then 0 else r.recovered_tx_bytes end
from public.bandwidth_daily h cross join migration_cutover c
left join recovered_daily_at_cutover r on (r.device_id,r.day,r.interface_name,r.role)=(h.device_id,h.day,h.interface_name,h.role)
where h.day::timestamp at time zone 'UTC'<c.cutoff
on conflict(device_id,day,interface_name,role) do nothing;
-- Reject conflicts or unrepresented source rows, rather than silently changing history.
do $$ begin
 if exists(select 1 from recovered_daily_at_cutover r where not exists(
   select 1 from public.bandwidth_daily h where (h.device_id,h.day,h.interface_name,h.role)=(r.device_id,r.day,r.interface_name,r.role)))
 then raise exception 'Recovered snapshot contains unmatched historical day'; end if;
 if exists(select 1 from public.bandwidth_daily h cross join migration_cutover c
  left join recovered_daily_at_cutover r on (r.device_id,r.day,r.interface_name,r.role)=(h.device_id,h.day,h.interface_name,h.role)
  left join public.bandwidth_history_days a on (a.device_id,a.day,a.interface_name,a.role)=(h.device_id,h.day,h.interface_name,h.role)
  where h.day::timestamp at time zone 'UTC'<c.cutoff and
   (a.device_id is null or (a.rx_bytes,a.tx_bytes,a.coverage_s,a.cutover_at,a.recovered_rx_bytes,a.recovered_tx_bytes)
    is distinct from (h.rx_bytes,h.tx_bytes,h.coverage_s,c.cutoff,
     case when r.device_id is null then 0 else r.recovered_rx_bytes end,
     case when r.device_id is null then 0 else r.recovered_tx_bytes end)))
 then raise exception 'Historical import conflict';end if;
end $$;
select count(*) as imported_days,sum(rx_bytes) as original_rx,sum(tx_bytes) as original_tx,
 sum(recovered_rx_bytes) as recovered_rx,sum(recovered_tx_bytes) as recovered_tx from public.bandwidth_history_days;
