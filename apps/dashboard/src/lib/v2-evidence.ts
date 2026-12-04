import type {Overview} from '@nicx/shared/v2/overview';
import {receiptFreshness} from '@nicx/shared/v2/overview';
import {observationState,currentSelective,coreValues,memoryUsed} from './v2-live';

export function evidenceCurrent(readAt:string|null,paused:boolean,failed:boolean,now=Date.now()){
 const age=readAt===null?NaN:now-Date.parse(readAt);
 return !paused&&!failed&&Number.isFinite(age)&&age>=0&&age<=120000;
}
export function healthEvidence(o:Overview,current:boolean){
 const probe=currentSelective(o,'connectivity'),state=observationState(o,'connectivity');
 const fresh=current&&state.quality==='Valid'&&state.freshness==='within reported publication window'&&state.policy==='enabled';
 const receipt=receiptFreshness(o);
 const maintenance=o.maintenance.status;
 return {
  internet:{text:probe?.ipv4_reachable===true?'IPv4 probe reached target':probe?.ipv4_reachable===false?'IPv4 probe failed':'Reachability not established',tone:fresh&&probe?.ipv4_reachable===true?'good':fresh&&probe?.ipv4_reachable===false?'attention':'neutral',fresh,latency:probe?.ipv4_latency_ms??null,reason:state.quality+' · '+state.freshness},
  reporting:{text:receipt==='Recently connected'?'Recent upload received':receipt==='No recent active receipt'?'No recent upload received':receipt,tone:current&&receipt==='Recently connected'?'good':current&&receipt==='No recent active receipt'?'attention':'neutral'},
  maintenance:{text:maintenance==='current'?'Recently completed':maintenance==='delayed'?'Maintenance delayed':maintenance==='never_run'?'Not yet observed':'Clock uncertain',tone:current&&maintenance==='delayed'?'attention':'neutral'}
 } as const;
}
export function availableMemory(o:Overview){
 const v=coreValues(o,'memory');
 return memoryUsed(v)===null?null:{availableKiB:v!.mem_available_kb as number,totalKiB:v!.mem_total_kb as number};
}
