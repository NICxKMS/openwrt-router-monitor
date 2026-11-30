import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KeyRound, ShieldAlert } from 'lucide-react';
import { ownerApi, db } from '../lib/client';
import { copyText } from '../lib/async';
import { useMonitor, useQuery } from '../lib/data';
import { bytes, cloudConfig, date, fmt, retainedSampleEstimate, sentenceCase, timezoneOptions, type Row } from '../lib/model';
import { Button, Card, Dialog, Input, Notice, QueryState } from '../components/ui/primitives';
import { ActionButton, ActionForm, ActionSubmit, useAction } from '../components/Actions';
import { DataTable, Fields } from '../components/Shared';
import { useLeaveGuard } from '../components/LeaveGuard';

const cadenceFields = [
  ['sample_interval', 'Sample interval (s)', 5, 300, 10],
  ['upload_interval', 'Upload interval (s)', 15, 900, 60],
  ['wifi_interval', 'Wi-Fi interval (s)', 15, 900, 30],
  ['process_interval', 'Process interval (s)', 30, 1800, 60],
  ['detail_interval', 'Detail interval (s)', 60, 3600, 300],
] as const;

const retentionFields = [
  ['retention_raw_days', 'Raw retention (days)', 1, 7, 3],
  ['retention_logs_days', 'Log retention (days)', 1, 14, 7],
  ['monthly_quota_gb', 'Internet quota (GB; 0 disables)', 0, 100000, 0],
  ['billing_day', 'Billing-cycle start day', 1, 31, 1],
] as const;

export { Enrollment } from '../components/Enrollment';

const settingGroups=[
  ['general','General','Display preferences and router identity'],
  ['collection','Collection & billing','Intervals, retention, quota and permissions'],
  ['clients','Client names','Manage friendly Wi-Fi device names'],
  ['security','Security','Device credentials and removal'],
] as const;
type SettingGroup=typeof settingGroups[number][0];

export function Settings() {
  const { device, zone, zoneSelection, routerZone, setZone, theme, setTheme, refresh, refreshSeconds, setRefreshSeconds } = useMonitor();
  const deviceId = device!.id;
  const context = useRef({ deviceId, generation: 0 });
  const appliedConfig = useRef<Row>({});
  const savedName=useRef(device?.name||'');
  const clientPanel=useRef<HTMLDivElement>(null);
  const savedClients=useRef(new Map<string,string>());
  useLayoutEffect(() => {
    context.current = { deviceId, generation: context.current.generation + 1 };
    return () => { context.current.generation++; };
  }, [deviceId]);

  const [group,setGroup]=useState<SettingGroup>(()=>location.hash==='#Settings/clients'?'clients':'general');
  const [clientsVisited,setClientsVisited]=useState(()=>group==='clients');
  const rotation=useAction(`rotate:${deviceId}`);
  const [confirmRotation,setConfirmRotation]=useState(false);
  const [name, setName] = useState(device?.name || '');
  const [config, setConfig] = useState<Row>({});
  const [,setSavedRevision]=useState(0);
  const [credential, setCredential] = useState<{ deviceId: string; token: string } | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [clientRevision, setClientRevision] = useState(0);

  const token = credential?.deviceId === device!.id ? credential.token : '';
  const setToken = (value: string) => setCredential(value ? { deviceId: context.current.deviceId, token: value } : null);

  useEffect(() => {
    const savedConfig = { ...device?.config };
    setName(device?.name || '');
    savedName.current=device?.name||'';
    appliedConfig.current = savedConfig;
    setConfig(savedConfig);
    setToken('');
    setConfirmation('');
    setConfirmRotation(false);
    savedClients.current.clear();
  }, [device?.id]);

  const clients = useQuery(
    () =>
      !clientsVisited?Promise.resolve({data:[],error:null}):db!
        .from('client_names')
        .select('device_id,client_id,name')
        .eq('device_id', device!.id)
        .order('client_id')
        .limit(200),
    [device?.id,clientsVisited],
    [clientRevision],
  );

  useEffect(()=>{
    for(const row of clients.data??[]){
      const id=String(row.client_id);
      if(savedClients.current.get(id)===String(row.name??''))savedClients.current.delete(id);
    }
  },[clients.data]);

  const path = `/api/v1/devices/${device!.id}`;
  const changed = Object.entries(cloudConfig(config)).some(([key,value])=>!Object.is(value,appliedConfig.current[key]));
  const nameChanged=name!==savedName.current;
  useLeaveGuard(()=>{
    if(rotation.pending)return 'Credential rotation is still in progress. Leaving could lose the new credential.';
    if(token)return 'The new device credential has not been dismissed. Leaving will permanently remove it from this view.';
    const clientChanged=Array.from(clientPanel.current?.querySelectorAll<HTMLInputElement>('input')??[]).some(input=>input.value!==(input.dataset.clientId?savedClients.current.get(input.dataset.clientId)??input.defaultValue:input.defaultValue));
    return changed||nameChanged||clientChanged?'You have unsaved router or client settings. Leaving will discard those edits.':null;
  });
  const expectedUpload=Math.min(Number(config.upload_interval??60),Number(config.sample_interval??10)*10);
  async function mutate(endpoint: string, body?: unknown, method = 'POST', signal?: AbortSignal, forceDevices = true) {
    const result = await ownerApi(endpoint, body, method, signal);
    signal?.throwIfAborted();
    refresh(forceDevices);
    return result;
  }

  return (
    <>
      <nav className="settings-categories" aria-label="Settings categories">
        {settingGroups.map(([key,label,description])=><button key={key} type="button" aria-current={group===key?'page':undefined} onClick={()=>{setGroup(key);if(key==='clients')setClientsVisited(true);}}><strong>{label}{key==='collection'&&changed?' · Unsaved':''}{key==='security'&&token?' · New credential':''}</strong><small>{description}</small></button>)}
      </nav>
      {token&&group!=='security'&&<div className="notice warn">A new credential is waiting in Security. Install it on the router before leaving Settings. <Button className="sm" onClick={()=>setGroup('security')}>Show credential</Button></div>}
      <div hidden={group!=='general'} className="settings-panel" aria-label="General settings">
      <div className="two-col">
        <Card title="Display preferences" description="Saved immediately in this browser. All timestamps are stored in UTC.">
          <div className="stack">
            <label>
              Timezone
              <select value={zoneSelection??'router'} onChange={(e) => setZone(e.target.value)}>
                <option value="router">Follow router ({routerZone??'UTC until reported'})</option>
                {timezoneOptions(zone,routerZone).map(z=><option key={z} value={z}>{z}</option>)}
              </select>
              <span className="small muted">Effective display timezone: {zone}. This does not change billing.</span>
            </label>
            <label>
              Polling fallback
              <select value={refreshSeconds} onChange={(e) => setRefreshSeconds(Number(e.target.value))}>
                {[10, 30, 60, 300].map((n) => (
                  <option value={n} key={n}>
                    {n} seconds
                  </option>
                ))}
              </select>
            </label>
            <label>
              Appearance
              <select value={theme} onChange={(e) => setTheme(e.target.value)}>
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </label>
          </div>
        </Card>

        <Card title="Router identity" description="Cloud display name and enrolled device metadata.">
          <div className="stack">
            <ActionForm
              className="stack"
              pending="Saving the router name…"
              success="Router name saved in the cloud."
              onSubmit={async (_form,action)=>{const generation=context.current.generation;await mutate(path,{name},'PATCH',action.signal);if(context.current.generation===generation){savedName.current=name;setSavedRevision(v=>v+1);}}}
            >
              <label>
                Friendly name
                <Input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} />
              </label>
              <div className="button-group"><Button disabled={!nameChanged} onClick={()=>setName(savedName.current)}>Discard name edit</Button><ActionSubmit disabled={!nameChanged} pendingLabel="Saving name…">Save router name</ActionSubmit></div>
            </ActionForm>
            <dl className="fields">
              <div>
                <dt>Device ID</dt>
                <dd>
                  <code>{device?.id}</code>
                </dd>
              </div>
              {device?.model && (
                <div>
                  <dt>Hardware model</dt>
                  <dd>{device.model}</dd>
                </div>
              )}
              {device?.last_seen_at && (
                <div>
                  <dt>Last contact</dt>
                  <dd className="mono small">{date(device.last_seen_at, zone, true)}</dd>
                </div>
              )}
            </dl>
          </div>
        </Card>
      </div>
      </div>

      <div hidden={group!=='collection'} className="settings-panel" aria-label="Collection and billing settings">
      <Card
        title="Agent collection and retention"
        description="Defaults are shown for unconfigured cloud values. The router applies the slower of its local and cloud collection intervals."
      >
        <ActionForm
          className="stack"
          pending="Saving collection permissions and intervals…"
          success="Cloud configuration saved. The router receives it with its next successful upload; local permissions still apply."
          onSubmit={async (_form, action) => {
            const generation = context.current.generation;
            const changes = Object.fromEntries(Object.entries(cloudConfig(config)).filter(([key, value]) => !Object.is(value, appliedConfig.current[key])));
            await mutate(path + '/config', changes, 'POST', action.signal);
            if (context.current.generation === generation) {appliedConfig.current = { ...appliedConfig.current, ...changes };setSavedRevision(v=>v+1);}
          }}
        >
          <p className="form-section-title">Collection cadence</p>
          <div className="form-grid">
            {cadenceFields.map(([key, label, min, max, fallback]) => (
              <label key={key}>
                {label}
                <Input
                  type="number"
                  required
                  min={min}
                  max={max}
                  step="1"
                  value={String(config[key] ?? fallback)}
                  onChange={(e) => setConfig((c) => ({ ...c, [key]: Number(e.target.value) }))}
                />
              </label>
            ))}
          </div>

          <div className="settings-hint"><strong>Effective upload limit: {expectedUpload}s</strong><span>The agent may upload sooner for urgent events, backlog, or batch capacity. Local router permissions still apply.</span></div>
          <p className="form-section-title">Data retention &amp; monthly billing</p>
          <div className="form-grid">
            {retentionFields.map(([key, label, min, max, fallback]) => (
              <label key={key}>
                {label}
                <Input
                  type="number"
                  required
                  min={min}
                  max={max}
                  step="1"
                  value={String(config[key] ?? fallback)}
                  onChange={(e) => setConfig((c) => ({ ...c, [key]: Number(e.target.value) }))}
                />
              </label>
            ))}
          </div>

          <label>Billing timezone
            <select value={String(config.billing_timezone ?? 'router')} onChange={(e) => setConfig(c=>({...c,billing_timezone:e.target.value}))}>
              <option value="router">Follow router ({routerZone??'UTC until reported'})</option>
              {timezoneOptions(config.billing_timezone,routerZone).map(value=><option key={value} value={value}>{value}</option>)}
            </select>
            <span className="small muted">Days 29–31 are clamped to the last day of shorter months. Usage remains available without a quota.</span>
          </label>
          <div className="check-group">
            {[
              ['logs_enabled', 'Permit locally enabled logs', true],
              ['diagnostics_enabled', 'Permit locally enabled diagnostics', false],
            ].map(([key, label, fallback]) => (
              <label className="check" key={String(key)}>
                <input
                  type="checkbox"
                  checked={Boolean(config[String(key)] ?? fallback)}
                  onChange={(e) => setConfig((c) => ({ ...c, [String(key)]: e.target.checked }))}
                />
                {label}
              </label>
            ))}
          </div>
          <Notice>
            Cloud permission can stop logs or diagnostics. Enabling either here also requires permission in the router's local setup. Faster sampling
            than the local limits is not enabled remotely.
          </Notice>
          <div className="settings-save"><span className="small muted">{changed?'Unsaved collection settings':'No unsaved changes'}</span><div className="button-group"><Button disabled={!changed} onClick={()=>setConfig({...appliedConfig.current})}>Discard changes</Button><ActionSubmit variant="default" disabled={!changed} pendingLabel="Saving settings…">Save collection settings</ActionSubmit></div></div>
        </ActionForm>
      </Card>

      {import.meta.env.VITE_MONITOR_CHANNEL!=='beta'&&<NotificationPreference key={deviceId}/>}
      <Card
        title="Router-local controls"
        description="Change these in the router's local monitor setup. The dashboard does not report their current local values."
      >
        <div className="form-grid">
          {['Memory queue limit', 'Log severity threshold'].map((label) => (
            <label key={label}>
              {label}
              <Input readOnly value="Managed on the router" aria-readonly="true" />
            </label>
          ))}
        </div>
        <p className="muted small" style={{ marginTop: 12 }}>
          These fields are not sent with cloud configuration updates. Current agents redact log addresses before upload; the cloud also redacts before storage.
        </p>
      </Card>

      <Usage config={config} zone={zone} />
      </div>
      <div ref={clientPanel} hidden={group!=='clients'} className="settings-panel" aria-label="Client name settings">
      <Card
        title="Client names"
        description="Friendly names refer only to the local anonymized client identifier seen on the Wi-Fi page. Up to 200 names shown."
      >
        <ActionForm
          className="filters"
          pending="Saving the client name…"
          success="Client name saved."
          onSubmit={async (form, action, values) => {
            await mutate(`${path}/client-names/${encodeURIComponent(String(values.get('client')))}`, { name: values.get('name') }, 'PUT', action.signal, false);
            setClientRevision((r) => r + 1);
            form.reset();
          }}
        >
          <label>
            Local client identifier
            <Input name="client" required maxLength={128} pattern="[a-zA-Z0-9_-]+" placeholder="Anonymized ID from local agent" />
          </label>
          <label>
            Friendly name
            <Input name="name" required maxLength={80} placeholder="Living room laptop" />
          </label>
          <ActionSubmit pendingLabel="Saving client…">Save client name</ActionSubmit>
        </ActionForm>
        <QueryState
          {...clients}
          empty={!clients.data?.length}
          emptyTitle="No client names saved"
          emptyMessage="Save a friendly name above to label anonymized Wi-Fi stations on the Wi-Fi page."
        >
          <DataTable
            data={clients.data || []}
            columns={[
              { key: 'client_id', label: 'Client identifier', render: (v) => <code>{String(v ?? '')}</code> },
              {
                key: 'name',
                label: 'Friendly name',
                render: (v, row) => (
                  <ActionForm
                    className="inline-form"
                    pending="Saving this client name…"
                    success="Client name updated."
                    onSubmit={async (form, action, values) => {
                      await mutate(`${path}/client-names/${encodeURIComponent(String(row.client_id))}`, { name: values.get('name') }, 'PUT', action.signal, false);
                      savedClients.current.set(String(row.client_id),String(values.get('name')??''));
                      setClientRevision((r) => r + 1);
                    }}
                  >
                    <Input name="name" data-client-id={String(row.client_id)} defaultValue={savedClients.current.get(String(row.client_id))??String(v || '')} maxLength={80} required aria-label={`Name for ${row.client_id}`} />
                    <ActionSubmit pendingLabel="Saving…">Save</ActionSubmit>
                  </ActionForm>
                ),
              },
            ]}
          />
        </QueryState>
      </Card>

      </div>
      <div hidden={group!=='security'} className="settings-panel" aria-label="Security settings">
      <Card
        title="Credentials and removal"
        description="Rotating immediately invalidates the old credential. Update the agent afterward to resume uploads. Credentials are never stored in dashboard preferences."
      >
        <p className="notice warn">Credential rotation interrupts telemetry until the new credential is installed on the router. Only rotate when you can update the router immediately.</p>
        <div className="action-row">
          {!confirmRotation&&<Button disabled={rotation.pending} onClick={()=>setConfirmRotation(true)}><KeyRound size={15}/> Rotate device credential</Button>}
          {confirmRotation&&<ActionButton
            variant="destructive"
            actionKey={`rotate:${device!.id}`}
            pendingLabel="Rotating credential…"
            successMessage={`Credential rotated for ${device!.name}. Replace it on that router before uploads can resume.`}
            onAction={async (action) => {
              const generation = context.current.generation;
              setToken('');
              const result = await mutate(path + '/rotate', undefined, 'POST', action.signal);
              action.signal.throwIfAborted();
              if (context.current.generation !== generation) {
                throw new Error('The previous router credential was rotated after you changed routers. Switch back and rotate again to obtain a fresh credential.');
              }
              setToken(result.token);
              setConfirmRotation(false);
            }}
          >
            <KeyRound size={15} /> Confirm rotation
          </ActionButton>}
          {confirmRotation&&<Button disabled={rotation.pending} onClick={()=>setConfirmRotation(false)}>Cancel rotation</Button>}
          <Dialog
            title="Revoke or remove this router"
            description="Revocation stops new uploads immediately. Deletion also removes the router and its stored history. This cannot be undone."
            trigger={
              <Button variant="destructive">
                <ShieldAlert size={15} /> Revoke / delete
              </Button>
            }
          >
            <label>
              Type {device?.name} to confirm
              <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} autoComplete="off" />
            </label>
            <div className="action-row">
              <ActionButton
                variant="destructive"
                disabled={confirmation !== device?.name}
                pendingLabel="Revoking uploads…"
                successMessage="Uploads revoked. This router can no longer send telemetry with its current credential."
                onAction={(action) => mutate(path + '/revoke', undefined, 'POST', action.signal)}
              >
                Revoke uploads
              </ActionButton>
              <ActionButton
                variant="destructive"
                disabled={confirmation !== device?.name}
                pendingLabel="Deleting router and history…"
                successMessage="Router and its stored database history deleted. Private archive cleanup is processed separately."
                onAction={(action) => mutate(path, undefined, 'DELETE', action.signal)}
              >
                Delete router and history
              </ActionButton>
            </div>
          </Dialog>
        </div>
        {token && (
          <div className="secret">
            <label>
              New device credential · replace the agent's stored credential now
              <textarea readOnly value={token} />
            </label>
            <div className="action-row">
              <ActionButton pendingLabel="Copying credential…" successMessage="Device credential copied to your clipboard." onAction={() => copyText(token)}>
                Copy credential
              </ActionButton>
              <Button onClick={() => setToken('')}>Dismiss permanently</Button>
            </div>
            <p>The previous credential was invalidated. Uploads resume after updating the router.</p>
          </div>
        )}
      </Card>
      </div>
    </>
  );
}

function NotificationPreference(){
  const {device,refresh}=useMonitor();
  const [confirmed,setConfirmed]=useState<boolean|null>(null);
  const enabled=confirmed??Boolean(device?.notification_enabled_at);
  return <Card title="Telegram notifications" description="Optional cloud delivery. Dashboard incidents remain available regardless of this setting.">
    <p className="small muted">Requires a private destination configured by the administrator. Only new incidents after opt-in are eligible. Already leased messages may finish after opting out.</p>
    <p>{enabled?'Enabled for new incidents':'Disabled'}</p>
    <ActionButton pendingLabel="Saving notification preference…" successMessage="Notification preference saved."
      disabled={Boolean(device?.revoked_at)}
      onAction={async action=>{
        const result=await ownerApi('/api/v1/devices/'+device!.id+'/notifications',{enabled:!enabled},'POST',action.signal);
        action.signal.throwIfAborted();
        if(typeof result.enabled!=='boolean')throw new Error('Notification preference not confirmed');
        setConfirmed(result.enabled);refresh(true);
      }}>{enabled?'Disable Telegram alerts':'Enable Telegram alerts'}</ActionButton>
  </Card>;
}

function Usage({ config, zone }: { config: Row; zone: string }) {
  const {device}=useMonitor();
  const [retained,setRetained]=useState<{deviceId:string;data:Row}|null>(null);
  const [data, setData] = useState<Row | null>(null);
  const interval = Number(config.sample_interval || 10);
  const requestedUpload = Number(config.upload_interval || 60);
  const upload = Math.min(requestedUpload, interval * 10);
  const retention = Number(config.retention_raw_days || 3);

  return (
    <Card title="Monitoring budget" description="Planning estimates are not provider metering or billing. Logs and optional diagnostics add variable usage.">
      <div className="stats" style={{ marginBottom: 16 }}>
        <div className="stat">
          <span className="eyebrow">Samples / day / router</span>
          <strong className="budget-number">{fmt(86400 / interval, '', 0)}</strong>
        </div>
        <div className="stat">
          <span className="eyebrow">Upload requests / month</span>
          <strong className="budget-number">{fmt((30 * 86400) / upload, '', 0)}</strong>
        </div>
        <div className="stat">
          <span className="eyebrow">Estimated retained raw samples</span>
          <strong className="budget-number">{fmt(retainedSampleEstimate(interval, retention), '', 0)}</strong>
        </div>
      </div>
      <Notice>
        Uploads may occur sooner than the configured interval to fit the 12-sample batch capacity. Raw retention is capped at 30,000 samples per router; the estimate uses the lower of that cap and the requested retention window. Actual coverage
        can be lower due to dropped samples or storage limits. At an illustrative 2 KiB per stored row, retained raw rows alone occupy about{' '}
        {bytes(retainedSampleEstimate(interval, retention) * 2048)} per router; approximately {bytes(((30 * 86400) / interval) * 2048)} in cumulative logical row writes per 30 days (not retained storage or network traffic). Actual JSON size, database indexes, Realtime fan-out, logs, archives and retries
        vary. Billing cycles and provider free-tier quotas must be checked with the provider.
      </Notice>
      <ActionButton pendingLabel="Reading retained samples…" successMessage="Retained sample count and timestamps read."
        onAction={async action=>{
          if(!device||!db)throw new Error('Router unavailable');
          const result=await db.rpc('raw_retention',{p_device_id:device.id}).abortSignal(action.signal);
          if(result.error)throw new Error(result.error.message);
          action.signal.throwIfAborted();
          setRetained({deviceId:device.id,data:result.data as Row});
        }}>Read actual raw retention</ActionButton>
      {retained&&retained.deviceId===device?.id&&<div className="kv-grid" style={{marginTop:14}}>
        <div className="kv-box"><span>Retained raw rows</span><strong>{fmt(Number(retained.data.sample_count),'',0)}</strong></div>
        <div className="kv-box"><span>First retained observation</span><strong>{retained.data.first_effective_at?date(String(retained.data.first_effective_at),zone,true):'None'}</strong></div>
        <div className="kv-box"><span>Last retained observation</span><strong>{retained.data.last_effective_at?date(String(retained.data.last_effective_at),zone,true):'None'}</strong></div>
        <div className="kv-box"><span>Measured at (span may contain gaps)</span><strong>{date(String(retained.data.measured_at),zone,true)}</strong></div>
      </div>}
      <ActionButton
        pendingLabel="Reading measured project usage…"
        successMessage="Measured project usage received from the service."
        onAction={async (action) => {
          const result = await ownerApi('/api/v1/usage', undefined, 'GET', action.signal);
          action.signal.throwIfAborted();
          setData(result);
        }}
      >
        Read measured project usage
      </ActionButton>
      {data && (
        <div className="kv-grid" style={{ marginTop: 14 }}>
          {Object.entries(data).map(([k, v]) => {
            let formatted = v === null ? 'Unknown' : String(v);
            if (typeof v === 'number') {
              formatted = k.endsWith('_bytes') ? bytes(v) : v.toLocaleString();
            } else if (typeof v === 'string' && k.endsWith('_at')) {
              formatted = date(v, zone, true);
            }
            return (
              <div className="kv-box" key={k}>
                <span>{sentenceCase(k.replaceAll('_', ' '))}</span>
                <strong>{formatted}</strong>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
