// Offline test/reference inputs only. Never use this manifest to apply
// migrations to a hosted database or to infer an authorized release.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
export const fixtureLineage=JSON.parse(readFileSync(new URL('./fixture-lineage.json',import.meta.url),'utf8'));
const root=new URL('../../',import.meta.url);
export function verifyPinned(entry,bytes){
 if(createHash('sha256').update(bytes).digest('hex')!==entry.sha256)
  throw new Error('Immutable SQL fixture changed: '+entry.path);
 return bytes.toString('utf8');
}
export function pinnedSql(entry,{retired=false}={}){
 // Retired/intermediate inputs are always the exact historical Git blob.
 // Actual applied V1 and standalone ACL must still match the working tree.
 const bytes=retired?execFileSync('git',['show',entry.commit+':'+entry.path],{
   cwd:fileURLToPath(root),maxBuffer:16*1024*1024,timeout:15000,
 }):readFileSync(new URL(entry.path,root));
 return verifyPinned(entry,bytes);
}
export const actualV1=fixtureLineage.actual_v1;
export const standaloneAcl=fixtureLineage.standalone_acl;
export const historicalV1=[
 ...actualV1.map(entry=>({entry,retired:false})),
 ...fixtureLineage.intermediate_v1.map(entry=>({entry,retired:true})),
 {entry:standaloneAcl,retired:false},
];
export function historicalV1Sql(path){
 const item=historicalV1.find(x=>x.entry.path===path);
 if(!item)throw new Error('Unlisted historical migration: '+path);
 return pinnedSql(item.entry,{retired:item.retired});
}
export function prototypeSql(file){
 const entry=fixtureLineage.prototype.find(x=>x.path==='v2/schema/'+file);
 if(!entry)throw new Error('Unlisted prototype SQL: '+file);
 return pinnedSql(entry,{retired:true});
}
export const selectedV2=fixtureLineage.selected_v2;
export function selectedSql(file){
 if(!selectedV2.includes(file))throw new Error('Unlisted selected SQL: '+file);
 return readFileSync(new URL('v2/schema/'+file,root),'utf8');
}

// Corrected, never-deployed transitional variant; offline tests only.
const correctedIntermediate={
  "supabase/migrations/20261130043851_cpu_detail_observation_time.sql": "dedfe2d2356b738608d6b804b5bb1c7f5bb7c9cada1e0d2579eb441a9a8f5d4c",
  "supabase/migrations/20261130082525_audit_historical_integrity.sql": "fc95f15607bd8200481817097cc56ee8816d96d46c83b0cd37e97dfaf1146a52",
  "supabase/migrations/20261130144340_rollup_cpu_interval_statistics.sql": "2cc5fc23eda258ec637a582db04fb4d18dbf1385fd00ef2c16002991c0602b05",
  "supabase/migrations/20261130151419_compact_raw_observation_layout.sql": "799273aba3faa8f4a2ae3e2c5baa2acdd4ec29b951837a6e5f6568d69a809c30",
  "supabase/migrations/20261130152157_narrow_bounded_rollup_counts.sql": "ddd249725f1b256e0c01c68ef2e8e0ca4149502d47d337c7863ce0576ff870b0",
  "supabase/migrations/20261201084400_reconcile_observation_integrity.sql": "5d04fb448fd08dc7b41c7267aafe79e177743796059ced3674b3868ea37433c4",
  "supabase/migrations/20261201085000_align_frozen_history_statistics.sql": "c72b1f4ec933ee2faa99d6b8c939df3fa38ebbf0cabb22d08d2ecd9c2dfadb5f"
};
export function correctedV1Sql(path){
 const original=historicalV1Sql(path);
 if(!Object.hasOwn(correctedIntermediate,path))return original;
 return verifyPinned({path,sha256:correctedIntermediate[path]},readFileSync(new URL(path,root)));
}
