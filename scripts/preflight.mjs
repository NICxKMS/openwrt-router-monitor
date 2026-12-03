import {existsSync,readFileSync} from 'node:fs';
import {loadDashboardEnv} from '../apps/dashboard/build-env.ts';
import {actualV1,standaloneAcl,pinnedSql,selectedV2,selectedSql} from '../tests/database/fixture-lineage.mjs';
// Historical SQL is verified through the explicit immutable lineage below,
// not treated as an active install prerequisite.
const required=['apps/worker/wrangler.jsonc','apps/worker/src/v2.ts','apps/dashboard/src/App.tsx','openwrt/nicx-telemetry/src/daemon-main.c','openwrt/nicx-telemetry/Makefile','openwrt/luci-app-nicx-telemetry/Makefile'];
let failed=false;
// Keep immutable installed-lineage fixtures and the selected native schema
// available independently. This validates source files, not hosted readiness.
try{
 const order=['compact-runtime.sql','compact-billing.sql','compact-live.sql','compact-history.sql','compact-control.sql','compact-ingest.sql','compact-reclaim.sql'];
 if(actualV1.length!==21||JSON.stringify(selectedV2)!==JSON.stringify(order))throw new Error('Unexpected historical lineage or selected schema order');
 for(const entry of [...actualV1,standaloneAcl])pinnedSql(entry);
 for(const name of selectedV2)if(!selectedSql(name).trim())throw new Error('Empty selected schema: '+name);
}catch(error){console.error(error.message);failed=true;}
for(const path of required){if(!existsSync(path)){console.error('Missing project file:',path);failed=true;}}
for(const mode of ['development','production']){
 try{loadDashboardEnv(mode);}catch(error){console.error(error.message);failed=true;}
}
const config=readFileSync('apps/worker/wrangler.jsonc','utf8');
if(/SUPABASE_SECRET_KEY\s*["']?\s*:/.test(config)){console.error('Privileged database credentials must be Worker secrets.');failed=true;}
console.log(failed?'Preflight failed.':'Project file and environment separation checks passed. This does not provision or contact cloud resources.');
process.exit(failed?1:0);
