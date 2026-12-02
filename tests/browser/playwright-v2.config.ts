import {defineConfig} from '@playwright/test';
import base from './playwright.config';
export default defineConfig({...base,testMatch:'v2-workspace.spec.ts',testIgnore:[],use:{...base.use,baseURL:'http://127.0.0.1:4187'},webServer:{command:'VITE_EXPERIMENTAL_V2=1 VITE_SUPABASE_URL=https://fixture.supabase.co VITE_SUPABASE_ANON_KEY=fixture-public-key pnpm --filter @nicx/dashboard dev --port 4187',url:'http://127.0.0.1:4187',reuseExistingServer:false,timeout:30000}});
