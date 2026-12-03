import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { Activity, ArrowUpRight, Database, ShieldCheck, Eye, EyeOff } from 'lucide-react';
import { configured, db } from './lib/client';
import { Card, Input, Notice } from './components/ui/primitives';
import { ActionForm, ActionProvider, ActionSubmit } from './components/Actions';
import { assertResult, withTimeout } from './lib/async';
import { Brand } from './components/Brand';
import { PageBoundary } from './components/PageBoundary';

// The V2-only Worker requires V2 by default. Explicit 0 is reserved for
// the historical dashboard fixture until that source is retired in the stack.
const AuthenticatedWorkspace = lazy(() => import.meta.env.VITE_EXPERIMENTAL_V2==='0' ? import('./AuthenticatedWorkspace') : import('./V2Workspace'));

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
    <PageBoundary key={session.user.id} workspace><Suspense fallback={<main className="auth-wrap"><div role="status" className="loading">Loading your workspace…</div></main>}><AuthenticatedWorkspace session={session}/></Suspense></PageBoundary>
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
  useEffect(() => () => dismissLogin.current?.(), []);

  return (
    <main className="auth-wrap auth-layout">
      <div className="auth-story">
        <Brand />
        <div><p className="eyebrow">PRIVATE ROUTER WORKSPACE</p><h1>Your network.<br/>In focus.</h1><p>Observe performance, diagnose problems and understand your internet usage from one place.</p></div>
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
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
          </label>
          <label>
            Password
            <span className="password-control"><Input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
              minLength={8}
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
