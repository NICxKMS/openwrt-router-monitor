import {trafficScopeSchema,type TrafficScope} from '@nicx/shared/v2/billing';
import {resolveHistoryRange,type HistoryRange,type ResolutionChoice} from './v2-history-range';
export const viewPages=['Overview','History','Logs','Usage','Diagnostics','Alerts','Settings'] as const;
export type ViewPage=typeof viewPages[number];
const detailStreams=['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health','structural'] as const;
const rollups=new Set<string>(['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','conntrack']);
export type QuotaInvestigation={scope:TrafficScope;start:string;end:string;revision:string};
export type ViewIntent={page:ViewPage;billing?:QuotaInvestigation;detail?:string;stream?:string;range?:HistoryRange;tier?:ResolutionChoice;compare?:boolean;notice?:string};
const overview=(detail?:string):ViewIntent=>({page:'Overview',...(detail?{detail}:{})});
const history=(stream:string):ViewIntent=>({page:'History',stream});
const legacy:Record<string,ViewIntent>={
 'Overview':overview(),'CPU & system':overview('cpu'),'Memory':overview('memory'),'Network':{page:'Usage'},'Wi-Fi':overview('wifi'),
 'Internet & ISP':overview('connectivity'),'DNS & adblock':overview('services'),'Logs':{page:'Logs'},'Diagnostics':{page:'Diagnostics'},
 'Firmware comparison':{page:'History',compare:true},'Alerts':{page:'Alerts'},'Settings':{page:'Settings'}
};
const sections:Record<string,Record<string,ViewIntent>>={
 'CPU & system':{'Processor utilization':history('cpu'),'CPU cores':overview('cpu'),'Top tasks by CPU':overview('process_cpu'),'Network interrupt distribution':overview('hardware'),'Thermal zones':overview('temperature'),'Filesystem capacity':overview('filesystem'),'Firewall & connection tracking':overview('conntrack')},
 'Memory':{'Available memory':history('memory'),'Service and process memory':overview('process_memory'),'Top processes (RSS)':overview('process_memory'),'Linux RAM accounting':overview('memory'),'Firmware memory reservations':overview('hardware'),'Kernel memory categories':overview('memory'),'Memory pressure & VM counters':overview('pressure')},
 'Network':{'Billing cycle':{page:'Usage'},'Daily internet usage':{page:'Usage'},'Internet speed (Rx & Tx)':{...history('traffic'),notice:'Traffic history shows observed bytes. Historical rate comparison is not available here.'},'SQM and queue disciplines':overview('sqm')},
 'Wi-Fi':{'Associated stations':overview('wifi'),'Radios and channel state':overview('wifi'),'Wireless & acceleration capabilities':overview('structural')},
 'Internet & ISP':{'Internet reachability':overview('connectivity'),'WAN link speed (Rx & Tx)':{...history('traffic'),notice:'Traffic history shows observed bytes, not historical link speed.'}},
 'DNS & adblock':{'DNS resolver health':overview('connectivity'),'Ad blocking (AdBlock Fast)':overview('services'),'All monitored router services':overview('services')},
 'Alerts':{'Alerts':{page:'Alerts'},'Threshold rules':{page:'Alerts'}}
};
const invalid=():ViewIntent=>({...overview(),notice:'Invalid or unsupported bookmark. Showing Overview instead.'});
const date=(s:string|null)=>s!==null&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
export function parseViewHash(hash:string,now=new Date()):ViewIntent{
 if(!hash||hash==='#')return overview();
 if(hash.length>1024)return invalid();
 try{
  if(!hash.startsWith('#v2/')){
   const [page,section,...extra]=hash.slice(1).split('/').map(decodeURIComponent);
   if(extra.length||!Object.hasOwn(legacy,page))return invalid();
   if(section!==undefined){
    const map=Object.hasOwn(sections,page)?sections[page]:{};
    if(Object.hasOwn(map,section))return {...map[section],notice:map[section].notice??'Legacy bookmark mapped to the corresponding V2 view.'};
    return {...legacy[page],notice:'Legacy subsection is not available as a direct link. Showing the corresponding V2 page.'};
   }
   return legacy[page];
  }
  const [name,query='',...extra]=hash.slice(4).split('?');
  if(extra.length||!viewPages.includes(name as ViewPage))return invalid();
  const page=name as ViewPage,params=new URLSearchParams(query);
  const allowed=page==='Overview'?['detail']:page==='History'?['stream','from','to','tier','compare']:page==='Logs'?['stream','from','to','tier']:[];
  if([...params.keys()].some(k=>!allowed.includes(k)||params.getAll(k).length!==1))return invalid();
  if(page==='Overview'){
   const detail=params.get('detail');return detail===null?{page}:detailStreams.includes(detail as typeof detailStreams[number])?{page,detail}:invalid();
  }
  if(page!=='History'&&page!=='Logs')return {page};
  const stream=params.get('stream')??(page==='Logs'?'logs':'cpu');
  if(page==='Logs'?!['logs','critical'].includes(stream):!detailStreams.includes(stream as typeof detailStreams[number]))return invalid();
  if(params.has('compare'))return page==='History'&&params.get('compare')==='1'&&params.size===1?{page,compare:true}:invalid();
  const from=params.get('from'),to=params.get('to'),tier=params.get('tier')??'auto';
  if(!['auto','raw','hour','day','week','month','year'].includes(tier))return invalid();
  if(from===null&&to===null)return params.has('tier')?invalid():{page,stream};
  if(!date(from)||!date(to)||Date.parse(to!)>+now)return invalid();
  const range={from:from!,to:to!};
  if(!resolveHistoryRange(range,tier as ResolutionChoice,now,page==='History'&&rollups.has(stream),page==='Logs'))return invalid();
  return {page,stream,range,tier:tier as ResolutionChoice};
 }catch{return invalid();}
}
export function viewHash(view:ViewIntent){
 const p=new URLSearchParams();
 if(view.page==='Overview'&&view.detail)p.set('detail',view.detail);
 if(view.compare)p.set('compare','1');
 else if(view.page==='History'||view.page==='Logs'){
  if(view.stream)p.set('stream',view.stream);
  if(view.range){p.set('from',view.range.from);p.set('to',view.range.to);p.set('tier',view.tier??'auto');}
 }
 return '#v2/'+view.page+(p.size?'?'+p:'');
}
const incidentStreams:Record<string,string>={cpu:'cpu',memory:'memory',mem_available_kb:'memory',temperature:'temperature',latency_ms:'connectivity',loss_pct:'connectivity',reachability_ipv4:'connectivity',reachability_ipv6:'connectivity',reachability_dns:'connectivity',memory_psi_full_avg10:'pressure',oom:'pressure',allocation_failure:'pressure',ath11k:'wifi',conntrack_pct:'conntrack'};
// Billing cycle boundaries are calendar instants. Refuse timestamps with
// precision that Date cannot represent instead of silently rounding them.
export function exactCycleInstant(value:unknown):string|null{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3}0*)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
 const time=Date.parse(value);
 return Number.isFinite(time)?new Date(time).toISOString():null;
}
export function quotaInvestigation(scope:unknown,start:unknown,end:unknown,revision:unknown):QuotaInvestigation|null{
 const parsed=trafficScopeSchema.safeParse(scope),a=exactCycleInstant(start),b=exactCycleInstant(end);
 if(!parsed.success||!a||!b||Date.parse(a)>=Date.parse(b)||typeof revision!=='string'||! /^(0|[1-9][0-9]{0,17})$/.test(revision))return null;
 return {scope:parsed.data,start:a,end:b,revision};
}
export function incidentView(metric:string,at:string,now=Date.now(),billing?:QuotaInvestigation|null):ViewIntent|null{
 const when=Date.parse(at);if(!Number.isFinite(when)||when>now||!Number.isFinite(now))return null;
 if(metric==='billing_quota')return {page:'Usage',...(billing?{billing}:{}),notice:billing?'Selected the incident billing scope, cycle and policy revision. Later retained totals are not a reconstruction of the original quota decision.':'Original billing context is unavailable; this opens the current usage view, not the original quota decision.'};
 const stream=Object.hasOwn(incidentStreams,metric)?incidentStreams[metric]:null;
 const range={from:new Date(when-90*60000).toISOString(),to:new Date(Math.min(now,when+30*60000)).toISOString()};
 return {page:stream?'History':'Logs',stream:stream??'critical',range,tier:stream&&when<now-2*86400000?'auto':'raw',notice:'Investigation around the recorded detection time, not proof of the fault time or cause.'};
}
