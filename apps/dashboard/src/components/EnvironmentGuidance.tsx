import { useEffect, useState } from 'react';
import { boundedFetch } from '../lib/async';
import { currentDashboardChannel, channelEnvironment, environmentLabel, environmentOrigin, parseEnvironmentMarker } from '../lib/release-channel';

type Verification = 'checking' | 'matched' | 'mismatch' | 'unavailable';

export function useEnvironmentVerification(pageOrigin = window.location.origin) {
  const channel = currentDashboardChannel();
  const environment = channelEnvironment(channel);
  const origin = environment ? environmentOrigin(environment) : null;
  const previewFallback = 'https://beta-nicx-router-monitor.nicx.workers.dev';
  const hosted = origin !== null && (pageOrigin === origin || (environment === 'beta' && pageOrigin === previewFallback));
  const officialHost = pageOrigin === environmentOrigin('beta') || pageOrigin === environmentOrigin('production') || pageOrigin === previewFallback;
  const api = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || '';
  const sameWorker = !api || api === pageOrigin;
  const [verification, setVerification] = useState<Verification>('checking');
  useEffect(() => {
    if (!hosted || !sameWorker) return;
    const controller = new AbortController();
    void boundedFetch('/api/v2/environment', { signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store' })
      .then(async response => {
        const actual = response.ok ? parseEnvironmentMarker(await response.json()) : null;
        if (!controller.signal.aborted) setVerification(actual === null ? 'unavailable' : actual === environment ? 'matched' : 'mismatch');
      })
      .catch(() => { if (!controller.signal.aborted) setVerification('unavailable'); });
    return () => controller.abort();
  }, [hosted, environment, sameWorker]);

  // A hosted credential mutation is allowed only after the matching Worker
  // identifies its environment. Local development/fixture behavior is retained;
  // this is presentation defense-in-depth, not the server authorization gate.
  return {channel, environment, origin, hosted, sameWorker, verification,
    credentialsBlocked: officialHost && (!hosted || !sameWorker || verification !== 'matched')};
}

export function EnvironmentGuidance({state}: {state: ReturnType<typeof useEnvironmentVerification>}) {
  const {channel, environment, origin, hosted, sameWorker, verification} = state;
  if (!environment || !origin) return <p className="notice warn">Dashboard release channel is unspecified. Destination verification is unavailable. Verify the destination before creating or copying a router credential.</p>;
  const destination = environmentLabel(environment);
  return <section aria-label="Telemetry environment" className="ui04-environment">
    <div className="ui04-environment-head"><div><strong>{destination} environment</strong><p className="small muted">{channel} release channel</p></div><div><span className="small muted">Router destination</span><code>{origin}</code></div></div>
    <p role="status" className={state.credentialsBlocked?'notice warn':'small muted'}>{!hosted ? (state.credentialsBlocked?'Environment identity does not match the dashboard context. Credential actions are blocked.':'Environment identity is not verified on this page.') : !sameWorker ? 'The configured API does not match this Worker. Credential actions are blocked.' : verification === 'checking' ? 'Checking environment identity…' : verification === 'matched' ? 'Worker environment identity verified. This does not verify migrated data or destination readiness.' : verification === 'mismatch' ? 'Worker environment does not match this dashboard build. Do not create or transfer credentials.' : 'Worker environment identity unavailable. Credential actions remain blocked. Review unsaved local work before reloading to check again.'}</p>
    <p className="small muted ui04-environment-safety"><strong>Switching environments?</strong> Keep telemetry disabled until the approved transfer and queue reconciliation are complete. Obtain a fresh destination credential for the same device ID; never reuse the source credential or discard queued observations.</p><details className="ui04-disclosure"><summary>What transfers between release channels?</summary><div className="stack"><p className="small">Alpha and Beta share Beta; Stable uses Production.</p><p className="small">Compatible updates within the same environment retain the router binding and history.</p><p className="small">At Stable cutover, only retained telemetry from the actual Alpha/Beta usage interval is transferred; the imported V1 archive and earlier Beta snapshots are excluded.</p></div></details>
  </section>;
}
