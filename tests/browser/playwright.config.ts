import {defineConfig} from '@playwright/test';
const profile=process.env.NICX_PROFILE==='1';
export default defineConfig({
  testDir:'.',testMatch:'*.spec.ts',testIgnore:'v2-workspace.spec.ts',timeout:30000,use:{baseURL:profile?'http://127.0.0.1:4174':'http://127.0.0.1:4173',headless:true,launchOptions:process.env.NICX_CHROMIUM_PATH?{executablePath:process.env.NICX_CHROMIUM_PATH}:{}},
  webServer:{command:profile?'VITE_EXPERIMENTAL_V2=0 VITE_SUPABASE_URL=https://fixture.supabase.co VITE_SUPABASE_ANON_KEY=fixture-public-key VITE_MONITOR_CHANNEL=stable pnpm --filter @nicx/dashboard build && pnpm --filter @nicx/dashboard exec vite preview --host 127.0.0.1 --port 4174 --strictPort':'VITE_EXPERIMENTAL_V2=0 VITE_SUPABASE_URL=https://fixture.supabase.co VITE_SUPABASE_ANON_KEY=fixture-public-key VITE_MONITOR_CHANNEL=stable pnpm --filter @nicx/dashboard dev --port 4173',url:profile?'http://127.0.0.1:4174':'http://127.0.0.1:4173',reuseExistingServer:false,timeout:30000},
  projects:[{name:'desktop',use:{viewport:{width:1440,height:1000}}},{name:'mobile',use:{viewport:{width:390,height:844},isMobile:true,hasTouch:true}}],
});
