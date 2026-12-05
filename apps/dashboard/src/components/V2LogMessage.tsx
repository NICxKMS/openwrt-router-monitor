import {useRef,useState} from 'react';
import {Copy} from 'lucide-react';
import {copyText} from '../lib/async';
import {Button} from './ui/primitives';

// Explicit copy of the already retained redacted message, never of a raw
// source log, request body or credential. Do not store the message elsewhere.
export function V2LogMessage({message}:{message:unknown}){
 const running=useRef(false);
 const [state,setState]=useState<'idle'|'pending'|'copied'|'failed'>('idle');
 async function copy(){
  if(typeof message!=='string'||!message||running.current)return;
  running.current=true;setState('pending');
  try{await copyText(message);setState('copied');}
  catch{setState('failed');}
  finally{running.current=false;}
 }
 return <div className="ui04-log-message"><span style={{overflowWrap:'anywhere',whiteSpace:'pre-wrap'}}>{typeof message==='string'?message:'Not reported'}</span>
 {typeof message==='string'&&message.length>0&&<Button variant="ghost" className="ui04-copy-log" disabled={state==='pending'} onClick={()=>void copy()}><Copy size={14} aria-hidden="true"/>Copy message</Button>}
 {state==='pending'&&<span role="status">Copying message…</span>}
 {state==='copied'&&<span role="status">Message copied.</span>}
 {state==='failed'&&<span role="alert">Could not copy message. Select the retained text and copy it manually.</span>}</div>;
}
