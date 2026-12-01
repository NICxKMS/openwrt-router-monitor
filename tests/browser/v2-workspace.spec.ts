import {test,expect} from '@playwright/test';

test('V2 owner workspace keeps data and controls separate from V1',async({page})=>{
 const owner='00000000-0000-4000-8000-000000000001',device='10000000-0000-4000-8000-000000000001',diag='20000000-0000-4000-8000-000000000001';
 const now=new Date().toISOString();
 const health={coverage:{version:1,streams:{traffic:[2,1,3,0,4,1]}},local_loss_count:5,skipped_slots:2,server_rejected_count:4,reader_dropped_occurrences:null,queue_allocated_kb:16,adaptive_active:0,source_uptime_s:10};
 const user={id:owner,aud:'authenticated',role:'authenticated',email:'fixture@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:now};
 const token=['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',Buffer.from(JSON.stringify({sub:owner,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)})).toString('base64url'),'fixture-signature'].join('.');
 const paths:string[]=[];const errors:string[]=[];let cancelled=false;let settingsWrites=0;let deltaReads=0;
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const r=route.request(),path=new URL(r.url()).pathname;
  let data:unknown=[];
  if(path.includes('/auth/v1/token'))data={access_token:token,refresh_token:'fixture-refresh-token',token_type:'bearer',expires_in:3600,user};
  else if(path.includes('/auth/v1/user'))data=user;
  else if(path.includes('/rest/v1/')){
   paths.push(path);
   expect(r.headers()[r.method()==='POST'?'content-profile':'accept-profile']).toBe('monitor_v2');
   if(path.endsWith('/devices'))data=[{id:device,name:'V2 fixture router'}];
   else if(path.endsWith('/device_live'))data={active_producer_key:1,commit_revision:2,state_revision:2,retention_epoch:0,last_active_receipt_at:now,summary:{cpu:{revision:'2',source_ms:10000,effective_at:now,status:1,clock_quality:2,values:{cpu_pct:25,load1:1}},agent_health:{revision:'2',source_ms:10000,effective_at:now,status:2,clock_quality:1,values:null}}};
   else if(path.endsWith('/collector_latest'))data=new URL(r.url()).searchParams.get('stream_id')==='eq.17'?{detail:health,values_json:null,effective_at:now}:{detail:{cores:[25,26]},values_json:{cpu_pct:25},effective_at:now};
   else if(path.endsWith('/rpc/observation_detail'))data={wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:1,clients:[{client_id:'a'.repeat(32),signal_dbm:-45}],survey:{}}]},wifi_uptime_s:10};
   else if(path.endsWith('/rpc/current_structure'))data={timezone:{payload:{zone:'Asia/Kolkata'}}};
   else if(path.endsWith('/rpc/raw_history')){
    const args=r.postDataJSON();
    if(args.p_since){deltaReads++;data={reset_required:false,revision:'3',retention_epoch:'0',has_more:false,rows:[{producer_key:'1',seq:2,effective_at:now,clock_quality:2,status:1,values:{cpu_pct:40}}]};}
    else data={reset_required:false,revision:'2',retention_epoch:'0',has_more:false,rows:[{producer_key:'1',seq:1,effective_at:now,clock_quality:2,status:1,values:{cpu_pct:25},...(args.p_stream==='logs'?{event:{severity:5,service:'kernel',message:'fixture log',count:3}}:{})}]};
   }else if(path.endsWith('/rpc/rollup_history'))data={reset_required:false,revision:'2',retention_epoch:'0',rows:[{bucket:now,mean:25,min:10,max:40,count:2,sample_count:2}]};
   else if(path.endsWith('/alert_rules'))data=[];
   else if(path.endsWith('/alert_incidents'))data=[];
  }
  await route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(data)});
 });
 await page.route('**/api/v2/**',async route=>{
  const r=route.request(),url=new URL(r.url()),path=url.pathname;let data:unknown={ok:true};
  if(path.endsWith('/monthly-usage')){
   const mode=url.searchParams.get('mode'),billing=mode==='billing_cycle';
   const totals={rx_bytes_exact:'1000000000',tx_bytes_exact:'500000000',rx_possible_additional:null,tx_possible_additional:null,unallocated_all_retained:{rx_bytes:null,tx_bytes:null},rx_reported_interval_ms:'7200000',tx_reported_interval_ms:'3600000',rx_count:120,tx_count:60,wall_coverage:{elapsed_ms:'14400000',rx_observed_wall_ms:'7200000',tx_observed_wall_ms:'3600000',rx_unconfirmed_ms:'7200000',tx_unconfirmed_ms:'10800000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}};
   data={mode,scope:url.searchParams.get('scope')??'combined',start_date:billing?'2026-11-08':'2026-11-01',end_date:billing?'2026-12-08':'2026-12-01',start_at:'2026-11-01T00:00:00Z',end_at:'2026-12-01T00:00:00Z',previous_start_date:'2026-10-01',timezone:'Asia/Kolkata',billing_start_day:8,policy_revision:'1',quota_gb:1000,current:totals,previous:totals};
  }else if(path.endsWith('/billing-policy'))settingsWrites++;
  else if(path.endsWith('/diagnostic-requests'))data={requests:[{id:diag,kind:'system',expires_at:now,created_at:now,status:cancelled?'cancelled':'claimed',completed_at:null,producer_key:'1',result_seq:null}]};
  else if(path.endsWith('/cancel'))cancelled=true;
  else if(path.endsWith('/enrollment'))data={token:'nxe_'+'a'.repeat(64),expires_at:now};
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.route('**/api/v1/**',async route=>{throw new Error('Unexpected V1 API '+route.request().url());});
 await page.routeWebSocket('wss://fixture.supabase.co/**',socket=>socket.close());
 await page.goto('/');
 await page.getByLabel('Email address').fill('fixture@example.test');
 await page.getByLabel('Password',{exact:true}).fill('fixture-password');
 await page.getByRole('button',{name:/sign in/i}).click();
 await expect(page.getByRole('heading',{name:'Router Monitor V2'})).toBeVisible();
 await expect(page.getByText('25%',{exact:true})).toBeVisible();
 expect(paths.some(p=>p.endsWith('/collector_latest'))).toBe(false);
 await page.getByRole('button',{name:'View details'}).first().click();
 await expect(page.getByText(/"cores"/)).toBeVisible();
 await page.getByRole('button',{name:'View details'}).last().click();
 await expect(page.getByRole('heading',{name:'Reported data loss'})).toBeVisible();
 await expect(page.getByRole('row',{name:/WAN traffic/})).toBeVisible();
 await page.getByRole('button',{name:'History',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Historical telemetry'})).toBeVisible();
 await expect(page.getByText(/cpu pct: 25/)).toBeVisible();
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/cpu pct: 40/)).toBeVisible();
 await expect(page.getByText(/cpu pct: 25/)).toBeVisible();
 expect(deltaReads).toBeGreaterThan(0);
 await page.getByLabel('Resolution').selectOption('month');
 await expect(page.getByText(/Mean 25/)).toBeVisible();
 await page.getByLabel('Metric').selectOption('wifi');
 await expect(page.getByLabel('Resolution')).toHaveCount(0);
 await page.getByRole('button',{name:'View observation detail'}).click();
 await expect(page.getByRole('table',{name:'Wireless interfaces'})).toBeVisible();
 await page.getByRole('button',{name:'Logs',exact:true}).click();
 await expect(page.getByText(/fixture log/)).toBeVisible();
 await page.getByRole('button',{name:'Usage',exact:true}).click();
 await page.getByRole('button',{name:'Billing cycle',exact:true}).click();
 await expect(page.getByText(/2026-11-08 → 2026-12-08/)).toBeVisible();
 await expect(page.getByText('2.0 h',{exact:true})).toBeVisible();
 await expect(page.getByText('Download: 50.00% of elapsed wall time reported')).toBeVisible();
 await expect(page.getByText('Upload: 25.00% of elapsed wall time reported')).toBeVisible();
 await page.getByLabel('Traffic scope').selectOption('usbwan');
 await expect(page.getByText('2.0 h',{exact:true})).toBeVisible();
 await expect(page.getByText(/ISP quota:/)).toHaveCount(0);
 expect(settingsWrites).toBe(0);
 await page.getByRole('button',{name:'Diagnostics',exact:true}).click();
 await page.getByRole('button',{name:'Cancel request'}).click();
 await expect(page.getByText(/System · cancelled/)).toBeVisible();
 await page.getByRole('button',{name:'Alerts',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Threshold rules'})).toBeVisible();
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 await page.getByLabel('New router name').fill('Test router');
 await page.getByRole('button',{name:'Create V2 enrollment code'}).click();
 await expect(page.getByLabel('Enrollment code')).toHaveValue('nxe_'+'a'.repeat(64));
 await page.getByRole('button',{name:'Hide credential'}).click();
 await expect(page.getByLabel('Enrollment code')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(errors).toEqual([]);
});
