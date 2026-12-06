import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import './v2-analytics.css';

// A compact label must not turn distinct ticks into identical text.
// Escalate precision only when needed, and leave exact integer values to tables.
export function axisTicks(min:number,max:number){
 const values=[...new Set(Array.from({length:min===max?1:5},(_,i)=>min+(max-min)*i/4))];
 const distinct=(labels:string[])=>new Set(labels).size===values.length;
 const formats=[
  (v:number)=>v.toLocaleString(undefined,{notation:Math.abs(v)>=10000?'compact':'standard',maximumFractionDigits:2}),
  (v:number)=>v.toLocaleString(undefined,{maximumFractionDigits:6}),
  (v:number)=>v.toPrecision(12),
  (v:number)=>v.toPrecision(17)
 ];
 let labels=values.map(formats[0]);
 for(const format of formats.slice(1)){if(distinct(labels))break;labels=values.map(format);}
 return values.map((value,i)=>({value,label:labels[i]}));
}
// The source measure determines discrete ticks; a mean of counts is continuous.
export function measureTicks(min:number,max:number,integer=false,byteAxis=false,count=5){
 let multiplier=1,unit='';
 if(byteAxis){
  const units=['B','KB','MB','GB','TB','PB','EB','ZB','YB'];
  let index=0;
  while(index<units.length-1&&Math.max(Math.abs(min),Math.abs(max))>=multiplier*1000){multiplier*=1000;index++;}
  unit=units[index];
 }
 let values:number[];
 if(min===max)values=[min];
 else if(byteAxis){
  values=[...new Set(Array.from({length:count},(_,i)=>Math.round(min+(max-min)*i/(count-1))).filter(v=>v>=min&&v<=max))];
 }else{
  const rough=(max-min)/(count-1),magnitude=10**Math.floor(Math.log10(rough));
  const step=Math.max(integer?1:0,([1,2,2.5,5,10].find(n=>n*magnitude>=rough)??10)*magnitude);
  const first=Math.ceil(min/step)*step;
  values=Number.isFinite(step)&&step>0?Array.from({length:count+1},(_,i)=>first+i*step).filter(v=>v>=min&&v<=max):[];
  if(values.length<2)values=[min,max];
 }
 if(!values.length)values.push(min);
 const scaled=values.map(v=>v/multiplier);
 const formats=[(v:number)=>v.toLocaleString('en-IN',{maximumFractionDigits:2}),(v:number)=>v.toPrecision(4),(v:number)=>v.toPrecision(8),(v:number)=>v.toPrecision(17)];
 let labels=scaled.map(formats[0]);
 for(const f of formats.slice(1)){if(new Set(labels).size===values.length)break;labels=scaled.map(f);}
 return {ticks:values.map((value,i)=>({value,label:labels[i]})),unit};
}
export const plotWidth=700,plotHeight=250;
const right=18,top=22;
export function plotScale(xMin:number,xMax:number,yMin:number,yMax:number,width=plotWidth,height=plotHeight,left=88,bottom=44){
 return {
  x:(value:number)=>left+(xMax===xMin?.5:(value-xMin)/(xMax-xMin))*Math.max(1,width-left-right),
  y:(value:number)=>height-bottom-(yMax===yMin?.5:(value-yMin)/(yMax-yMin))*Math.max(1,height-top-bottom),
  top,bottom:height-bottom,left,right:width-right
 };
}
type Scale=ReturnType<typeof plotScale>;
/** Responsive geometry is measured in CSS pixels, keeping labels legible and
 * marks aligned at every width. Caller supplies observations, never interpolation. */
export function plotUnitLabel(byteAxis:boolean,scaledUnit:string,unit:string){
 if(!byteAxis)return unit;
 if(unit==='B')return scaledUnit;
 if(unit==='download bytes')return 'Download ('+scaledUnit+')';
 if(unit==='upload bytes')return 'Upload ('+scaledUnit+')';
 return scaledUnit+' · '+unit;
}
export default function V2PlotFrame({label,summaryId,xMin,xMax,yMin,yMax,xLabel,yUnit,compact=false,aligned=false,integer=false,byteAxis=false,hideTimeAxis=false,rulerOnly=false,children}:{label:string;summaryId?:string;xMin:number;xMax:number;yMin:number;yMax:number;xLabel:(v:number)=>string;yUnit:string;compact?:boolean;aligned?:boolean;integer?:boolean;byteAxis?:boolean;hideTimeAxis?:boolean;rulerOnly?:boolean;children:(scale:Scale)=>ReactNode}){
 const frame=useRef<HTMLDivElement>(null),probe=useRef<SVGSVGElement>(null),[width,setWidth]=useState(plotWidth),[measuredLabels,setMeasuredLabels]=useState<Record<string,number>>({});
 useLayoutEffect(()=>{
  const node=frame.current;
  if(!node)return;
  const measure=()=>{const measured=Math.floor(node.getBoundingClientRect().width);if(measured>0)setWidth(measured);};
  measure();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(measure);observer.observe(node);
  return()=>observer.disconnect();
 },[]);
 const narrow=width<500,height=rulerOnly?70:compact?(narrow?174:178):(narrow?228:248),bottom=rulerOnly?48:hideTimeAxis?12:48;
 const axis=measureTicks(yMin,yMax,integer,byteAxis,narrow||compact?3:5);
 const yTicks=axis.ticks;
 const xTicks=xMin===xMax?[xMin]:narrow?[xMin,xMax]:[xMin,(xMin+xMax)/2,xMax];
 let xLabels=xTicks.map(xLabel);
 if(new Set(xLabels).size!==xLabels.length&&xMax>100000000000)xLabels=xTicks.map(v=>new Date(v).toISOString().slice(11,23)+'Z');
 if(new Set(xLabels).size!==xLabels.length)xLabels=xTicks.map(v=>xMax>100000000000?new Date(v).toISOString().replace('T',' '):String(v));
 const unitLabel=plotUnitLabel(byteAxis,axis.unit,yUnit);
 const candidates=[...new Set([...yTicks.map(t=>t.label),...xLabels,unitLabel])];
 const measureKey=JSON.stringify(candidates);
 useLayoutEffect(()=>{
  const node=probe.current;if(!node)return;
  const widths:Record<string,number>={};
  for(const el of node.querySelectorAll('text')){
   if(typeof el.getComputedTextLength!=='function')return;
   const width=el.getComputedTextLength();
   if(width>0)widths[el.textContent??'']=width;
  }
  setMeasuredLabels(old=>JSON.stringify(old)===JSON.stringify(widths)?old:widths);
 },[measureKey,width]);
 const labelWidth=(label:string)=>measuredLabels[label]??label.length*7;
 const estimated=Math.max(...yTicks.map(t=>labelWidth(t.label)))+18;
 const left=aligned?Math.min(Math.floor(width*.42),100):Math.max(44,Math.min(Math.floor(width*.46),Math.ceil(estimated)));
 const scale=plotScale(xMin,xMax,yMin,yMax,width,height,left,bottom),{x,y}=scale;
 const availableWidth=scale.right-left;
 const bounds=(i:number)=>{const w=labelWidth(xLabels[i]),pos=x(xTicks[i]);return xTicks.length===1?[pos-w/2,pos+w/2]:i===0?[pos,pos+w]:i===xTicks.length-1?[pos-w,pos]:[pos-w/2,pos+w/2];};
 const fit= (i:number)=>{const [a,b]=bounds(i);return a>=2&&b<=width-2;};
 let indices=xTicks.map((_,i)=>i);
 if(indices.length===3&&(!fit(1)||bounds(0)[1]+10>bounds(1)[0]||bounds(1)[1]+10>bounds(2)[0]))indices=[0,2];
 const stagger=indices.length===2&&bounds(indices[0])[1]+10>bounds(indices[1])[0];
 const insufficient=width<180||!rulerOnly&&estimated>left+8||availableWidth<70||!hideTimeAxis&&indices.some(i=>!fit(i))||!rulerOnly&&labelWidth(unitLabel)>width-left-4;
 return <><svg ref={probe} width="0" height="0" className="analytics-axis-measure" aria-hidden="true">{candidates.map(v=><text key={v} className={v===unitLabel?"monitor-axis-unit":"monitor-axis-label"}>{v}</text>)}</svg><div className="analytics-plot" ref={frame}>{insufficient?<p className="small muted" role="status">Plot needs more space for readable axes. Use the exact observations and chart summary below.</p>:<svg className="monitor-history-plot" role="img" aria-label={label} aria-describedby={summaryId} viewBox={`0 0 ${width} ${height}`}>
  {!rulerOnly&&yTicks.map(({value,label},i)=><g key={i}><line x1={left} x2={scale.right} y1={y(value)} y2={y(value)} className="analytics-gridline" aria-hidden="true"/><text x={left-8} y={y(value)+4} textAnchor="end" className="monitor-axis-label">{label}</text></g>)}
  {!hideTimeAxis&&indices.map((i,j)=><text key={i} x={Math.max(4,Math.min(width-4,x(xTicks[i])))} y={scale.bottom+18+(stagger&&j===1?17:0)} textAnchor={xTicks.length===1?'middle':i===0?'start':i===xTicks.length-1?'end':'middle'} className="monitor-axis-label">{xLabels[i]}</text>)}
  {!rulerOnly&&<text x={left} y={12} className="monitor-axis-unit">{unitLabel}</text>}
  {rulerOnly&&<line className="analytics-gridline" x1={left} x2={scale.right} y1={scale.bottom} y2={scale.bottom}/>}
  {children(scale)}
 </svg>}</div></>;
}
