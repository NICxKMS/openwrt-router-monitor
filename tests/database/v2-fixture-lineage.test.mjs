import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixtureLineage,actualV1,standaloneAcl,historicalV1,historicalV1Sql,correctedV1Sql,pinnedSql,verifyPinned,prototypeSql,selectedV2,selectedSql} from './fixture-lineage.mjs';
test('historical and current schema fixtures use explicit separate lineages',()=>{
 assert.equal(actualV1.length,21);
 assert.equal(fixtureLineage.intermediate_v1.length,16);
 assert.equal(fixtureLineage.prototype.length,4);
 assert.equal(historicalV1.length,38);
 const paths=historicalV1.map(x=>x.entry.path);
 assert.equal(new Set(paths).size,38);
 assert.deepEqual(paths,[...paths].sort());
 assert.equal(actualV1.filter(x=>x.path===fixtureLineage.managed_cron).length,1);
 assert.ok(!actualV1.some(x=>x.path===standaloneAcl.path));
 for(const entry of [...actualV1,standaloneAcl]){
  assert.match(entry.commit,/^[a-f0-9]{40}$/);assert.match(entry.sha256,/^[a-f0-9]{64}$/);
  assert.ok(pinnedSql(entry).length);
 }
 for(const item of historicalV1.filter(x=>x.retired))assert.ok(pinnedSql(item.entry,{retired:true}).length);
 for(const entry of fixtureLineage.prototype)assert.ok(prototypeSql(entry.path.split('/').at(-1)).length);
 assert.deepEqual(selectedV2,['compact-runtime.sql','compact-billing.sql','compact-live.sql','compact-history.sql','compact-control.sql','compact-ingest.sql','compact-reclaim.sql']);
 for(const file of selectedV2)assert.ok(selectedSql(file).length);
 assert.throws(()=>selectedSql('foundation.sql'),/Unlisted selected/);
 assert.throws(()=>prototypeSql('compact-runtime.sql'),/Unlisted prototype/);
 assert.throws(()=>verifyPinned(actualV1[0],Buffer.from('changed')),/Immutable SQL fixture changed/);
});

test('corrected transitional SQL is separate from the immutable historical oracle',()=>{
 const changed=fixtureLineage.intermediate_v1.filter(x=>correctedV1Sql(x.path)!==historicalV1Sql(x.path));
 assert.equal(changed.length,7);
 for(const entry of actualV1)assert.equal(correctedV1Sql(entry.path),historicalV1Sql(entry.path));
 assert.equal(correctedV1Sql(standaloneAcl.path),historicalV1Sql(standaloneAcl.path));
});
