import { useMemo } from 'react';
import { db } from './client';
import { useMonitor, useQuery } from './data';
import { num, object, resolveTimezone, routerTimezone, rows, summaryRefreshBucket, snapshotClock, type Row } from './model';

export function billingTotals(values:Row[]){
  if(!values.length)return null;
  const observed=(field:string)=>values.every(r=>num(r[field])!==null)?values.reduce((sum,r)=>sum+(num(r[field])??0),0):null;
  const rx=observed('rx_bytes'),tx=observed('tx_bytes');
  return {rx,tx,total:rx===null||tx===null?null:rx+tx,
    uncertain:values.reduce((sum,r)=>sum+(num(r.uncertain_intervals)??0),0),
    importedDays:values.reduce((sum,r)=>sum+(num(r.historical_days)??0),0),
    unallocatedDays:values.reduce((sum,r)=>sum+(num(r.unallocated_history_days)??0),0)};
}

/** One current-cycle read per active billing view. Independent of chart range.
 * Use the intentional refresh clock so paused and hidden views do not poll.
 */
export function useBillingSummary(){
  const {device,liveLatest,refreshAt,snapshotAnchor}=useMonitor();
  const billingClock=snapshotClock(snapshotAnchor,refreshAt);
  const timezone=resolveTimezone(device?.config.billing_timezone,routerTimezone(liveLatest));
  const billingDay=Math.min(31,Math.max(1,num(device?.config.billing_day)??1));
  const quotaGb=num(device?.config.monthly_quota_gb)??0;
  const formatter=useMemo(()=>new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}),[timezone]);
  const parts=formatter.formatToParts(new Date(billingClock));
  const asOfDay=['year','month','day'].map(key=>parts.find(p=>p.type===key)?.value).join('-');
  const query=useQuery(
    signal=>{const request=db!.rpc('billing_usage',{p_device_id:device!.id,...(snapshotAnchor!=null?{p_as_of:new Date(billingClock).toISOString()}:{})});return typeof request.abortSignal==='function'?request.abortSignal(signal):request;},
    [device?.id,billingDay,timezone,asOfDay,snapshotAnchor],[summaryRefreshBucket(billingClock)],
  );
  const ready=query.isCurrent&&!query.loading&&!query.error;
  const billing=ready?object(query.data):{};
  const currentBilling=rows(billing.current),previousBilling=rows(billing.previous);
  const currentTotals=billingTotals(currentBilling),previousTotals=billingTotals(previousBilling);
  const cycleBytes=currentTotals?.total??null;
  const quotaPct=quotaGb>0&&cycleBytes!==null?cycleBytes/(quotaGb*1e9)*100:null;
  const quotaEstimated=Boolean(currentTotals&&(currentTotals.uncertain>0||currentTotals.unallocatedDays>0));
  return {query,billing,currentBilling,previousBilling,currentTotals,previousTotals,cycleBytes,quotaPct,quotaEstimated,quotaGb,timezone,billingDay,asOfDay,
    cycleStartStr:String(billing.cycle_start??'—'),cycleEndStr:String(billing.cycle_end??'—')};
}
