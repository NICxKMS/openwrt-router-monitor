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
 const values=[...new Set(Array.from({length:min===max?1:count},(_,i)=>{
  const v=min+(max-min)*i/(count-1);
  return integer?Math.round(v):v;
 }).filter(v=>v>=min&&v<=max))];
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
export default function V2PlotFrame({label,summaryId,xMin,xMax,yMin,yMax,xLabel,yUnit,compact=false,aligned=false,integer=false,byteAxis=false,children}:{label:string;summaryId?:string;xMin:number;xMax:number;yMin:number;yMax:number;xLabel:(v:number)=>string;yUnit:string;compact?:boolean;aligned?:boolean;integer?:boolean;byteAxis?:boolean;children:(scale:Scale)=>ReactNode}){
 const frame=useRef<HTMLDivElement>(null),[width,setWidth]=useState(plotWidth);
 useLayoutEffect(()=>{
  const node=frame.current;
  if(!node)return;
  const measure=()=>{const measured=Math.floor(node.getBoundingClientRect().width);if(measured>0)setWidth(measured);};
  measure();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(measure);observer.observe(node);
  return()=>observer.disconnect();
 },[]);
 const narrow=width<500,height=compact?(narrow?164:168):(narrow?218:238),bottom=narrow?48:34;
 const axis=measureTicks(yMin,yMax,integer,byteAxis,narrow||compact?3:5);
 const yTicks=axis.ticks;
 const estimated=Math.max(...yTicks.map(t=>t.label.length))*7+18;
 const left=aligned?Math.min(Math.floor(width*.42),100):Math.max(44,Math.min(Math.floor(width*.46),estimated));
 const scale=plotScale(xMin,xMax,yMin,yMax,width,height,left,bottom),{x,y}=scale;
 const xTicks=xMin===xMax?[xMin]:narrow?[xMin,xMax]:[xMin,(xMin+xMax)/2,xMax];
 let xLabels=xTicks.map(xLabel);
 const duplicate=new Set(xLabels).size!==xLabels.length;
 if(duplicate)xLabels=xTicks.map(v=>xMax>100000000000?new Date(v).toISOString().slice(11,23)+' UTC':String(v));
 const insufficient=width<180||estimated>left+8||scale.right-left<70;
 return <div className="analytics-plot" ref={frame}>{insufficient?<p className="small muted" role="status">Plot needs more space for readable axes. Use the exact observations and chart summary below.</p>:<svg className="monitor-history-plot" role="img" aria-label={label} aria-describedby={summaryId} viewBox={`0 0 ${width} ${height}`}>
  {yTicks.map(({value,label},i)=><g key={i}><line x1={left} x2={scale.right} y1={y(value)} y2={y(value)} className="analytics-gridline"/><text x={left-8} y={y(value)+4} textAnchor="end" className="monitor-axis-label">{label}</text></g>)}
  {xTicks.map((v,i)=><text key={i} x={x(v)} y={scale.bottom+18+(narrow&&i===1?17:0)} textAnchor={xTicks.length===1?'middle':i===0?'start':i===xTicks.length-1?'end':'middle'} className="monitor-axis-label">{xLabels[i]}</text>)}
  <text x={left} y={12} className="monitor-axis-unit">{byteAxis?axis.unit+" · "+yUnit:yUnit}</text>
  {children(scale)}
 </svg>}</div>;
}
