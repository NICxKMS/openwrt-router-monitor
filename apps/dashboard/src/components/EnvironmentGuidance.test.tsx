// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { EnvironmentGuidance, useEnvironmentVerification } from './EnvironmentGuidance';
import { Brand } from './Brand';

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function Fixture(){return <EnvironmentGuidance state={useEnvironmentVerification()}/>;}
it.each([['alpha','Beta','beta.router.nicx.me'],['beta','Beta','beta.router.nicx.me'],['stable','Production','router.nicx.me']] as const)(
  'shows %s build and %s target without claiming readiness', (channel,label,host) => {
    vi.stubEnv('VITE_MONITOR_CHANNEL',channel);
    render(<><Brand/><Fixture/></>);
    expect(screen.getByText(label+' · '+channel+' build')).toBeTruthy();
    expect(screen.getByText('https://'+host)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('not verified');
    expect(screen.getByText(/only retained telemetry from the actual Alpha\/Beta usage interval/)).toBeTruthy();
  }
);
it('does not guess a production environment for an unspecified build', () => {
  vi.stubEnv('VITE_MONITOR_CHANNEL','');
  render(<Fixture/>);
  expect(screen.getByText(/channel is unspecified/)).toBeTruthy();
  expect(screen.queryByText('https://router.nicx.me')).toBeNull();
});

it.each([['beta','matched',false],['production','mismatch',true],['invalid','unavailable',true]] as const)(
  'checks the hosted environment marker %s before credential actions', async (marker,state,blocked) => {
    vi.stubEnv('VITE_MONITOR_CHANNEL','beta');
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({schema_version:2,environment:marker})));
    vi.stubGlobal('fetch',fetcher);
    const {result}=renderHook(()=>useEnvironmentVerification('https://beta.router.nicx.me'));
    expect(result.current.credentialsBlocked).toBe(true);
    await waitFor(()=>expect(result.current.verification).toBe(state));
    expect(result.current.credentialsBlocked).toBe(blocked);
    expect(fetcher).toHaveBeenCalledWith('/api/v2/environment',expect.objectContaining({credentials:'omit',redirect:'error',cache:'no-store'}));
    expect(fetcher.mock.calls[0][1].headers).toBeUndefined();
  }
);
it('blocks credential changes on a mismatched official dashboard origin without a request', () => {
  vi.stubEnv('VITE_MONITOR_CHANNEL','stable');
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  const {result}=renderHook(()=>useEnvironmentVerification('https://beta.router.nicx.me'));
  expect(result.current.credentialsBlocked).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
});

it('verifies the named Beta Preview Worker without changing the canonical router destination', async () => {
  vi.stubEnv('VITE_MONITOR_CHANNEL','alpha');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({schema_version:2,environment:'beta'}))));
  const {result}=renderHook(()=>useEnvironmentVerification('https://beta-nicx-router-monitor.nicx.workers.dev'));
  await waitFor(()=>expect(result.current.credentialsBlocked).toBe(false));
  expect(result.current.origin).toBe('https://beta.router.nicx.me');
});
it('blocks a cross-origin API configuration even if the page origin matches the channel', () => {
  vi.stubEnv('VITE_MONITOR_CHANNEL','beta');
  vi.stubEnv('VITE_API_URL','https://router.nicx.me');
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  const {result}=renderHook(()=>useEnvironmentVerification('https://beta.router.nicx.me'));
  expect(result.current.credentialsBlocked).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
});

it('keeps cross-environment safety instructions visible without opening release detail',()=>{
 vi.stubEnv('VITE_MONITOR_CHANNEL','stable');
 render(<Fixture/>);
 const caution=screen.getByText(/Keep telemetry disabled until the approved transfer/);
 expect(caution.closest('details')).toBeNull();
 expect(caution.textContent).toContain('never reuse the source credential or discard queued observations');
 const scope=screen.getByText('What transfers between release channels?').closest('details');
 expect(scope?.open).toBe(false);
});
