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
 let bytes;
 try{bytes=readFileSync(new URL(entry.path,root));}
 catch(error){
  if(!retired||error.code!=='ENOENT')throw error;
  // Historical reference only. Require the exact local object; never fetch
  // automatically or substitute the current branch. Future CI must retain it.
  bytes=execFileSync('git',['show',entry.commit+':'+entry.path],{
   cwd:fileURLToPath(root),maxBuffer:16*1024*1024,timeout:15000,
  });
 }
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
