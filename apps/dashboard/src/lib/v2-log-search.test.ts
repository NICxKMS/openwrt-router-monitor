import {describe,it,expect,vi} from 'vitest';
import {scanRetainedLogs,matchLog,type LogPage,type LogRow,type LogCursor} from './v2-log-search';
const filter={text:'needle',service:'kernel',severity:'5'};
const row=(n:number,message='other',service='kernel',severity=5):LogRow=>({producer_key:'9007199254740993',seq:n,effective_at:new Date(Date.UTC(2026,11,1)+n*1000).toISOString(),clock_quality:2,status:1,event:{severity,service,message,count:1000000}});
const key=(r:LogRow):LogCursor=>({at:r.effective_at,producer:r.producer_key,seq:r.seq});
const page=(rows:LogRow[],more=false,revision='9007199254740995',epoch='7'):LogPage=>({reset_required:false,revision,retention_epoch:epoch,rows,has_more:more,cursor:rows.length?key(rows.at(-1)!):null});
const signal=()=>new AbortController().signal;
describe('bounded frozen retained event search',()=>{
 it('uses literal case-insensitive matching and independent severity/service filters',()=>{
  expect(matchLog(row(1,'NEEDLE','Kernel'),filter)).toBe(true);
  expect(matchLog(row(1,'needle','other'),filter)).toBe(false);
  expect(matchLog(row(1,'needle','kernel',4),filter)).toBe(false);
  expect(matchLog(row(1,'[a.*]'),{text:'[a.*]',service:'',severity:''})).toBe(true);
  expect(matchLog({...row(1),event:null},filter)).toBe(false);
 });
 it('searches beyond the first page, with at most five reads and exact pinned continuation',async()=>{
  const load=vi.fn(async(args:Record<string,unknown>)=>{
   const start=Number(args.p_after_seq??0)+1;
   const end=Math.min(start+99,501);
   return page(Array.from({length:end-start+1},(_,i)=>row(start+i,start+i===501?'needle':'other')),end<501);
  });
  const first=await scanRetainedLogs(load,filter,signal());
  expect(first).toMatchObject({rows:[],scanned:500,totalScanned:500});
  expect(load).toHaveBeenCalledTimes(5);
  expect(load.mock.calls[0][0]).toEqual({p_limit:100});
  expect(load.mock.calls[1][0]).toMatchObject({p_limit:100,p_snapshot:'9007199254740995',p_epoch:'7',p_after_producer:'9007199254740993',p_after_seq:100});
  const next=await scanRetainedLogs(load,filter,signal(),first.next);
  expect(next).toMatchObject({rows:[row(501,'needle')],next:null,scanned:1,totalScanned:501});
  expect(load).toHaveBeenCalledTimes(6);
 });
 it('discards earlier matches when retention invalidates a frozen scan',async()=>{
  const load=vi.fn().mockResolvedValueOnce(page([row(1,'needle')],true)).mockResolvedValueOnce({reset_required:true,revision:'9007199254740996',retention_epoch:'8'});
  expect(await scanRetainedLogs(load,filter,signal())).toEqual({reset:true,rows:[],scanned:0,totalScanned:0,revision:'9007199254740996',epoch:'8',next:null});
 });
 it('refuses revision drift, stuck cursors, unordered rows and oversized pages',async()=>{
  await expect(scanRetainedLogs(vi.fn().mockResolvedValueOnce(page([row(1)],true)).mockResolvedValueOnce(page([row(2)],false,'8')),filter,signal())).rejects.toThrow(/snapshot changed/);
  await expect(scanRetainedLogs(vi.fn().mockResolvedValue(page([row(1)],true)),filter,signal())).rejects.toThrow(/order/);
  await expect(scanRetainedLogs(vi.fn().mockResolvedValue(page([row(2),row(1)])),filter,signal())).rejects.toThrow(/order/);
  await expect(scanRetainedLogs(vi.fn().mockResolvedValue(page(Array.from({length:101},(_,i)=>row(i+1)))),filter,signal())).rejects.toThrow(/page/);
  await expect(scanRetainedLogs(vi.fn().mockResolvedValue(page([],true)),filter,signal())).rejects.toThrow(/cursor/);
 });
 it('distinguishes microsecond timestamps even where sequence order differs',async()=>{
  const a={...row(20),effective_at:'2026-12-01T00:00:00.000001+00:00'},b={...row(1),effective_at:'2026-12-01T00:00:00.000002Z'};
  const result=await scanRetainedLogs(vi.fn().mockResolvedValue(page([a,b])),filter,signal());
  expect(result.scanned).toBe(2);
 });
 it('fails closed on invalid owner effective_at or continuation civil timestamps before advancing a frozen scan',async()=>{
  for(const invalid of ['2026-02-30T00:00:01Z','2026-04-31T00:00:01+05:30','2026-12-06T00:00:01','2026-12-06T00:00:01+24:00']){
   const malformed={...row(1,'needle'),effective_at:invalid},load=vi.fn().mockResolvedValue(page([malformed]));
   await expect(scanRetainedLogs(load,filter,signal())).rejects.toThrow(/Invalid log history order/);
   expect(load).toHaveBeenCalledTimes(1);
   const cursor={cursor:{at:invalid,producer:'9007199254740993',seq:1},revision:'9',epoch:'10',scanned:1};
   const untouched=vi.fn();
   await expect(scanRetainedLogs(untouched,filter,signal(),cursor)).rejects.toThrow(/Invalid log search continuation/);
   expect(untouched).not.toHaveBeenCalled();
  }
 });
 it('accepts authentic leap-day microsecond offset chronology without collapsing correct cursors',async()=>{
  const first={...row(9,'needle'),effective_at:'2024-02-29T05:30:00.000001+05:30'};
  const second={...row(1,'needle'),effective_at:'2024-02-29T00:00:00.000002Z'};
  const got=await scanRetainedLogs(vi.fn().mockResolvedValue(page([first,second])),filter,signal());
  expect(got.rows).toEqual([first,second]);
  expect(got.scanned).toBe(2);
 });
 it('stops on cancellation before a continuation read',async()=>{
  const controller=new AbortController();
  const load=vi.fn(async()=>{controller.abort();return page([row(1)],true);});
  await expect(scanRetainedLogs(load,filter,controller.signal)).rejects.toThrow();
  expect(load).toHaveBeenCalledTimes(1);
 });
});
