import { createContext, useContext } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useMonitor } from '../lib/data';
import { incidentEvidence, date, type TimeRange } from '../lib/model';
import { Button } from './ui/primitives';
import { sectionHref } from './Workspace';

export const InvestigationContext=createContext<((range:TimeRange,href:string)=>void)|null>(null);

/** Investigation is an explicit action because it replaces the shared time window. */
export function IncidentEvidence({ruleKey,openedAt}:{ruleKey:unknown;openedAt:unknown}){
  const {setRange,zone}=useMonitor();
  const investigate=useContext(InvestigationContext);
  const evidence=incidentEvidence(ruleKey,openedAt);
  if(!evidence)return null;
  return <Button className="sm incident-evidence" onClick={()=>{
    const href=evidence.section?sectionHref(evidence.page,evidence.section):'#'+encodeURIComponent(evidence.page);
    if(investigate)investigate(evidence.range,href);else{setRange(evidence.range);location.hash=href;}
  }} title={'Inspect retained observations around detection: '+date(evidence.range.from,zone,true)+' to '+date(evidence.range.to,zone,true)}>
    Inspect event <ArrowUpRight size={14} aria-hidden="true"/>
  </Button>;
}
