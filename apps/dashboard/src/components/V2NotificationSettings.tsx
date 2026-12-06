import {useDisplayTime} from '../lib/v2-timezone';
import {useLayoutEffect,useRef,useState} from 'react';
import {ownerApi} from '../lib/client';
import {useV2Query} from '../lib/query';
import {useAction} from './Actions';
import {Button,QueryState} from './ui/primitives';

interface Status {
  device_id:string; enabled:boolean; revoked:boolean; delivery_available:boolean;
  suppressed_count:string; observed_at:string; retained_limit:256;
  retained:number; pending:number; leased:number; provider_accepted:number; failed_or_unconfirmed:number;
}
// Worker validates z.iso.datetime({offset:true}). Date.parse alone silently
// normalizes impossible days like February 30 and accepts offset-free strings.
// Use a bounded civil-time roundtrip before trusting owner queue state.
// Browser time is only used to reject implausible far-future observations; it
// is not evidence that an older status is current or that delivery succeeded.
function observedIsoOffset(value:unknown):boolean {
 if(typeof value!=='string')return false;
 const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
 if(!match)return false;
 const when=Date.parse(value);
 if(!Number.isFinite(when)||when>Date.now()+24*60*60*1000)return false;
 const offset=match[7]==='Z'?0:(match[8]==='+'?1:-1)*(Number(match[9])*60+Number(match[10]));
 if(!Number.isFinite(offset)||Math.abs(offset)>1439)return false;
 const local=new Date(when+offset*60000).toISOString();
 return local.slice(0,19)===match[1]+'-'+match[2]+'-'+match[3]+'T'+match[4]+':'+match[5]+':'+match[6];
}
function parseStatus(value:unknown,id:string):Status {
  const v=value as Partial<Status>|null;
  if(!v||typeof v!=='object'||Array.isArray(v)||
    Object.keys(v).length!==12||Object.keys(v).some(k=>![
      'device_id','enabled','revoked','delivery_available','suppressed_count','observed_at',
      'retained_limit','retained','pending','leased','provider_accepted','failed_or_unconfirmed'
    ].includes(k))||v.device_id!==id||v.retained_limit!==256||
    typeof v.enabled!=='boolean'||typeof v.revoked!=='boolean'||typeof v.delivery_available!=='boolean'||
    // The Worker derives transport availability as !revoked && matching
    // owner transport. Revoked access can never report available delivery.
    (v.revoked&&v.delivery_available)||
    typeof v.suppressed_count!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(v.suppressed_count)||
    BigInt(v.suppressed_count)>9223372036854775807n||
    !observedIsoOffset(v.observed_at)||
    ![v.retained,v.pending,v.leased,v.provider_accepted,v.failed_or_unconfirmed].every(n=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=256)||
    v.retained!==v.pending!+v.leased!+v.provider_accepted!+v.failed_or_unconfirmed!)
    throw new Error('Notification status was not confirmed.');
  return v as Status;
}

export default function V2NotificationSettings({id}:{id:string}){
 const when=useDisplayTime();
  const [revision,setRevision]=useState(0);
  const action=useAction("v2-notifications:"+id),busy=action.pending;
  const [confirmDisable,setConfirmDisable]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [reviewClosed,setReviewClosed]=useState(false);
  const confirmPanel=useRef<HTMLElement>(null),disableButton=useRef<HTMLButtonElement>(null),restoreFocus=useRef(false);
  useLayoutEffect(()=>{if(confirmDisable)confirmPanel.current?.focus();else if(restoreFocus.current){restoreFocus.current=false;disableButton.current?.focus();}},[confirmDisable]);
  const path='/api/v2/devices/'+id+'/notifications';
  // Explicitly mounted by Alerts disclosure. No polling or cross-device
  // cached state; visibility-aware read and explicit refresh.
  const q=useV2Query<Status>(async signal=>({
    data:parseStatus(await ownerApi(path,undefined,'GET',signal),id),error:null,
  }),[id,revision]);
  const status=q.data;
  const unavailable=busy||q.loading||q.refreshing||!!q.error||!!q.refreshError||!status;
  function refresh(){setConfirmDisable(false);setRevision(v=>v+1);}
  async function save(enabled:boolean){
    if(unavailable)return;
    const outcome=await action.run({pending:'Saving notification preference…',success:'Notification preference confirmed.'},async({signal})=>{
      setError('');setNotice('');
      const reply=parseStatus(await ownerApi(path,{enabled},'PUT',signal),id);
      if(reply.enabled!==enabled)throw new Error('The current preference differs from the requested change.');
      return reply;
    });
    if(!outcome)return;
    if(outcome.ok){action.dismiss();setNotice(enabled?'Queue opt-in confirmed.':'Queue opt-out confirmed.');}
    else setError('Change was not confirmed. Check the refreshed state before retrying.');
    refresh();
  }
  return <section className="stack ui04-notification-panel" aria-label="Notification delivery settings">
    <div className="ui04-action-row">
      <Button variant="ghost" disabled={busy||q.loading||q.refreshing} onClick={()=>{setReviewClosed(confirmDisable);refresh();}}>Refresh notification status</Button>
      {q.loading||q.refreshing?<span className="small muted" role="status">Reading queue status…</span>:status&&<span className="small muted">Status as of {when(status.observed_at)}</span>}
    </div>
    {reviewClosed&&<p className="small muted">The previous opt-out review was closed for the new status read. Review again before confirming.</p>}
    {notice&&<p role="status"><strong>Last preference change:</strong> {notice}</p>}
    {error&&<p role="alert" className="notice danger"><strong>Last preference change:</strong> {error} {action.state?.status==='error'?action.state.message:''}</p>}
    <QueryState {...q}>{status&&<>
      <p className="ui04-notification-state" data-enabled={status.enabled}><strong>{status.enabled?'Notification queue enabled':'Notification queue disabled'}</strong></p>
      <p className="small muted">Queue preference is independent of alert detection and message delivery.</p>
      <p>{status.delivery_available?'Delivery transport available for this owner.':'Delivery unavailable: no V2 delivery transport is available for this device. Opt-in only queues eligible transitions; no messages will be sent.'}</p>
      {status.revoked&&<p>Router credential is revoked. An active credential is required before enabling the queue.</p>}
      <h4>Retained delivery evidence</h4>
      <dl className="product-notification-grid">
        <dt>Retained transitions</dt><dd>{status.retained} / {status.retained_limit}</dd>
        <dt>Pending or retrying</dt><dd>{status.pending}</dd>
        <dt>Leased</dt><dd>{status.leased}</dd>
        <dt>Provider accepted</dt><dd>{status.provider_accepted}</dd>
        <dt>Failed or unconfirmed</dt><dd>{status.failed_or_unconfirmed}</dd>
        <dt>Suppressed since opt-in</dt><dd>{status.suppressed_count}</dd>
      </dl>
      <p className="small muted">Provider acceptance is not a read receipt. An unconfirmed attempt may have reached the provider; retries may duplicate or arrive out of order. Counts cover retained transitions, not lifetime delivery.</p>
      {!status.enabled?<Button variant="default" disabled={unavailable||status.revoked} onClick={()=>void save(true)}>Enable notification queue</Button>:<>
        <Button disabled={unavailable||confirmDisable} onClick={e=>{disableButton.current=e.currentTarget;setReviewClosed(false);setConfirmDisable(true);}}>Disable notification queue</Button>
        {confirmDisable&&<section ref={confirmPanel} tabIndex={-1} className="notice warn ui04-confirmation" aria-label="Confirm notification opt-out"><p>Turning off the queue discards its retained delivery state and suppression count. It cannot recall a message already in flight. Alert rules and detection are unchanged.</p><Button variant="destructive" disabled={unavailable} onClick={()=>void save(false)}>Confirm disable delivery queue</Button><Button disabled={busy} onClick={()=>{restoreFocus.current=true;setConfirmDisable(false);}}>Cancel</Button></section>}
      </>}
    </>}</QueryState>
  </section>;
}
