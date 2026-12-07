import {formatCoverage} from './v2-format';
import type {UsageTotals} from '@nicx/shared/v2/billing';
import type {Overview} from '@nicx/shared/v2/overview';
import {receiptFreshness} from '@nicx/shared/v2/overview';
import {observationState,currentSelective,coreValues,memoryUsed} from './v2-live';

export function evidenceCurrent(readAt:string|null,paused:boolean,failed:boolean,now=Date.now()){
 const age=readAt===null?NaN:now-Date.parse(readAt);
 return !paused&&!failed&&Number.isFinite(age)&&age>=0&&age<=120000;
}
export function healthEvidence(o:Overview,current:boolean){
 const probe=currentSelective(o,'connectivity'),state=observationState(o,'connectivity');
 // An inferred/estimated effective time does not establish confirmed current
 // timing even when the reported probe result and its measured zero are valid.
 const fresh=current&&state.quality==='Valid'&&state.freshness==='within reported publication window'&&state.policy==='enabled'&&state.observation?.clock_quality===2;
 const estimated=current&&state.freshness==='within reported publication window'&&state.observation?.clock_quality===1&&state.quality==='Valid'&&state.policy==='enabled';
 const receipt=receiptFreshness(o);
 const maintenance=o.maintenance.status;
 return {
  internet:{text:probe?.ipv4_reachable===true?'IPv4 probe reached target':probe?.ipv4_reachable===false?'IPv4 probe failed':'Reachability not established',tone:fresh&&probe?.ipv4_reachable===true?'good':fresh&&probe?.ipv4_reachable===false?'attention':'neutral',fresh,policy:state.policy,latency:probe?.ipv4_latency_ms??null,reason:(state.policy==='disabled'?'Disabled by reported policy · ':'')+state.quality+' · '+(estimated?'estimated observation time · current timing unconfirmed':state.freshness)},
  reporting:{text:receipt==='Recently connected'?'Recent upload received':receipt==='No recent active receipt'?'No recent upload received':receipt,tone:current&&receipt==='Recently connected'?'good':current&&receipt==='No recent active receipt'?'attention':'neutral'},
  maintenance:{text:maintenance==='current'?'Recently completed':maintenance==='delayed'?'Maintenance delayed':maintenance==='never_run'?'Not yet observed':'Clock uncertain',tone:current&&maintenance==='delayed'?'attention':'neutral'}
 } as const;
}
export function availableMemory(o:Overview){
 const v=coreValues(o,'memory');
 return memoryUsed(v)===null?null:{availableKiB:v!.mem_available_kb as number,totalKiB:v!.mem_total_kb as number};
}

// Floor each independently observed wall-time share; never turn a missing
// direction or uncertain interval into complete coverage.
export function billingEvidence(value:UsageTotals){
 const c=value.wall_coverage,elapsed=c?BigInt(c.elapsed_ms):0n;
 const share=(n:string)=>elapsed>0n?Number(BigInt(n)*10000n/elapsed)/100:null;
 return {
  rx:c?share(c.rx_observed_wall_ms):null,
  rxLabel:formatCoverage(c?.rx_observed_wall_ms,c?.elapsed_ms).label,
  tx:c?share(c.tx_observed_wall_ms):null,
  txLabel:formatCoverage(c?.tx_observed_wall_ms,c?.elapsed_ms).label,
  limited:!!c&&(c.retention_limited||c.rx_fragment_limit||c.tx_fragment_limit),
  boundary:BigInt(value.rx_possible_additional??'0')>0n||BigInt(value.tx_possible_additional??'0')>0n,
  unallocated:BigInt(value.unallocated_all_retained.rx_bytes??'0')>0n||BigInt(value.unallocated_all_retained.tx_bytes??'0')>0n
 };
}
