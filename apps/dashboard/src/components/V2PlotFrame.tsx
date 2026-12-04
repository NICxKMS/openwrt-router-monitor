import type {ReactNode} from 'react';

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
export const plotWidth=700,plotHeight=250;
const left=88,right=18,top=16,bottom=44;
export function plotScale(xMin:number,xMax:number,yMin:number,yMax:number){
 return {
  x:(value:number)=>left+(xMax===xMin?.5:(value-xMin)/(xMax-xMin))*(plotWidth-left-right),
  y:(value:number)=>plotHeight-bottom-(yMax===yMin?.5:(value-yMin)/(yMax-yMin))*(plotHeight-top-bottom)
 };
}
/** Shared axes for bounded observation plots. Marks are supplied by the caller; no interpolation. */
export default function V2PlotFrame({label,summaryId,xMin,xMax,yMin,yMax,xLabel,yUnit,children}:{label:string;summaryId?:string;xMin:number;xMax:number;yMin:number;yMax:number;xLabel:(v:number)=>string;yUnit:string;children:ReactNode}){
 const {x,y}=plotScale(xMin,xMax,yMin,yMax);
 const xTicks=xMin===xMax?[xMin]:[xMin,(xMin+xMax)/2,xMax];
 const yTicks=axisTicks(yMin,yMax);
 return <svg className="monitor-history-plot" role="img" aria-label={label} aria-describedby={summaryId} viewBox={`0 0 ${plotWidth} ${plotHeight}`}>
  {yTicks.map(({value,label},i)=><g key={i}><line x1={left} x2={plotWidth-right} y1={y(value)} y2={y(value)} stroke="currentColor" opacity=".16"/><text x={left-9} y={y(value)+4} textAnchor="end" className="monitor-axis-label" textLength={label.length>12?left-14:undefined} lengthAdjust={label.length>12?"spacingAndGlyphs":undefined}>{label}</text></g>)}
  {xTicks.map((v,i)=><text key={i} x={x(v)} y={plotHeight-bottom+20} textAnchor={xTicks.length===1?'middle':i===0?'start':i===xTicks.length-1?'end':'middle'} className="monitor-axis-label">{xLabel(v)}</text>)}
  <text x={left} y={top-5} className="monitor-axis-unit">{yUnit}</text>
  {children}
 </svg>;
}
