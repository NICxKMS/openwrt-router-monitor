import {createContext,useCallback,useContext,useEffect,useId,useLayoutEffect,useRef,useState,type ButtonHTMLAttributes,type FormEvent,type ReactNode} from 'react';
import {CheckCircle2,Loader2,TriangleAlert,X} from 'lucide-react';
import {actionError,withTimeout} from '../lib/async';
import {Button} from './ui/primitives';
export interface ActionContext {signal:AbortSignal}
export interface ActionState {status:'pending'|'success'|'error';message:string;updatedAt:number;previousError?:string}
interface ActionLabels {pending:string;success:string|((value:unknown)=>string)}
type Outcome<T>={ok:true;value:T}|{ok:false};
interface ActionHub {states:Record<string,ActionState>;run:<T>(key:string,labels:ActionLabels,work:(context:ActionContext)=>PromiseLike<T>|T)=>Promise<Outcome<T>|null>;dismiss:(key:string)=>void}
const Context=createContext<ActionHub|null>(null);
// Bound completed feedback across long-lived route changes. Never evict work in progress.
export function retainActionState(states:Record<string,ActionState>,key:string,state:ActionState){
  const next={...states};delete next[key];next[key]=state;
  const completed=Object.entries(next).reverse().filter(([,v])=>v.status!=='pending').sort((a,b)=>b[1].updatedAt-a[1].updatedAt);
  for(const [oldKey] of completed.slice(40))delete next[oldKey];
  return next;
}
export function ActionProvider({children}:{children:ReactNode}) {
  const [states,setStates]=useState<Record<string,ActionState>>({});
  const [expanded,setExpanded]=useState(false);
  const locked=useRef(new Set<string>());
  const run=useCallback(async<T,>(key:string,labels:ActionLabels,work:(context:ActionContext)=>PromiseLike<T>|T):Promise<Outcome<T>|null>=>{
    if(locked.current.has(key))return null;
    locked.current.add(key);const controller=new AbortController();
    setStates(old=>({...old,[key]:{status:'pending',message:labels.pending,updatedAt:Date.now(),previousError:old[key]?.status==='error'?old[key].message:old[key]?.previousError}}));
    try {
      const value=await withTimeout(Promise.resolve().then(()=>work({signal:controller.signal})));
      setStates(old=>retainActionState(old,key,{status:'success',message:typeof labels.success==='function'?labels.success(value):labels.success,updatedAt:Date.now()}));
      return {ok:true,value};
    } catch(error) {
      controller.abort(error);
      setStates(old=>retainActionState(old,key,{status:'error',message:actionError(error),updatedAt:Date.now()}));
      return {ok:false};
    } finally {locked.current.delete(key);}
  },[]);
  const dismiss=useCallback((key:string)=>setStates(old=>{if(old[key]?.status==='pending')return old;const next={...old};delete next[key];return next;}),[]);
  // Presentation only: never allow routine pending work to hide the latest
  // attention receipt, and never treat this bounded feedback as an audit log.
  const ordered=Object.entries(states).reverse().sort((a,b)=>({pending:1,error:2,success:0}[b[1].status]-{pending:1,error:2,success:0}[a[1].status])||b[1].updatedAt-a[1].updatedAt);
  const important=ordered.filter(([,state])=>state.status!=='success');
  const latestSuccess=ordered.find(([,state])=>state.status==='success');
  const compact=important.length>=2?important.slice(0,2):[...important,...(latestSuccess?[latestSuccess]:[])];
  const active=expanded?ordered:compact;
  const hiddenCount=ordered.length-compact.length;
  const pendingCount=ordered.filter(([,state])=>state.status==='pending').length;
  const attentionCount=ordered.filter(([,state])=>state.status==='error').length;
  const activity=useRef<HTMLElement>(null),heading=useRef<HTMLHeadingElement>(null);
  const restore=useRef(false),hasShown=useRef(false),prior=useRef<Record<string,ActionState>>({});
  const labelPrefix=useId();
  const [announcement,setAnnouncement]=useState('');
  if(ordered.length)hasShown.current=true;
  useEffect(()=>{
    const changed=Object.entries(states).filter(([key,state])=>prior.current[key]!==state);
    prior.current=states;
    if(changed.length)setAnnouncement(changed.map(([,state])=>state.message).join(' '));
  },[states]);
  useLayoutEffect(()=>{
    if(!restore.current)return;
    restore.current=false;
    (activity.current?.querySelector<HTMLButtonElement>('[data-dismiss-feedback]')??heading.current)?.focus();
  },[states]);
  return <Context.Provider value={{states,run,dismiss}}>
   {children}
   <div className="ui04-action-announcer" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
   <aside ref={activity} id="monitor-action-activity" className="action-activity ui04-activity" aria-label="Action activity">
    {hasShown.current&&<>
      <div className="ui04-activity-heading">
       <h2 ref={heading} tabIndex={-1}>Recent action feedback</h2>
       <p className="small muted">{attentionCount} need attention · {pendingCount} in progress. Recent feedback is not an operation history.</p>
      </div>
      {hiddenCount>0&&<Button className="activity-expand sm" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?'Show fewer updates':`Show ${hiddenCount} more ${hiddenCount===1?'update':'updates'}`}</Button>}
      {!active.length&&<p className="small muted">No recent feedback.</p>}
      <div className="ui04-activity-receipts">
       {active.map(([key,state],index)=><div key={key} className={`action-toast ${state.status}`} data-action-state={state.status}>
        <ActionIcon state={state}/>
        <div><strong>{state.status==='pending'?'In progress':state.status==='error'?'Needs attention':'Confirmed'}</strong><p id={labelPrefix+'-receipt-'+index}>{state.message}{state.status==='pending'&&state.previousError&&<small>Previous attempt: {state.previousError}</small>}</p></div>
        {state.status!=='pending'&&<button type="button" data-dismiss-feedback aria-label={'Dismiss '+(state.status==='error'?'attention':'completed')+' feedback '+(index+1)} aria-describedby={labelPrefix+'-receipt-'+index} onClick={()=>{restore.current=true;dismiss(key);}}><X size={15} aria-hidden="true"/></button>}
       </div>)}
      </div>
    </>}
   </aside>
  </Context.Provider>;
}
export function useAction(key?:string) {
  const id=useId();const hub=useContext(Context);const actionKey=key||id;
  const [local,setLocal]=useState<ActionState|null>(null);const locked=useRef(false);
  const run=async<T,>(labels:ActionLabels,work:(context:ActionContext)=>PromiseLike<T>|T):Promise<Outcome<T>|null>=>{
    if(hub)return hub.run(actionKey,labels,work);
    if(locked.current)return null;locked.current=true;const controller=new AbortController();
    setLocal({status:'pending',message:labels.pending,updatedAt:Date.now(),previousError:local?.status==='error'?local.message:local?.previousError});
    try {const value=await withTimeout(Promise.resolve().then(()=>work({signal:controller.signal})));setLocal({status:'success',message:typeof labels.success==='function'?labels.success(value):labels.success,updatedAt:Date.now()});return {ok:true,value};}
    catch(error){controller.abort(error);setLocal({status:'error',message:actionError(error),updatedAt:Date.now()});return {ok:false};}
    finally{locked.current=false;}
  };
  const state=hub?.states[actionKey]||local;
  const dismiss=useCallback(()=>{if(hub)hub.dismiss(actionKey);else setLocal(old=>old?.status==='pending'?old:null);},[hub,actionKey]);
  return {run,state,pending:state?.status==='pending',global:!!hub,dismiss};
}
export type ActionController=ReturnType<typeof useAction>;
function ActionIcon({state}:{state:ActionState}) {return state.status==='pending'?<Loader2 className="pending-spin" size={16} aria-hidden="true"/>:state.status==='error'?<TriangleAlert size={16} aria-hidden="true"/>:<CheckCircle2 size={16} aria-hidden="true"/>;}
export function ActionStatus({action,compact=false}:{action:ActionController;compact?:boolean}) {
  return action.state?<div className={`action-status ${action.state.status} ${compact?'compact':''}`} role={action.global?undefined:action.state.status==='error'?'alert':'status'} aria-live={action.global?'off':'polite'} data-action-state={action.state.status}><ActionIcon state={action.state}/><span>{action.state.message}{action.state.status==='pending'&&action.state.previousError&&<small>Previous attempt: {action.state.previousError}</small>}</span></div>:null;
}
export function ActionButton({onAction,pendingLabel='Working…',successMessage,children,actionKey,variant,disabled,beforeAction,...props}:Omit<ButtonHTMLAttributes<HTMLButtonElement>,'onClick'>&{onAction:(context:ActionContext)=>PromiseLike<unknown>|unknown;beforeAction?:()=>boolean;pendingLabel?:string;successMessage:string;actionKey?:string;variant?:'default'|'outline'|'ghost'|'destructive'}) {
  const action=useAction(actionKey);
  return <span className="action-control"><Button {...props} variant={variant} disabled={disabled||action.pending} aria-busy={action.pending} onClick={()=>{if(!beforeAction||beforeAction())void action.run({pending:pendingLabel,success:successMessage},onAction);}}>{action.pending?<><Loader2 size={14} className="pending-spin" aria-hidden="true"/>{pendingLabel}</>:children}</Button><ActionStatus action={action} compact/></span>;
}
const FormContext=createContext<ActionController|null>(null);
export function ActionForm({children,onSubmit,pending,success,className,actionKey,onDismissRef,feedback="after"}:{children:ReactNode;onSubmit:(form:HTMLFormElement,context:ActionContext,values:FormData)=>PromiseLike<unknown>|unknown;pending:string;success:string;className?:string;actionKey?:string;onDismissRef?:React.MutableRefObject<(()=>void)|null>;feedback?:"after"|"inline"}) {
  const action=useAction(actionKey);
  if(onDismissRef)onDismissRef.current=action.dismiss;
  const submit=(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();const form=event.currentTarget;const values=new FormData(form);void action.run({pending,success},context=>onSubmit(form,context,values));};
  return <FormContext.Provider value={action}><form className={className} onSubmit={submit} aria-busy={action.pending}><fieldset disabled={action.pending} className="action-fieldset">{children}</fieldset>{feedback==="after"&&<ActionStatus action={action}/>}</form></FormContext.Provider>;
}
export function ActionFeedback(){const action=useContext(FormContext);return action?<ActionStatus action={action}/>:null;}
export function ActionSubmit({children,pendingLabel='Working…',variant='outline',...props}:ButtonHTMLAttributes<HTMLButtonElement>&{pendingLabel?:string;variant?:'default'|'outline'|'ghost'|'destructive'}) {const action=useContext(FormContext);return <Button {...props} variant={variant} type="submit" disabled={props.disabled||action?.pending} aria-busy={action?.pending}>{action?.pending?<><Loader2 className="pending-spin" size={14} aria-hidden="true"/>{pendingLabel}</>:children}</Button>;}
