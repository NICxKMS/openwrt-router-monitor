import { Component, type ReactNode, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bell,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Database,
  FileClock,
  Globe,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Network,
  Pause,
  Play,
  RefreshCw,
  Router,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  Terminal,
  Wifi,
  X,
  ChevronDown,
  Eye,
  EyeOff,
} from 'lucide-react';
import { configured, db } from './lib/client';
import { MonitorProvider, useMonitor } from './lib/data';
import { date, nowRange, relativeAge, toLocalDateTimeInput, fromLocalDateTimeInput, freshnessCadence, observationStale, latestSeen, type TimeRange } from './lib/model';
import { Button, Card, Empty, Input, Notice } from './components/ui/primitives';
import { ObservationTime } from './components/Shared';
import { SectionIndex, useNavigationDrawer } from './components/Workspace';
import { ActionButton, ActionForm, ActionProvider, ActionSubmit } from './components/Actions';
import { assertResult, withTimeout } from './lib/async';
const Overview=lazy(()=>import('./pages/Overview').then(m=>({default:m.Overview})));
import { Enrollment } from './components/Enrollment';
import { InvestigationContext } from './components/IncidentEvidence';
import { LeaveGuardContext, type LeaveCheck } from './components/LeaveGuard';

// Load detailed route groups only when the user visits them; chart rendering
// remains independently lazy. No new dependencies or data subscriptions.
const CPU=lazy(()=>import('./pages/Telemetry').then(m=>({default:m.CPU})));
const Memory=lazy(()=>import('./pages/Telemetry').then(m=>({default:m.Memory})));
const NetworkPage=lazy(()=>import('./pages/Telemetry').then(m=>({default:m.Network})));
const WiFi=lazy(()=>import('./pages/Telemetry').then(m=>({default:m.WiFi})));
const Internet=lazy(()=>import('./pages/Telemetry').then(m=>({default:m.Internet})));
const DNS=lazy(()=>import('./pages/Telemetry').then(m=>({default:m.DNS})));
const Logs=lazy(()=>import('./pages/Records').then(m=>({default:m.Logs})));
const Diagnostics=lazy(()=>import('./pages/Records').then(m=>({default:m.Diagnostics})));
const Firmware=lazy(()=>import('./pages/Records').then(m=>({default:m.Firmware})));
const Alerts=lazy(()=>import('./pages/Records').then(m=>({default:m.Alerts})));
const Settings=lazy(()=>import('./pages/Settings').then(m=>({default:m.Settings})));

const pages = [
  { name: 'Overview', group: 'Workspace', subtitle: 'Router status, Internet usage and the information you need to investigate issues.', icon: LayoutDashboard, component: Overview },
  { name: 'CPU & system', group: 'System resources', subtitle: 'Processor load, per-core balance, processes, thermals, and kernel limits.', icon: Cpu, component: CPU },
  { name: 'Memory', group: 'System resources', subtitle: 'RAM utilization, reclaimable kernel pools, pressure stalls, and VM events.', icon: Database, component: Memory },
  { name: 'Network', group: 'Internet & network', subtitle: 'Bandwidth speed (Mbps), WAN uplinks, daily usage, and monthly quota.', icon: Network, component: NetworkPage },
  { name: 'Wi-Fi', group: 'Internet & network', subtitle: 'Radio channel survey, signal quality, and anonymized client stations.', icon: Wifi, component: WiFi },
  { name: 'Internet & ISP', group: 'Internet & network', subtitle: 'Router-originated IPv4, IPv6, gateway, DNS probes, and WAN speed.', icon: Globe, component: Internet },
  { name: 'DNS & adblock', group: 'Internet & network', subtitle: 'Resolver health, adblock service checks, and daemon status.', icon: ShieldCheck, component: DNS },
  { name: 'Logs', group: 'Troubleshoot', subtitle: 'Grouped system and kernel logs with severity and service filters.', icon: Terminal, component: Logs },
  { name: 'Diagnostics', group: 'Troubleshoot', subtitle: 'Cloud-received diagnostic snapshots and private gzip archives.', icon: HardDrive, component: Diagnostics },
  { name: 'Firmware comparison', group: 'Troubleshoot', subtitle: 'Compare retained uptime windows across firmware boots.', icon: FileClock, component: Firmware },
  { name: 'Alerts', group: 'Troubleshoot', subtitle: 'Open incidents, event history, and sustained threshold rules.', icon: Bell, component: Alerts },
  { name: 'Settings', group: 'Manage', subtitle: 'Display preferences, collection intervals, client labels, and credentials.', icon: SettingsIcon, component: Settings },
] as const;

const navGroups = ['Workspace', 'Internet & network', 'System resources', 'Troubleshoot', 'Manage'] as const;
const sectionLinks: Partial<Record<(typeof pages)[number]['name'], readonly (readonly [string,string])[]>> = {
  'CPU & system': [['Utilization','Processor utilization'],['CPU cores','CPU cores'],['Top CPU tasks','Top tasks by CPU'],['Interrupts','Network interrupt distribution'],['Thermals','Thermal zones'],['Storage','Filesystem capacity'],['Firewall','Firewall & connection tracking']],
  Memory: [['History','Available memory'],['Services','Service and process memory'],['Processes','Top processes (RSS)'],['RAM accounting','Linux RAM accounting'],['Reservations','Firmware memory reservations'],['Kernel memory','Kernel memory categories'],['Pressure','Memory pressure & VM counters']],
  Network: [['Billing cycle','Billing cycle'],['Daily usage','Daily internet usage'],['Speed','Internet speed (Rx & Tx)'],['SQM','SQM and queue disciplines']],
  'Wi-Fi': [['Connected devices','Associated stations'],['Radios','Radios and channel state'],['Capabilities','Wireless & acceleration capabilities']],
  'Internet & ISP': [['Reachability','Internet reachability'],['Speed','WAN link speed (Rx & Tx)']],
  'DNS & adblock': [['Resolver','DNS resolver health'],['Ad blocking','Ad blocking (AdBlock Fast)'],['Services','All monitored router services']],
  Alerts: [['Incidents','Alerts'],['Rules','Threshold rules']],
};
class PageBoundary extends Component<{children:ReactNode},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<Card title="Section could not load"><p role="alert">This page failed to load. You can continue using the workspace or reload to get the latest application files.</p><Button onClick={()=>window.location.reload()}>Reload application</Button></Card>:this.props.children;}
}

function readPage() {
  try { return pages.find(p=>p.name===decodeURIComponent(location.hash.slice(1).split('/')[0]))?.name || 'Overview'; }
  catch { return 'Overview'; }
}

export default function App() {
  return (
    <ActionProvider>
      <SessionApp />
    </ActionProvider>
  );
}

function SessionApp() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(configured);
  const [error, setError] = useState(() => {
    const query = new URLSearchParams(location.search);
    const hash = new URLSearchParams(location.hash.slice(1));
    return (query.get('error_description') || hash.get('error_description') || '').slice(0, 500);
  });

  useEffect(() => {
    if (!db) return;
    let active = true;
    withTimeout(db.auth.getSession())
      .then(({ data, error }) => {
        if (!active) return;
        setSession(data.session);
        if (error) setError(error.message);
        setLoading(false);
      })
      .catch((e) => {
        if (active) {
          setError(String(e));
          setLoading(false);
        }
      });
    const { data } = db.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setLoading(false);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  if (!configured) return <Setup />;
  if (loading) {
    return (
      <main className="auth-wrap">
        <div role="status" className="loading">
          Restoring session…
        </div>
      </main>
    );
  }
  if (!session) return <Login initialError={error} />;
  return (
    <MonitorProvider session={session}>
      <Shell />
    </MonitorProvider>
  );
}

function Brand() {
  return (
    <div className="brand">
      <div className="brand-icon">
        <Activity size={23} strokeWidth={2.6} />
      </div>
      <div>
        <strong>Nicx<span> Monitor</span></strong>
        <small>Network operations</small>
      </div>
    </div>
  );
}

function Setup() {
  return (
    <main className="auth-wrap">
      <Card className="auth-card">
        <Brand />
        <p className="eyebrow">Configuration required</p>
        <h1>Connect your Supabase project.</h1>
        <p className="muted">Configure the environment variables below before signing in. No demo metrics or simulated routers are bundled.</p>
        <ol className="setup-list">
          <li>
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> using the browser-safe project key.
          </li>
          <li>
            Set <code>VITE_API_URL</code> to the monitoring Worker.
          </li>
          <li>Create your owner account in Supabase Auth, then rebuild the dashboard.</li>
        </ol>
        <Notice>Only the publishable or anon key belongs in this dashboard. The service-role key remains in the Worker.</Notice>
      </Card>
    </main>
  );
}

function Login({ initialError }: { initialError: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const dismissLogin = useRef<(() => void) | null>(null);
  useEffect(() => {document.title='Sign in · Nicx Monitor';return ()=>dismissLogin.current?.();}, []);

  return (
    <main className="auth-wrap auth-layout">
      <div className="auth-story">
        <Brand />
        <div><p className="eyebrow">PRIVATE ROUTER WORKSPACE</p><p className="auth-headline">Your network.<br/>In focus.</p><p>Observe performance, diagnose problems and understand your internet usage from one place.</p></div>
        <div className="auth-points"><span><Activity size={19}/> Live telemetry and history</span><span><ShieldCheck size={19}/> Outbound-only monitoring</span><span><Database size={19}/> Detailed memory and traffic accounting</span></div>
      </div>
      <Card className="auth-card">
        <Brand />
        <div className="auth-intro">
          <h1>Sign in to your router workspace</h1>
          <p className="muted">View live telemetry, system logs, and diagnostics from your OpenWrt devices.</p>
        </div>
        <ActionForm
          className="stack"
          actionKey="auth-login"
          onDismissRef={dismissLogin}
          pending="Signing in securely…"
          success="Signed in. Your router workspace is ready."
          onSubmit={async () => {
            try {
              assertResult(await db!.auth.signInWithPassword({ email, password }));
            } finally {
              setPassword('');
              setShowPassword(false);
            }
          }}
        >
          <label>
            Email address
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required />
          </label>
          <label>
            Password
            <span className="password-control"><Input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            /><button type="button" className="password-toggle" aria-label={showPassword?'Hide password':'Show password'} aria-pressed={showPassword} onClick={()=>setShowPassword(v=>!v)}>{showPassword?<EyeOff size={18}/>:<Eye size={18}/>}</button></span>
          </label>
          {initialError && (
            <p role="alert" className="notice danger">
              {initialError}
            </p>
          )}
          <ActionSubmit variant="default" pendingLabel="Signing in…">
            Sign in securely <ArrowUpRight size={16} />
          </ActionSubmit>
        </ActionForm>
        <p className="small muted auth-foot">
          <ShieldCheck size={15} /> Private access. Accounts are provisioned by your project administrator.
        </p>
      </Card>
    </main>
  );
}

function Shell() {
  const state = useMonitor();
  const {
    device,
    devices,
    selectDevice,
    latest,
    liveLatest,
    openAlerts,
    paused,
    setPaused,
    zone,
    theme,
    setTheme,
    range,
    setRange,
    loading,
    error,
    transport,
    manualRefresh,
    lastRefreshAt,
  } = state;

  const [page, setPage] = useState(readPage);
  const leaveCheck=useRef<LeaveCheck|null>(null);
  const acceptedHash=useRef(location.hash);
  const registerLeaveCheck=useCallback((check:LeaveCheck)=>{
    leaveCheck.current=check;
    return ()=>{if(leaveCheck.current===check)leaveCheck.current=null;};
  },[]);
  const allowLeave=useCallback(()=>{
    const reason=leaveCheck.current?.();
    return !reason||window.confirm(reason+'\n\nLeave anyway?');
  },[]);
  const [returnContext,setReturnContext]=useState<{deviceId:string;range:TimeRange;href:string}|null>(null);
  const investigation=device&&returnContext?.deviceId===device.id?returnContext:null;
  useEffect(()=>{setReturnContext(null);},[device?.id]);
  const investigate=(next:TimeRange,href:string)=>{
    if(!device)return;
    const previous={deviceId:device.id,range,href:location.hash||'#Overview'};
    setReturnContext(old=>old?.deviceId===device.id?old:previous);
    setRange(next);location.hash=href;
  };
  const restoreInvestigation=()=>{
    if(!investigation)return;
    setRange(investigation.range.live?nowRange(investigation.range.hours):investigation.range);
    location.hash=investigation.href;
    setReturnContext(null);
  };
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  const { drawer, trigger } = useNavigationDrawer(menu, closeMenu);
  const [custom, setCustom] = useState(false);
  const [rangeControlsOpen,setRangeControlsOpen]=useState(false);
  const [from, setFrom] = useState(() => toLocalDateTimeInput(range.from,zone));
  const [to, setTo] = useState(() => toLocalDateTimeInput(range.to,zone));
  const [rangeError, setRangeError] = useState('');
  useEffect(()=>{setCustom(false);},[zone]);

  useEffect(() => {
    const pop = () => {
      const next=readPage();
      if(next!==page&&!allowLeave()){
        history.replaceState(history.state,'',acceptedHash.current||'#'+encodeURIComponent(page));
        return;
      }
      acceptedHash.current=location.hash;
      setPage(next);closeMenu();
    };
    window.addEventListener('hashchange', pop);
    return () => window.removeEventListener('hashchange', pop);
  }, [closeMenu,page,allowLeave]);

  useEffect(() => {
    window.scrollTo?.(0, 0);
    document.title=page+' · Nicx Monitor';
    setRangeControlsOpen(false);setCustom(false);
  }, [page]);

  const current = pages.find((p) => p.name === page) || pages[0];
  const Page = current.component;
  const independentPage=page==='Settings'||page==='Alerts'||page==='Firmware comparison';
  const seenAt=latestSeen(device,liveLatest);
  const seen = seenAt ? Date.parse(seenAt) : null;
  const freshness = freshnessCadence(device?.config??{},liveLatest);
  const beta=import.meta.env.VITE_MONITOR_CHANNEL==='beta';
  const snapshotEnd=state.snapshotAnchor??Date.now();
  const online = !beta && seen!==null && Date.now()-seen<freshness.deadlineMs;
  const canGoForward=!range.live&&Date.parse(range.to)<snapshotEnd;
  const windowLabel=range.live?range.hours===0.25?'15m':range.hours===168?'7d':range.hours===720?'30d':range.hours+'h':'Historical';
  const hasCriticalAlert = openAlerts.some((a) => a.severity === 'critical');

  const shift = (direction: number) => {
    const span = Date.parse(range.to) - Date.parse(range.from);
    const end=direction>0?Math.min(snapshotEnd,Date.parse(range.to)+span):Date.parse(range.to)-span;
    setRange({
      ...range,
      from: new Date(end-span).toISOString(),
      to: new Date(end).toISOString(),
      live: false,
    });
  };

  const toggleCustom = () => {
    setCustom((v) => {
      const next = !v;
      if (next) {
        setFrom(toLocalDateTimeInput(range.from,zone));
        setTo(toLocalDateTimeInput(range.to,zone));
        setRangeError('');
      }
      return next;
    });
  };

  return (
    <LeaveGuardContext.Provider value={registerLeaveCheck}>
    <InvestigationContext.Provider value={investigate}>
    <div className="app-shell">
      <a
        className="skip-link"
        tabIndex={menu?-1:undefined}
        href="#main-content"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main-content')?.focus();
        }}
      >
        Skip to content
      </a>
      {menu && <button className="mobile-backdrop" tabIndex={-1} aria-label="Close navigation" onClick={() => setMenu(false)} />}
      <aside ref={drawer} id="workspace-navigation" className={`sidebar ${menu ? 'open' : ''}`} role={menu ? "dialog" : undefined} aria-modal={menu || undefined} aria-label={menu ? "Workspace navigation" : undefined}>
        <div className="sidebar-head"><Brand /><button type="button" className="drawer-close" aria-label="Close menu" onClick={closeMenu}><X size={20}/></button></div>
        <div className="workspace-label"><span className="workspace-emblem"><Router size={16}/></span><div><strong>Router workspace</strong><small>{devices.length} {devices.length===1?'device':'devices'} enrolled</small></div></div>
        <nav aria-label="Main navigation" className="sidebar-nav">
          {navGroups.map((group) => (
            <div className="nav-group" key={group}>
              <div className="sidebar-label">{group}</div>
              {pages
                .filter((p) => p.group === group)
                .map((p) => (
                  <a
                    key={p.name}
                    href={'#' + encodeURIComponent(p.name)}
                    aria-current={page === p.name ? 'page' : undefined}
                    className={page === p.name ? 'active' : ''}
                    title={p.name === 'Alerts' && openAlerts.length > 0 ? `${openAlerts.length} open alerts` : undefined}
                    onClick={()=>{if(page===p.name)closeMenu();}}
                  >
                    <p.icon size={16} />
                    <span>{p.name}</span>
                    {p.name === 'Alerts' && openAlerts.length > 0 && (
                      <span className={`nav-badge ${hasCriticalAlert ? 'bad' : 'warn'}`} aria-hidden="true">
                        {openAlerts.length}
                      </span>
                    )}
                  </a>
                ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="connection">
            <span className={`status-dot ${paused ? 'idle' : ''}`} />
            {transport}
          </span>
          <p>Outbound telemetry only. No remote shell.</p>
          <ActionButton
            variant="ghost"
            pendingLabel="Signing out…"
            successMessage="Signed out of this browser."
            beforeAction={allowLeave}
            onAction={async () => {
              const result = await db!.auth.signOut();
              if (result.error) throw result.error;
            }}
          >
            <LogOut size={15} /> Sign out
          </ActionButton>
        </div>
      </aside>
      <div className="main-shell" inert={menu || undefined}>
        <header className="topbar">
          <div className="topbar-left">
            <button ref={trigger} type="button" className="button ghost mobile-menu" aria-label="Open navigation" aria-controls="workspace-navigation" aria-expanded={menu} onClick={() => setMenu(true)}>
              <Menu size={21} />
            </button>
            <span className="mobile-brand">Nicx Monitor</span>
            <div className="router-picker">
              <Router size={16} />
              <select aria-label="Current router" value={device?.id || ''} onChange={(e) => {if(allowLeave())selectDevice(e.target.value);else e.target.value=device?.id||'';}}>
                {!devices.length && <option value="">No routers enrolled</option>}
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <Enrollment secondary={devices.length>0}/>
            </div>
          </div>
          <div className="topbar-actions">
            <span className="timezone">{zone}</span>
            <Button
              variant="ghost"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </Button>
            <span className="avatar" title={state.session.user.email}>
              {state.session.user.email?.slice(0, 1).toUpperCase() || 'N'}
            </span>
          </div>
        </header>

        <main id="main-content" tabIndex={-1}>
          <div className="page-heading">
            <div className="heading-main">
              <div className="page-icon"><current.icon size={25} aria-hidden="true"/></div>
              <div><span className="eyebrow page-kicker">{current.group} / {independentPage?'Management':range.live?'Live workspace':'Historical workspace'}</span><h1>{current.name}</h1>
              <p className="muted">{current.subtitle}</p></div>
            </div>
            {device && !independentPage && <ObservationTime />}
          </div>

          {device && (
            <div className="control-dock">
              <div className="device-strip">
                <span className={`badge ${device.revoked_at ? 'bad' : paused?'warn':online ? 'good' : 'warn'}`}>
                  <span className="status-dot" />
                  {device.revoked_at ? 'Revoked' : beta?'Frozen preview':paused?'Updates paused':online ? 'Recent contact' : seenAt ? `Offline (${relativeAge(seenAt)})` : 'Awaiting first contact'}
                </span>
                <strong>{device.name}</strong>
                <span className="muted small device-model">{device.model || 'Model not reported'}</span>
                {(Number(device.dropped_samples || 0) > 0 || Number(device.dropped_logs || 0) > 0 || device.storage_degraded_at) && (
                  <span
                    className="badge warn"
                    title="Telemetry drops or cloud storage budget degradation have been recorded for this device."
                  >
                    <AlertTriangle size={12} />
                    {device.storage_degraded_at
                      ? device.storage_mode==='blocked'?'Last upload blocked':device.storage_mode==='degraded'?'Last upload degraded':'Storage guard recorded'
                      : `Drops: ${Number(device.dropped_samples || 0)} queue / ${Number(device.dropped_logs || 0)} cloud logs`}
                  </span>
                )}
                <span className="strip-spacer" />
                <span className="status-cadence"><Clock size={13} aria-hidden="true"/> {freshness.upload}s {freshness.reported?'reported':'configured'} upload</span>
                <span className="small muted last-refresh">Checked {date(lastRefreshAt, zone)}</span>
              </div>

              <section className={`time-toolbar ${rangeControlsOpen||custom?'range-expanded':''}`} aria-label="Shared time and refresh controls">
                {!independentPage ? <>
                <button type="button" className="button mobile-range-toggle" aria-expanded={rangeControlsOpen||custom} aria-controls="range-advanced" onClick={()=>{setRangeControlsOpen(v=>!v);if(custom){setCustom(false);setRangeControlsOpen(false);}}}><Clock size={15} aria-hidden="true"/><span>Time range · {windowLabel}</span><ChevronDown size={14} aria-hidden="true"/></button>
                <div className="range-advanced" id="range-advanced">
                <div className="segmented" aria-label="Time window">
                  {[0.25, 1, 6, 24, 168, 720].map((h) => (
                    <button
                      aria-pressed={(range.live || (beta&&Date.parse(range.to)===snapshotEnd)) && range.hours === h}
                      key={h}
                      onClick={() => {
                        setReturnContext(null);setRange(nowRange(h));
                        setCustom(false);setRangeControlsOpen(false);
                      }}
                    >
                      {h === 0.25 ? '15m' : h === 168 ? '7d' : h === 720 ? '30d' : h + 'h'}
                    </button>
                  ))}
                  <button aria-pressed={(!range.live&&(!beta||range.hours===0||Date.parse(range.to)!==snapshotEnd)) || custom} aria-expanded={custom} onClick={toggleCustom}>
                    Custom <ChevronDown size={12} aria-hidden="true"/>
                  </button>
                </div>
                <div className="button-group">
                  <Button aria-label="Previous time window" title="Previous window" onClick={() => shift(-1)}>
                    <ChevronLeft size={16} />
                  </Button>
                  <Button aria-label="Next time window" title="Next window" disabled={!canGoForward} onClick={() => shift(1)}>
                    <ChevronRight size={16} />
                  </Button>
                </div>
                <span className="range-caption small muted">
                  {range.live
                    ? `Last ${range.hours === 0.25 ? '15 minutes' : range.hours === 168 ? '7 days' : range.hours === 720 ? '30 days' : range.hours + ' hours'}`
                    : `${date(range.from, zone, true)} to ${date(range.to, zone, true)}`}
                </span>
                </div></> : <span className="small muted management-caption">{page==='Firmware comparison'?'Select boot sessions and uptime windows below.':page==='Alerts'?'Current incidents and retained alert history.':'Router configuration and display preferences.'}</span>}
                <div className="strip-spacer" />
                <div className="toolbar-right">
                  {!beta&&<Button aria-pressed={paused} onClick={() => setPaused(!paused)} title={paused?'Resume automatic updates':'Pause automatic updates'}>
                    {paused ? <Play size={14} /> : <Pause size={14} />} <span>{paused ? 'Resume' : 'Pause'}</span>
                  </Button>}
                  <ActionButton
                    aria-label="Refresh observations"
                    pendingLabel="Refreshing…"
                    successMessage="Cloud data refreshed. No router collection was requested."
                    onAction={manualRefresh}
                  >
                    <RefreshCw size={14} />
                    <span className="refresh-label">Refresh</span>
                  </ActionButton>
                </div>
              </section>

              {custom && !independentPage && (
                <form
                  className="custom-range"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const start=fromLocalDateTimeInput(from,zone), end=fromLocalDateTimeInput(to,zone);
                    if(!start||!end){
                      setRangeError('Choose valid, unambiguous times in '+zone+'. During a daylight-saving transition, use UTC in Settings if needed.');
                      return;
                    }
                    if(Date.parse(start)>=Date.parse(end)||Date.parse(end)>snapshotEnd||Date.parse(end)-Date.parse(start)>400*86400000){
                      setRangeError('Choose an end time after the start, no later than '+(beta?'the recorded preview cutoff':'now')+', with a maximum range of 400 days.');
                      return;
                    }
                    setRangeError('');
                    setReturnContext(null);setRange({ from:start,to:end,live:false,hours:0 });
                    setCustom(false);setRangeControlsOpen(false);
                  }}
                >
                  <label>
                    From ({zone})
                    <Input type="datetime-local" value={from} onChange={(e) => {setFrom(e.target.value);setRangeError('');}} aria-invalid={!!rangeError} aria-describedby={rangeError?'custom-range-error':undefined} required />
                  </label>
                  <label>
                    To ({zone})
                    <Input type="datetime-local" value={to} onChange={(e) => {setTo(e.target.value);setRangeError('');}} aria-invalid={!!rangeError} aria-describedby={rangeError?'custom-range-error':undefined} required />
                  </label>
                  <div className="button-group">
                    <Button variant="default" type="submit">
                      Apply to all pages
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setCustom(false)}>
                      Cancel
                    </Button>
                  </div>
                  {rangeError && (
                    <p id="custom-range-error" role="alert" className="small error-text">
                      {rangeError}
                    </p>
                  )}
                </form>
              )}

              {!range.live && !independentPage && (
                <div className="history-banner" role="status">
                  <Clock size={15} />
                  <span>
                    <strong>{beta?'Frozen preview window:':'Historical window:'}</strong> {date(range.from, zone, true)} to {date(range.to, zone, true)}. Showing retained observations, not current readings. {beta?'Alerts reflect retained incident state; billing uses the recorded preview cutoff.':'Current alerts and billing remain independent.'}
                  </span>
                  {investigation&&<Button variant="outline" onClick={restoreInvestigation}>Restore previous view</Button>}
                  <Button
                    variant="outline"
                    onClick={() => {
                      setReturnContext(null);
                      setRange(nowRange(6));
                      setCustom(false);setRangeControlsOpen(false);
                    }}
                  >
                    {beta?'Return to snapshot':'Return to Live'}
                  </Button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div role="alert" className="notice danger">
              <span>{error}</span>
              <ActionButton pendingLabel="Retrying…" successMessage="Cloud reads completed successfully." onAction={manualRefresh}>
                Retry cloud reads
              </ActionButton>
            </div>
          )}

          <div className="page-content">
            {loading ? (
              <div role="status" className="loading">
                Loading your routers…
              </div>
            ) : !device ? (
              <Card>
                <Empty title="No router enrolled yet">Enroll your first router to see live telemetry, history, and alerts.</Empty>
                <div className="center">
                  <Enrollment />
                </div>
              </Card>
            ) : (
              <>
                {latest && range.live && !paused && !online && !device.revoked_at && !independentPage && (
                  <div className="notice warn" role="status">
                    <strong>Router offline or delayed:</strong> Last contact was{' '}
                    {seenAt ? `${relativeAge(seenAt)} (${date(seenAt, zone, true)})` : 'never recorded'}.
                    Upload cadence is {freshness.upload}s; sample allowance is {freshness.sampleSeconds}s. Values below show the last received snapshot, not
                    live readings.
                  </div>
                )}
                {range.live && !paused && online && !device.revoked_at && !independentPage && observationStale(device,liveLatest,freshness.deadlineMs) && (
                  <div className="notice warn" role="status">
                    <strong>Recent contact, measurements delayed or unavailable.</strong> The latest accepted observation is old, its time is unknown, or it belongs to a previous boot. Values below are not confirmed current readings.
                  </div>
                )}
                {device.revoked_at && page !== 'Settings' && (
                  <div className="notice danger" role="status">
                    <span>
                      <strong>Device revoked:</strong> Ingestion was stopped on {date(device.revoked_at, zone, true)}. Historical records remain
                      read-only.
                    </span>
                  </div>
                )}
                {!latest && !independentPage && (
                  <Notice>
                    {range.live
                      ? 'This router has not sent a recent observation. Check enrollment and outbound connectivity on the router.'
                      : 'No raw snapshot remains in this historical window. Aggregated charts can remain available after raw detail expires.'}
                  </Notice>
                )}
                <PageBoundary key={page+':'+device.id}><Suspense fallback={<div className="loading" role="status">Loading {current.name}…</div>}>{sectionLinks[page] && <SectionIndex sections={sectionLinks[page]!}/>}<Page key={device.id} /></Suspense></PageBoundary>
              </>
            )}
          </div>

          <footer>
            <span>
              <Activity size={13} /> Nicx Router Monitor
            </span>
            <span>UTC storage, {zone} display, missing metrics stay unknown</span>
          </footer>
        </main>
        <nav className="mobile-shortcuts" aria-label="Quick navigation">
          {(['Overview','Network','Wi-Fi','Alerts'] as const).map(name=>{
            const item=pages.find(p=>p.name===name)!;
            return <button key={name} type="button" aria-label={'Quick access: '+name} aria-current={page===name?'page':undefined} onClick={()=>{location.hash=encodeURIComponent(name);}}><item.icon size={19} aria-hidden="true"/><span>{name}</span></button>;
          })}
        </nav>
      </div>
    </div>
    </InvestigationContext.Provider>
    </LeaveGuardContext.Provider>
  );
}
