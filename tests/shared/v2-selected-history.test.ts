import {it,expect} from 'vitest';
import {selectedHistorySchema,selectedServiceNames,selectedQueueIdentities} from '../../packages/shared/src/v2/selected-history';
const at='2026-12-02T10:00:00Z';
const row={producer_key:'9007199254740993',seq:1,source_ms:20000,interval_start_ms:null,effective_at:at,observed_at:null,clock_quality:2,status:2,policy_revision:1,revision:'12',values:null,event:null,detail_source_uptime_s:19};
const fence={revision:'12',retention_epoch:'1',generation:'9007199254740993'};
const page={reset_required:false,...fence,from:'2026-12-02T09:00:00Z',to:'2026-12-02T11:00:00Z',has_more:false,cursor:{at,producer:row.producer_key,seq:1}};
const service={cpu_pct:0,core_equivalent_pct:0,window_s:10,memory_bytes:0,memory_state:'active',verified_instances:1,memory_instances:1};
const servicePage={...page,stream:'process_memory',selectors:['dnsmasq','network'],rows:[{...row,selected:[service,null]}]};
const queue={interface:'wan',handle:'1:',kind:'cake',attachment:'root'};
const queueValue={bytes:'18446744073709551615',bandwidth_bps:1000000,rate_mode:'limited',capacity_estimate_bps:2000000,max_tin_avg_delay_ms:null,max_tin_peak_delay_ms:0};
const queuePage={...page,stream:'sqm',selectors:[queue],rows:[{...row,selected:[queueValue]}]};
it('preserves exact selected service and queue values, missing and reset states',()=>{
 expect(selectedHistorySchema.parse(servicePage)).toEqual(servicePage);
 expect(selectedHistorySchema.parse(queuePage)).toEqual(queuePage);
 expect(selectedHistorySchema.parse({...fence,reset_required:true})).toEqual({...fence,reset_required:true});
 expect(selectedHistorySchema.safeParse({...servicePage,rows:[],cursor:null}).success).toBe(true);
 expect(selectedHistorySchema.safeParse({...servicePage,rows:[{...row,selected:[{...service,memory_state:'partial',verified_instances:2},null]}]}).success).toBe(true);
});
it('shares the SQL identifier redaction boundary',()=>{
 for(const name of ['192.0.2.1','sb_secret_fixture','eyJfixture.fixture.fixture','nxd_'+'0'.repeat(64),'NXE_'+'F'.repeat(64)])expect(selectedServiceNames.safeParse([name]).success).toBe(false);
 for(const name of ['192.0.2.1','::1','aa:bb:cc:dd:ee:ff','token:fixture','cookie:'])expect(selectedQueueIdentities.safeParse([{...queue,interface:name}]).success).toBe(false);
 expect(selectedServiceNames.safeParse(['dnsmasq']).success).toBe(true);
 expect(selectedQueueIdentities.safeParse([queue]).success).toBe(true);
});
it('rejects malformed selectors, unbounded pages, extra details and rounded counters',()=>{
 for(const x of [[],['a','b','c'],['a','a'],['a/b'],['.'],['a'.repeat(81)]])expect(selectedServiceNames.safeParse(x).success).toBe(false);
 for(const x of [[],[queue,queue],[{...queue,extra:'x'}],[{...queue,interface:'..'}],[{...queue,handle:'invalid'}]])expect(selectedQueueIdentities.safeParse(x).success).toBe(false);
 for(const x of [
  {...servicePage,rows:[{...row,selected:[service]}]},
  {...servicePage,rows:[{...row,selected:[{...service,memory_instances:2},null]}]},
  {...servicePage,rows:[{...row,status:3,selected:[service,null]}]},
  {...servicePage,rows:[{...row,selected:[service,null],private:'fixture'}]},
  {...servicePage,cursor:{...page.cursor,seq:2}},
  {...servicePage,rows:[],has_more:true,cursor:null},
  {...servicePage,rows:Array(241).fill(servicePage.rows[0])},
  {...servicePage,from:'2026-11-01T00:00:00Z'},
  {...queuePage,rows:[{...row,selected:[{...queueValue,bytes:9007199254740992}]}]},
  {...queuePage,rows:[{...row,selected:[{...queueValue,bytes:'18446744073709551616'}]}]},
  {...fence,reset_required:true,rows:[]},
 ])expect(selectedHistorySchema.safeParse(x).success).toBe(false);
});
