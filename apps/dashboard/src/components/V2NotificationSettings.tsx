import {useDisplayTime} from '../lib/v2-timezone';
import {useState} from 'react';
import {ownerApi} from '../lib/client';
import {useV2Query} from '../lib/query';
import {useAction} from './Actions';
import {Button,QueryState} from './ui/primitives';

interface Status {
  device_id:string; enabled:boolean; revoked:boolean; delivery_available:boolean;
  suppressed_count:string; observed_at:string; retained_limit:256;
  retained:number; pending:number; leased:number; provider_accepted:number; failed_or_unconfirmed:number;
}
function parseStatus(value:unknown,id:string):Status {
  const v=value as Partial<Status>|null;
  if(!v||typeof v!=='object'||v.device_id!==id||v.retained_limit!==256||
    typeof v.enabled!=='boolean'||typeof v.revoked!=='boolean'||typeof v.delivery_available!=='boolean'||
    typeof v.suppressed_count!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(v.suppressed_count)||
    BigInt(v.suppressed_count)>9223372036854775807n||
    typeof v.observed_at!=='string'||!Number.isFinite(Date.parse(v.observed_at))||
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
  return <section className="stack" aria-label="Notification delivery settings">
    <Button disabled={busy||q.loading||q.refreshing} onClick={refresh}>Refresh notification status</Button>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert" className="notice danger">{error} {action.state?.status==='error'?action.state.message:''}</p>}
    <QueryState {...q}>{status&&<>
      <p><strong>{status.enabled?'Notification queue enabled':'Notification queue disabled'}</strong></p>
      <p>{status.delivery_available?'Delivery transport available for this owner.':'Delivery unavailable: no V2 delivery transport is available for this device. Opt-in only queues eligible transitions; no messages will be sent.'}</p>
      {status.revoked&&<p>Router credential is revoked. An active credential is required before enabling the queue.</p>}
      <dl className="product-notification-grid">
        <dt>Retained transitions</dt><dd>{status.retained} / {status.retained_limit}</dd>
        <dt>Pending or retrying</dt><dd>{status.pending}</dd>
        <dt>Leased</dt><dd>{status.leased}</dd>
        <dt>Provider accepted</dt><dd>{status.provider_accepted}</dd>
        <dt>Failed or unconfirmed</dt><dd>{status.failed_or_unconfirmed}</dd>
        <dt>Suppressed since opt-in</dt><dd>{status.suppressed_count}</dd>
      </dl>
      <p className="small muted">Status as of {when(status.observed_at)}. Provider acceptance is not a read receipt. An unconfirmed attempt may have reached the provider; retries may duplicate or arrive out of order. Counts cover retained transitions, not lifetime delivery.</p>
      {!status.enabled?<Button disabled={unavailable||status.revoked} onClick={()=>void save(true)}>Enable notification queue</Button>:<>
        <Button disabled={unavailable||confirmDisable} onClick={()=>setConfirmDisable(true)}>Disable notification queue</Button>
        {confirmDisable&&<section className="notice warn" aria-label="Confirm notification opt-out"><p>Turning off the queue discards its retained delivery state and suppression count. It cannot recall a message already in flight. Alert rules and detection are unchanged.</p><Button variant="destructive" disabled={unavailable} onClick={()=>void save(false)}>Confirm disable notifications</Button><Button disabled={busy} onClick={()=>setConfirmDisable(false)}>Cancel</Button></section>}
      </>}
    </>}</QueryState>
  </section>;
}
