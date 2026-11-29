-- Only an initial, paused cutover can derive this snapshot from the live ledger.
do $$ begin
 if exists(select 1 from public.bandwidth_history_days)
 or exists(select 1 from public.metric_samples where received_at>=(select cutoff from migration_cutover))
 then raise exception 'Post-cutover samples exist; use the frozen overlap CSV repair workflow';end if;
end $$;
-- Freeze the recovered overlap before enabling the modern agent.
create temporary table recovered_daily_at_cutover on commit drop as
select device_id,(bucket at time zone 'UTC')::date as day,interface_name,role,
 sum(rx_bytes) as recovered_rx_bytes,sum(tx_bytes) as recovered_tx_bytes
from public.bandwidth_buckets cross join migration_cutover
where bucket+interval '15 minutes'<=cutoff
group by 1,2,3,4;
