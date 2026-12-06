import {useRef,useState} from 'react';
import {Copy} from 'lucide-react';
import {copyText} from '../lib/async';
import {Button} from './ui/primitives';

// Explicit copy of the already retained redacted message, never of a raw
// source log, request body or credential. Do not store the message elsewhere.
export function V2LogMessage({message,context}:{message:unknown;context?:string}){
 // Callers retain stable event keys. A changed message gets its own
 // presentation so an earlier clipboard result cannot label new evidence.
 if(typeof message!=='string')return <span className="muted">Not reported</span>;
 if(message.length===0)return <span className="muted">Empty retained message</span>;
 return <RetainedMessage key={message} message={message} context={context}/>;
}

function RetainedMessage({message,context}:{message:string;context?:string}){
 const running=useRef(false);
 const [state,setState]=useState<'idle'|'pending'|'copied'|'failed'>('idle');
 async function copy(){
  if(running.current)return;
  running.current=true;setState('pending');
  try{await copyText(message);setState('copied');}
  catch{setState('failed');}
  finally{running.current=false;}
 }
 return <div className="ui04-log-message">{message.length>240?<details className="ui04-disclosure ui04-long-message"><summary>Inspect full retained message</summary><span className="ui04-exact-log-text">{message}</span></details>:<span className="ui04-exact-log-text">{message}</span>}
 <Button variant="ghost" className="ui04-copy-log" aria-label={context?`Copy message — ${context}`:undefined} disabled={state==='pending'} onClick={()=>void copy()}><Copy size={14} aria-hidden="true"/>Copy message</Button>
 {state==='pending'&&<span role="status">Copying message…</span>}
 {state==='copied'&&<span role="status">Message copied.</span>}
 {state==='failed'&&<span role="alert">Could not copy message. Select the retained text and copy it manually.</span>}</div>;
}
