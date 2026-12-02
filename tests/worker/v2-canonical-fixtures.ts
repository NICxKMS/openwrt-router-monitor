import {MAX_BODY_BYTES,jsonStorageBytes} from '../../packages/shared/src/index';
import {batchV2Schema,type BatchV2,type ObservationV2} from '../../packages/shared/src/v2/wire';
const id=(n:number)=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
export const envelope=(items:ObservationV2[]):BatchV2=>({schema_version:2,device_id:id(1),boot_id:id(2),producer_id:id(3),batch_id:id(4),sent_uptime_ms:60000,items});
const base=(seq:number)=>({seq,source_ms:10000,policy_revision:1,interval_start_ms:null,observed_at:null,status:'valid' as const});
const log=(seq:number,message:string):ObservationV2=>({...base(seq),stream:'logs',detail:{severity:5,service:'kernel',message,count:19}});
const wifi=(seq:number):ObservationV2=>({...base(seq),stream:'wifi',detail:{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:24,signal_samples:24,signal_avg_dbm:-50,clients:Array.from({length:24},(_,i)=>({client_id:i.toString(16).padStart(32,'0'),rx_bytes:'18446744073709551615',tx_bytes:'9007199254740993',tx_retries:'20',tx_failed:'0',signal_dbm:-50,connected_s:'900',rx_rate_mbps:1200,tx_rate_mbps:100,interval_s:30,rx_bytes_delta:'9007199254740993',tx_bytes_delta:'9007199254740993',tx_retries_delta:'20',tx_failed_delta:'0'})),survey:{active_ms:'9007199254740993',busy_ms:'9007199254740992',frequency:5180,window_s:30,interval_busy_pct:45}}]},wifi_uptime_s:10}});
export function canonicalFixtures(){
 const core=envelope(Array.from({length:6},(_,i)=>({...base(i+1),stream:'traffic',interval_start_ms:0,values:{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}})));
 const expansion=envelope(Array.from({length:100},(_,i)=>log(i+1,'password=x '.repeat(40)+'x'.repeat(220))));
 const rich:ObservationV2[]=Array.from({length:8},(_,i)=>wifi(i+1));
 const maxItems:ObservationV2[]=[];
 for(let i=0;i<100;i++){
  const next=log(i+1,'normal event '+String(i)+' '+('x'.repeat(1024-14-String(i).length)));
  if(jsonStorageBytes(envelope([...maxItems,next]))>MAX_BODY_BYTES)break;
  maxItems.push(next);
 }
 // Fill the remaining bytes with one legal short message when possible.
 for(let n=1024;n>=1;n--){
  const next=log(maxItems.length+1,'x'.repeat(n));
  if(jsonStorageBytes(envelope([...maxItems,next]))<=MAX_BODY_BYTES){maxItems.push(next);break;}
 }
 const ids=['uplink:'+'8ecdb9ed411feb685580e8b25fcb1776','uplink:'+'270c0cb56d8ae53e52e0a1603e903a35','uplink:'+'541b7e37a3c60b5821e97f447f4464f6','uplink:'+'a5ea36f2bf727c5666bb73f67f855b64'];
 const scoped=Array.from({length:12},(_,i):ObservationV2=>{
  const partial=i%3===1,overflow=i%3===2;
  const rows=Object.fromEntries(ids.slice(0,partial?2:4).map((scope,n)=>[scope,{
   ifindex:n+1,rx_bytes_delta:overflow&&n===0?'18446744073709551615':'1',tx_bytes_delta:'0',
  }]));
  return {...base(i+1),stream:'traffic',interval_start_ms:0,status:partial||overflow?'partial':'valid',
   values:{rx_bytes_delta:partial||overflow?null:'4',tx_bytes_delta:partial?null:'0'},detail:{uplink_scope_ids:ids,uplinks:rows}};
 });
 const maxCount=envelope([...Array.from({length:100},(_,i)=>log(i+1,'bounded event '+i)),
  ...Array.from({length:16},(_,i):ObservationV2=>({...base(i+1),stream:'critical',detail:{severity:3,service:'kernel',message:'critical fixture '+i}})),...scoped]);
 const fixtures={core,rich:envelope(rich),max:envelope(maxItems),expansion,scoped:envelope(scoped),maxCount};
 for(const [name,body] of Object.entries(fixtures)){
  if(!batchV2Schema.safeParse(body).success)throw new Error('Invalid benchmark fixture '+name);
 }
 return fixtures;
}
