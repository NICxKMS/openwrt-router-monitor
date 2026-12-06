// @vitest-environment node
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {loadDashboardEnv} from './build-env';

let directory:string;
beforeEach(()=>{
 directory=mkdtempSync(join(tmpdir(),'nicx-config-fixture-'));
 vi.stubEnv('VITE_SUPABASE_URL','');
 vi.stubEnv('VITE_SUPABASE_ANON_KEY','');
 vi.stubEnv('VITE_API_URL','');
 vi.stubEnv('VITE_MONITOR_CHANNEL','');
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(directory,{recursive:true,force:true});});

describe('isolated browser build configuration',()=>{
 it('preserves missing configuration for the runtime setup view',()=>{
  expect(loadDashboardEnv('production',directory).VITE_SUPABASE_ANON_KEY).toBe('');
 });
 it('loads distinct development and production mode metadata from an isolated directory',()=>{
  vi.stubEnv('VITE_MONITOR_CHANNEL',undefined);
  writeFileSync(join(directory,'.env.development'),'VITE_MONITOR_CHANNEL=alpha\n');
  writeFileSync(join(directory,'.env.production'),'VITE_MONITOR_CHANNEL=stable\n');
  expect(loadDashboardEnv('development',directory).VITE_MONITOR_CHANNEL).toBe('alpha');
  expect(loadDashboardEnv('production',directory).VITE_MONITOR_CHANNEL).toBe('stable');
  vi.stubEnv('VITE_MONITOR_CHANNEL','beta');
  expect(loadDashboardEnv('production',directory).VITE_MONITOR_CHANNEL).toBe('beta');
 });
 it('accepts synthetic public configuration and explicit channel',()=>{
  vi.stubEnv('VITE_SUPABASE_URL','https://fixture.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY','fixture-public-key');
  vi.stubEnv('VITE_MONITOR_CHANNEL','beta');
  const env=loadDashboardEnv('production',directory);
  expect(env.VITE_SUPABASE_ANON_KEY).toBe('fixture-public-key');
  expect(env.VITE_MONITOR_CHANNEL).toBe('beta');
 });
 it('rejects a synthetic inappropriate browser key without echoing it',()=>{
  const placeholder='sb_secret_fixture-not-a-credential';
  vi.stubEnv('VITE_SUPABASE_ANON_KEY',placeholder);
  expect(()=>loadDashboardEnv('production',directory)).toThrow('A secret Supabase key was assigned to a browser variable.');
  try{loadDashboardEnv('production',directory);}catch(error){expect(String(error)).not.toContain(placeholder);}
 });
});
