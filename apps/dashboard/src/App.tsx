import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { ArrowRight, ShieldCheck, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { configured, db } from './lib/client';
import { Input, Notice } from './components/ui/primitives';
import { ActionFeedback, ActionForm, ActionProvider, ActionSubmit } from './components/Actions';
import { assertResult, withTimeout } from './lib/async';
import { Brand } from './components/Brand';
import { PageBoundary } from './components/PageBoundary';
import { applyTheme, readTheme } from './lib/v2-preferences';
import './ui04-interactions.css';

// Load the native workspace only after authentication.
const AuthenticatedWorkspace = lazy(() => import('./V2Workspace'));

export default function App() {
  // Apply the same V2 browser preference before the first auth/loading paint.
  // The mounted workspace owns later changes to the preference.
  useLayoutEffect(() => {
    applyTheme(readTheme());
  }, []);
  return <SessionApp />;
}

function AuthFrame({children}:{children:React.ReactNode}) {
  return <main className="auth-wrap ui04-auth"><div className="ui04-auth-inner">
    <header className="ui04-auth-brand"><Brand /></header>
    <div className="ui04-auth-content">{children}</div>
    <footer className="ui04-auth-footer"><ShieldCheck size={16} aria-hidden="true"/> Private router workspace</footer>
  </div></main>;
}

function AuthLoading({message}:{message:string}) {
  return <AuthFrame><div className="ui04-auth-loading"><h1>Router workspace</h1><p role="status" className="ui04-auth-phase"><LoaderCircle size={18} className="pending-spin" aria-hidden="true"/>{message}</p></div></AuthFrame>;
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
    return <AuthLoading message="Checking your session…"/>;
  }
  if (!session) return <Login initialError={error} />;
  return (
    <ActionProvider key={session.user.id}><PageBoundary workspace><Suspense fallback={<AuthLoading message="Opening your workspace…"/>}><AuthenticatedWorkspace session={session}/></Suspense></PageBoundary></ActionProvider>
  );
}

function Setup() {
  return (
    <AuthFrame>
        <p className="eyebrow">Installation</p>
        <h1>Workspace configuration required</h1>
        <p className="muted">This dashboard is not configured for sign-in. Ask the installation administrator to complete setup.</p>
        <details className="ui04-disclosure"><summary>Administrator setup details</summary><ol className="setup-list">
          <li>
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> using the browser-safe project key.
          </li>
          <li>
            Set <code>VITE_API_URL</code> to the monitoring Worker.
          </li>
          <li>Create your owner account in Supabase Auth, then rebuild the dashboard.</li>
        </ol>
        <Notice>Only the publishable or anon key belongs in this dashboard. The service-role key remains in the Worker.</Notice></details>
    </AuthFrame>
  );
}

function Login({ initialError }: { initialError: string }) {
  const fieldId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [attemptStarted, setAttemptStarted] = useState(false);
  const dismissLogin = useRef<(() => void) | null>(null);
  useEffect(() => () => dismissLogin.current?.(), []);

  return (
    <AuthFrame>
        <div className="auth-intro">
          <h1>Sign in</h1>
          <p className="muted">Use your administrator-provisioned account to open your router workspace.</p>
        </div>
        <ActionForm
          className="stack"
          actionKey="auth-login"
          feedback="inline"
          onDismissRef={dismissLogin}
          pending="Signing in securely…"
          success="Sign-in request confirmed."
          onSubmit={async () => {
            setAttemptStarted(true);
            try {
              assertResult(await db!.auth.signInWithPassword({ email, password }));
            } finally {
              setPassword('');
              setShowPassword(false);
            }
          }}
        >
          <div className="ui04-auth-field">
            <label htmlFor={fieldId+'-email'}>Email address</label>
            <Input id={fieldId+'-email'} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </div>
          <div className="ui04-auth-field">
            <label htmlFor={fieldId+'-password'}>Password</label>
            <span className="password-control"><Input id={fieldId+'-password'}
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
              minLength={8}
            /><button type="button" className="password-toggle" aria-label={showPassword?'Hide password':'Show password'} aria-pressed={showPassword} onClick={()=>setShowPassword(v=>!v)}>{showPassword?<EyeOff size={18} aria-hidden="true"/>:<Eye size={18} aria-hidden="true"/>}</button></span>
          </div>
          {initialError && !attemptStarted && (
            <p role="alert" className="notice danger">
              The previous session check or sign-in could not be completed. Try signing in again.
            </p>
          )}
          <ActionFeedback />
          <ActionSubmit variant="default" pendingLabel="Signing in…">
            Sign in securely <ArrowRight size={18} aria-hidden="true" />
          </ActionSubmit>
        </ActionForm>
        <p className="small muted ui04-auth-help">Accounts are provisioned by your project administrator. Contact them if you need access.</p>
    </AuthFrame>
  );
}
