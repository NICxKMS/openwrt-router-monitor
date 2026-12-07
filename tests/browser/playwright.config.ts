import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const profile=process.env.NICX_PROFILE==='1';
export default defineConfig({
  testDir:'.',testMatch:'v2-workspace.spec.ts',timeout:30000,use:{baseURL:'http://127.0.0.1:4187',headless:true,launchOptions:process.env.NICX_CHROMIUM_PATH?{executablePath:process.env.NICX_CHROMIUM_PATH}:{}},
  webServer:{cwd:fileURLToPath(new URL('../..',import.meta.url)),command:profile?'VITE_SUPABASE_URL=https://fixture.supabase.co VITE_SUPABASE_ANON_KEY=fixture-public-key VITE_API_URL= VITE_MONITOR_CHANNEL=stable pnpm --filter @nicx/dashboard build --manifest && node tests/browser/production-fixture.mjs apps/dashboard/dist 4187':'VITE_SUPABASE_URL=https://fixture.supabase.co VITE_SUPABASE_ANON_KEY=fixture-public-key VITE_API_URL= VITE_MONITOR_CHANNEL=stable pnpm --filter @nicx/dashboard dev --port 4187 --strictPort',url:'http://127.0.0.1:4187',reuseExistingServer:false,timeout:60000},
  projects:[{name:'desktop',use:{viewport:{width:1440,height:1000}}},{name:'mobile',use:{viewport:{width:390,height:844},isMobile:true,hasTouch:true}},...(process.env.NICX_EXTRA_VIEWPORTS==='1'?[{name:'compact-desktop',use:{viewport:{width:1024,height:768}}},{name:'tablet',use:{viewport:{width:768,height:1024},hasTouch:true}},{name:'small-mobile',use:{viewport:{width:360,height:800},isMobile:true,hasTouch:true}},{name:'narrow',use:{viewport:{width:320,height:720},isMobile:true,hasTouch:true}},{name:'short-auth',grep:/Sign-in preserves/,use:{viewport:{width:390,height:500},isMobile:true,hasTouch:true}}]:[])],
});
