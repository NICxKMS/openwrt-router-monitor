import {validOffsetInstant} from './v2-date-guard';
import {trafficScopeSchema,type TrafficScope} from '@nicx/shared/v2/billing';
import {resolveHistoryRange,type HistoryRange,type ResolutionChoice} from './v2-history-range';
export const viewPages=['Overview','History','Logs','Usage','Diagnostics','Alerts','Settings','Home','Network','System','Activity','Explore','Reporting'] as const;
export const domainSections={Network:['internet','wifi','sqm','interfaces'],System:['resources','tasks','kernel','firmware'],Activity:['incidents','logs','diagnostics'],Settings:['connection','display','alerts','data'],Usage:['period','daily','archive']} as const;
export const productPages=['Home','Network','Usage','System','Activity','Explore','Settings'] as const;
export type ViewPage=typeof viewPages[number];
const detailStreams=['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health','structural'] as const;
const rollups=new Set<string>(['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','conntrack']);
export type QuotaInvestigation={scope:TrafficScope;start:string;end:string;revision:string};
export type ChartMetric='primary'|'secondary'|'weighted';
export type ViewIntent={page:ViewPage;chartMetric?:ChartMetric;section?:string;cycle?:boolean;tracks?:string[];scenario?:'slow'|'wifi'|'sqm'|'memory';billing?:QuotaInvestigation;detail?:string;stream?:string;range?:HistoryRange;tier?:ResolutionChoice;compare?:boolean;notice?:string};
const history=(stream:string):ViewIntent=>({page:'History',stream});
const invalid=():ViewIntent=>({page:'Home',notice:'Invalid or unsupported bookmark. Showing Home instead.'});
const date=(s:string|null)=>s!==null&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
export function parseViewHash(hash:string,now=new Date()):ViewIntent{
 if(!hash||hash==='#')return {page:'Home'};
 if(hash.length>1024)return invalid();
 try{
  if(!hash.startsWith('#v2/'))return invalid();
  const [name,query='',...extra]=hash.slice(4).split('?');
  if(extra.length||!viewPages.includes(name as ViewPage))return invalid();
  const page=name as ViewPage,params=new URLSearchParams(query);
  if(page==='Home'||page==='Reporting')return params.size===0?{page}:invalid();
  if(page==='Explore'){
   if(params.has('scenario')){const scenario=params.get('scenario');return params.size===1&&['slow','wifi','sqm','memory'].includes(scenario??'')?{page,scenario:scenario as ViewIntent['scenario']}:invalid();}
   const tracks=params.get('tracks');if(params.getAll('tracks').length>1)return invalid();
   if(tracks!==null){const selected=tracks.split(',');if(selected.length<2||selected.length>3||new Set(selected).size!==selected.length||selected.some(x=>!rollups.has(x)))return invalid();params.delete('tracks');
    if(!params.has('from')||!params.has('to')||params.has('compare')||params.has('stream')||params.has('metric'))return invalid();
    const base=parseViewHash('#v2/History?stream='+selected[0]+'&'+params,now);
    return base.page==='History'&&base.range?{...base,page,tracks:selected}:invalid();
   }
   const base=parseViewHash('#v2/History'+(query?'?'+query:''),now);
   return base.page==='History'?{...base,page}:invalid();
  }
  if(Object.hasOwn(domainSections,page)&&params.has('section')){
   const section=params.get('section')!;
   if(params.getAll('section').length!==1||!(domainSections[page as keyof typeof domainSections] as readonly string[]).includes(section))return invalid();
   params.delete('section');
   if(page==='Activity'&&section==='logs'){
    const base=parseViewHash('#v2/Logs'+(params.size?'?'+params:''),now);
    return base.page==='Logs'?{...base,page,section}:invalid();
   }
   if(page==='Usage'&&section==='period'&&params.size===1&&params.get('cycle')==='1')return {page,section,cycle:true};
   return params.size?invalid():{page,section};
  }

  const allowed=page==='Overview'?['detail']:page==='History'?['stream','from','to','tier','compare','metric']:page==='Logs'?['stream','from','to','tier']:[];
  if([...params.keys()].some(k=>!allowed.includes(k)||params.getAll(k).length!==1))return invalid();
  if(page==='Overview'){
   const detail=params.get('detail');return detail===null?{page}:detailStreams.includes(detail as typeof detailStreams[number])?{page,detail}:invalid();
  }
  if(page!=='History'&&page!=='Logs')return {page};
  const stream=params.get('stream')??(page==='Logs'?'logs':'cpu');
  if(page==='Logs'?!['logs','critical'].includes(stream):!detailStreams.includes(stream as typeof detailStreams[number]))return invalid();
  if(params.has('compare'))return page==='History'&&params.get('compare')==='1'&&params.size===1?{page,compare:true}:invalid();
  const from=params.get('from'),to=params.get('to'),tier=params.get('tier')??'auto';
  const chartMetric=params.get('metric');
  if(chartMetric!==null&&(page!=='History'||chartMetric!=='secondary'&&chartMetric!=='weighted'||
    (chartMetric==='secondary'&&!['cpu','memory','traffic','pressure','connectivity','wifi','sqm','conntrack'].includes(stream))||
    (chartMetric==='weighted'&&(stream!=='cpu'||from===null||tier==='raw'))))return invalid();
  const chart=chartMetric===null?{}:{chartMetric:chartMetric as ChartMetric};
  if(!['auto','raw','hour','day','week','month','year'].includes(tier))return invalid();
  if(from===null&&to===null)return params.has('tier')?invalid():{page,stream,...chart};
  if(!date(from)||!date(to)||Date.parse(to!)>+now)return invalid();
  const range={from:from!,to:to!};
  const resolved=resolveHistoryRange(range,tier as ResolutionChoice,now,page==='History'&&rollups.has(stream),page==='Logs');
  if(!resolved||chartMetric==='weighted'&&resolved.tier==='raw')return invalid();
  return {page,stream,range,tier:tier as ResolutionChoice,...chart};
 }catch{return invalid();}
}
export function viewHash(view:ViewIntent){
 const p=new URLSearchParams();
 if(view.section)p.set('section',view.section);
 if(view.page==='Explore'&&view.scenario)p.set('scenario',view.scenario);
 if(view.cycle&&view.page==='Usage'&&view.section==='period')p.set('cycle','1');
 if(view.page==='Overview'&&view.detail)p.set('detail',view.detail);
 if(view.compare)p.set('compare','1');
 else if(view.page==='History'||view.page==='Logs'||view.page==='Explore'||view.page==='Activity'&&view.section==='logs'){
  if(view.page==='Explore'&&view.tracks?.length)p.set('tracks',view.tracks.join(','));
  if(view.stream&&!view.tracks?.length)p.set('stream',view.stream);
  if((view.page==='History'||view.page==='Explore')&&!view.tracks?.length&&view.chartMetric&&view.chartMetric!=='primary')p.set('metric',view.chartMetric);
  if(view.range){p.set('from',view.range.from);p.set('to',view.range.to);p.set('tier',view.tier??'auto');}
 }
 return '#v2/'+view.page+(p.size?'?'+p:'');
}
const incidentStreams:Record<string,string>={cpu:'cpu',memory:'memory',mem_available_kb:'memory',temperature:'temperature',latency_ms:'connectivity',loss_pct:'connectivity',reachability_ipv4:'connectivity',reachability_ipv6:'connectivity',reachability_dns:'connectivity',memory_psi_full_avg10:'pressure',oom:'pressure',allocation_failure:'pressure',ath11k:'wifi',conntrack_pct:'conntrack'};
// Billing cycle boundaries are calendar instants. Refuse timestamps with
// precision that Date cannot represent instead of silently rounding them.
export function exactCycleInstant(value:unknown):string|null{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3}0*)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!validOffsetInstant(value))return null;
 const time=Date.parse(value);
 return Number.isFinite(time)?new Date(time).toISOString():null;
}
export function quotaInvestigation(scope:unknown,start:unknown,end:unknown,revision:unknown):QuotaInvestigation|null{
 const parsed=trafficScopeSchema.safeParse(scope),a=exactCycleInstant(start),b=exactCycleInstant(end);
 if(!parsed.success||!a||!b||Date.parse(a)>=Date.parse(b)||typeof revision!=='string'||! /^(0|[1-9][0-9]{0,17})$/.test(revision))return null;
 return {scope:parsed.data,start:a,end:b,revision};
}
export function incidentView(metric:string,at:string,now=Date.now(),billing?:QuotaInvestigation|null):ViewIntent|null{
 const when=Date.parse(at);if(!validOffsetInstant(at)||!Number.isFinite(when)||when>now||!Number.isFinite(now))return null;
 if(metric==='billing_quota')return {page:'Usage',...(billing?{billing}:{}),notice:billing?'Selected the incident billing scope, cycle and policy revision. Later retained totals are not a reconstruction of the original quota decision.':'Original billing context is unavailable; this opens the current usage view, not the original quota decision.'};
 const stream=Object.hasOwn(incidentStreams,metric)?incidentStreams[metric]:null;
 const range={from:new Date(when-90*60000).toISOString(),to:new Date(Math.min(now,when+30*60000)).toISOString()};
 return {page:stream?'History':'Logs',stream:stream??'critical',range,tier:stream&&when<now-2*86400000?'auto':'raw',notice:'Investigation around the recorded detection time, not proof of the fault time or cause.'};
}
