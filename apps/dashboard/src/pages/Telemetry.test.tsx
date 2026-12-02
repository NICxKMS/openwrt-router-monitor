// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '../lib/model';

const fixture = vi.hoisted(() => ({
  monitor: {} as Record<string, unknown>,
  clientNames: [] as { device_id: string; client_id: string; name: string }[],
  bandwidthDaily: [] as Row[],
  importedDays: [] as Row[],
  shaperHistory: [] as Row[],
  sparseReads: 0,
  orFilters: [] as string[],
}));

vi.mock('../lib/client', () => ({
  ownerApi: vi.fn(),
  db: {
    rpc: (name:string,args:{p_device_id:string;p_from?:string;p_through?:string;p_as_of?:string}) => {
      if(name==='billing_daily'){
        let data=fixture.bandwidthDaily.filter(r=>r.device_id===args.p_device_id&&String(r.day)>=String(args.p_from)&&String(r.day)<=String(args.p_through));
        const builder={order:()=>builder,range:(from:number,to:number)=>{data=data.slice(from,to+1);return builder;},then:(resolve:(v:unknown)=>unknown)=>Promise.resolve({data,error:null}).then(resolve)};
        return builder;
      }
      if(name!=='billing_usage')return Promise.resolve({data:null,error:null});
      const now=args.p_as_of?new Date(args.p_as_of):new Date(),config=(fixture.monitor.device as {config?:Row})?.config??{};
      const day=Number(config.billing_day??1);
      const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCDate()>=day?now.getUTCMonth():now.getUTCMonth()-1,day)).toISOString().slice(0,10);
      const end=now.toISOString().slice(0,10);
      const rows=fixture.bandwidthDaily.filter(r=>r.device_id===args.p_device_id&&String(r.day)>=start&&String(r.day)<=end);
      const totals=rows.length?[{role:'wan',rx_bytes:rows.every(r=>r.rx_bytes!=null)?rows.reduce((n,r)=>n+Number(r.rx_bytes),0):null,tx_bytes:rows.every(r=>r.tx_bytes!=null)?rows.reduce((n,r)=>n+Number(r.tx_bytes),0):null,uncertain_intervals:0}]:[];
      return Promise.resolve({data:{cycle_start:start,cycle_end:end,current:totals,previous:[]},error:null});
    },
    from: (table: string) => {
      if(table==='metric_samples')fixture.sparseReads++;
      let data: Row[] = table === 'client_names' ? fixture.clientNames : table === 'bandwidth_history_days' ? fixture.importedDays : table==='metric_samples'?fixture.shaperHistory:[];
      const builder = {
        select: () => builder,
        eq: (column: string, value: string) => {
          data = data.filter((row) => row[column] === value);
          return builder;
        },
        gte: (column: string, value: string) => {
          data = data.filter((row) => String(row[column]) >= value);
          return builder;
        },
        lte: (column: string, value: string) => {
          data = data.filter((row) => String(row[column]) <= value);
          return builder;
        },
        lt: (column: string, value: string) => {data=data.filter(row=>String(row[column])<value);return builder;},
        not: (column: string) => {if(column.startsWith('detail->>'))data=data.filter(row=>row[column.slice(9)]!=null);return builder;},
        or: (expression:string) => {
          fixture.orFilters.push(expression);
          const columns=expression.split(',').map(part=>{
            const match=/^detail->>(qdisc_uptime_s|connectivity_uptime_s)\.not\.is\.null$/.exec(part);
            if(!match)throw Error('Unexpected sparse history filter: '+part);
            return match[1];
          });
          data=data.filter(row=>columns.some(column=>row[column]!=null));return builder;
        },
        abortSignal: () => builder,
        order: () => builder,
        limit: (count: number) => {
          data = data.slice(0, count);
          return builder;
        },
        range: (from: number, to: number) => {
          data = data.slice(from, to + 1);
          return builder;
        },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve),
      };
      return builder;
    },
  },
}));

vi.mock('../lib/data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/data')>()),
  useMonitor: () => fixture.monitor,
}));

// Page tests verify telemetry around the chart. Canvas rendering runs in Playwright.
vi.mock('../components/Chart', () => ({ default: () => null }));

import { CPU, DNS, Internet, Memory, Network, WiFi } from './Telemetry';
import { Overview } from './Overview';
import { ActionProvider } from '../components/Actions';
import { Interfaces, HistoryChart } from '../components/Shared';
import { ProcessGroups } from '../components/ProcessGroups';
import { SectionIndex } from '../components/Workspace';

const sample = {
  uptime_s: 3600,
  cpu_pct: 42.5,
  load1: 0.75,
  mem_total_kb: 409600,
  mem_available_kb: 204800,
  temp_c: 58.2,
  rx_bytes_delta: 2500000,
  tx_bytes_delta: 500000,
  elapsed_s: 10,
  detail: {
    cpu: { cores: { cpu0: 40, cpu1: 45 } },
    thermal: [{ name: 'thermal_zone0', temp_c: 58.2 }],
    storage: { overlay: { total_kb: 102400, used_kb: 20480, available_kb: 81920 } },
    firewall: { conntrack_count: 320, conntrack_max: 65536, flow_offloading: true, flow_offloading_hw: false },
    services: { dnsmasq: true, 'https-dns-proxy': true, 'adblock-fast': true },
    service_checks: { firewall: 'nft_table_present', 'adblock-fast': 'procd_status_success' },
    capabilities: { psi: 'unavailable', wifi: 'available' },
    wifi: {
      available: true,
      country: 'IN',
      radios: [
        {
          name: 'phy1-ap0',
          stations: 1,
          frequency: 5180,
          width_mhz: 80,
          signal_avg_dbm: -52,
          rx_bytes: '1048576',
          tx_bytes: '2097152',
          survey: { active_ms: 1000, busy_ms: 150, noise_dbm: -95 },
          clients: [
            {
              client_id: 'salt_client_abc',
              signal_dbm: -52,
              rx_bytes: '1048576',
              tx_bytes: '2097152',
              tx_retries: 4,
              tx_failed: 0,
              rx_rate_mbps: 866.7,
              tx_rate_mbps: 780.0,
            },
          ],
        },
      ],
    },
    connectivity: {
      dns: { available: true, reachable: true, latency_ms: 14.5 },
    },
  },
  interfaces: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  fixture.clientNames = [{ device_id: 'dev-1', client_id: 'salt_client_abc', name: 'Workstation' }];
  fixture.bandwidthDaily = [];
  fixture.importedDays = [];
  fixture.shaperHistory = [];
  fixture.sparseReads = 0;
  fixture.orFilters = [];
  fixture.monitor = {
    device: { id: 'dev-1', name: 'JIDU6111', model: 'JioRouter AX6000', config: {} },
    latest: sample,
    history: [sample],
    openAlerts: [
      {
        id: 'alert-1',
        device_id: 'dev-1',
        rule_key: 'oom:boot-1',
        severity: 'critical',
        message: 'Kernel reported an out-of-memory event',
        opened_at: '2026-11-25T11:00:00Z',
        resolved_at: null,
        acknowledged_at: null,
      },
    ],
    range: { from: '2026-11-25T06:00:00Z', to: '2026-11-25T12:00:00Z', live: true, hours: 6 },
    zone: 'Asia/Kolkata',
    theme: 'dark',
    tick: 0,
    refreshAt: Date.now(),
    refresh: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('mounts only expanded process-member tables and keeps their readings current',async()=>{
 const groups=Array.from({length:32},(_,i)=>({
  name:'service-'+i,kind:'service',package:'pkg-'+i,count:2,pss_count:2,rss_kb:2048,pss_kb:1024,
  members:Array.from({length:2},(_,j)=>({pid:100+i*2+j,ppid:1,name:'member-'+i+'-'+j,rss_kb:1024,pss_kb:512,uss_kb:256})),
 }));
 const detail={process_groups:groups,process_accounting:{scanned:64,pss_measured:64,omitted:0,rss_kb:65536,measured_pss_kb:32768},package_dependencies:[{package:'pkg-0',running_dependencies:['pkg-1']}]};
 const disconnect=vi.fn(),observe=vi.fn();
 vi.stubGlobal('ResizeObserver',class{observe=observe;disconnect=disconnect;});
 try{
  const {container,rerender}=render(<ProcessGroups detail={detail}/>);
  const tableCount=()=>container.querySelectorAll('.process-group table').length;
  expect(container.querySelectorAll('.process-group')).toHaveLength(32);
  expect(tableCount()).toBe(0);
  expect(observe).not.toHaveBeenCalled();
  const first=container.querySelector('.process-group') as HTMLDetailsElement;
  fireEvent.click(first.querySelector('summary')!);
  await waitFor(()=>expect(tableCount()).toBe(1));
  expect(container.querySelectorAll('.process-group tbody tr')).toHaveLength(2);
  expect(container.querySelectorAll('.process-group tbody td')).toHaveLength(12);
  expect(within(first).getByText(/Combined measured PSS: 2 MiB/)).toBeInTheDocument();
  expect(within(first).getByText('member-0-0')).toBeInTheDocument();
  expect(observe).toHaveBeenCalledTimes(2);
  const updated=[{...groups[0],members:[{...groups[0].members[0],name:'updated-task'},groups[0].members[1]]},...groups.slice(1)];
  rerender(<ProcessGroups detail={{...detail,process_groups:updated}}/>);
  expect(first.open).toBe(true);
  expect(within(first).getByText('updated-task')).toBeInTheDocument();
  expect(tableCount()).toBe(1);
  fireEvent.click(first.querySelector('summary')!);
  await waitFor(()=>expect(tableCount()).toBe(0));
  expect(disconnect).toHaveBeenCalled();
  fireEvent.change(screen.getByRole('searchbox',{name:'Search services and processes'}),{target:{value:'member-31-1'}});
  expect(container.querySelectorAll('.process-group')).toHaveLength(1);
  expect(tableCount()).toBe(0);
  fireEvent.click(container.querySelector('.process-group summary')!);
  await screen.findByText('member-31-1');
  expect(tableCount()).toBe(1);
 }finally{vi.unstubAllGlobals();}
});

it('shows observation-weighted history summaries rather than averaging bucket means',()=>{
 fixture.monitor.history=[
  {...sample,cpu_pct:10,cpu_count:6,cpu_min:0,cpu_max:20,sample_count:6},
  {...sample,cpu_pct:100,cpu_count:1,cpu_min:100,cpu_max:100,sample_count:3},
 ];
 render(<CPU/>);
 const summaries=screen.getAllByLabelText('Window summary');
 const cpu=summaries.find(el=>el.textContent?.includes('7 valid samples'));
 expect(cpu).toBeDefined();
 expect(cpu).toHaveTextContent('Sample avg');
 expect(cpu).toHaveTextContent('22.9%');
 expect(cpu).toHaveTextContent('Min 0%');
 expect(cpu).toHaveTextContent('Max 100%');
});

it('shows CPU duration-weighted statistics separately and hides them when provenance is missing',()=>{
 fixture.monitor.history=[{...sample,cpu_pct:0,cpu_window_s:10,sample_count:1},{...sample,cpu_pct:90,cpu_window_s:30,sample_count:1}];
 const view=render(<CPU/>);
 expect(screen.getByText('Interval-weighted avg')).toHaveTextContent('67.5%');
 expect(screen.getByText('Sample avg')).toHaveTextContent('45%');
 expect(screen.getByText(/Summed duration is 40 s/)).toBeInTheDocument();
 fixture.monitor.history=[{...sample,cpu_pct:0,cpu_window_s:10,sample_count:1},{...sample,cpu_pct:90,sample_count:1}];
 view.rerender(<CPU/>);
 expect(screen.queryByText('Interval-weighted avg')).toBeNull();
 expect(screen.getByText('Sample avg')).toHaveTextContent('45%');
});

describe('structured telemetry views', () => {
  it('surfaces open alerts and core KPIs on Overview', () => {
    render(
      <ActionProvider>
        <Overview />
      </ActionProvider>,
    );
    expect(screen.getByRole('region', { name: 'Active alerts' })).toHaveTextContent('Kernel reported an out-of-memory event');
    expect(screen.getAllByText('42.5%').length).toBeGreaterThan(0);
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('↓ 2 Mbps')).toBeInTheDocument();
  });

  it('shows unknown alert state even without a cached list',()=>{
    fixture.monitor.openAlerts=[];fixture.monitor.alertsAvailable=false;
    render(<ActionProvider><Overview/></ActionProvider>);
    expect(screen.getByText(/Alert status unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/0 open alerts/)).toBeNull();
  });

  it('extracts associated Wi-Fi stations from radio clients and joins friendly names', async () => {
    render(<WiFi />);
    expect(screen.getAllByText('5 GHz').length).toBeGreaterThan(0);
    expect(screen.getByText('5,180 MHz · 80 MHz')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Workstation')).toBeInTheDocument());
    expect(screen.getAllByText('-52 dBm').length).toBeGreaterThan(0);
  });

  it('shows CAKE traffic classes with zero marks and unavailable delays',()=>{
    fixture.monitor.latest={...sample,detail:{...sample.detail,cake_tins_uptime_s:10,cake_tins:{
      queue_count:1,reported_count:1,queues:[{interface:'wan',handle:'1:',tins:[{name:'Best Effort',packets:'12',bytes:'4096',drops:'2',ecn_marks:'0',avg_delay_ms:0.5,peak_delay_ms:null}]}]
    }}};
    render(<Network/>);
    const panel=within(screen.getByRole('heading',{name:'CAKE traffic classes'}).closest('section')!);
    expect(panel.getByText('Best Effort')).toBeInTheDocument();
    expect(panel.getByText('0.5 ms')).toBeInTheDocument();
    expect(panel.getByText('4 KiB')).toBeInTheDocument();
    expect(panel.getByText('0')).toBeInTheDocument();
    expect(panel.getByText('—')).toBeInTheDocument();
  });

  it('compares SQM configured egress only with a unique root CAKE on the same interface',()=>{
    const config={queue_count:1,queues:[{section:'wan',interface:'wan',enabled:true,ingress_kbps:0,egress_kbps:30000,qdisc:'cake'}]};
    const q={kind:'cake',interface:'wan',handle:'1:',bandwidth_bps:25000000,rate_mode:'limited',attachment:'root'};
    fixture.monitor.latest={...sample,detail:{...sample.detail,sqm_config_status:'observed',sqm_config:config,qdiscs:[q,{...q,interface:'ifb4wan',bandwidth_bps:99000000},{...q,handle:'2:',attachment:'parent',bandwidth_bps:10000000}]}};
    const {rerender}=render(<Network/>);
    const baseline=screen.getByRole('heading',{name:'SQM configuration baseline'}).closest('section')!;
    expect(within(baseline).getByText('Disabled')).toBeInTheDocument();
    expect(within(baseline).getByText('30 Mbps')).toBeInTheDocument();
    expect(within(baseline).getByText('25 Mbps')).toBeInTheDocument();
    expect(within(baseline).queryByText('99 Mbps')).not.toBeInTheDocument();
    fixture.monitor.latest={...sample,detail:{...sample.detail,sqm_config_status:'observed',sqm_config:config,qdiscs:[q,{...q,handle:'3:',bandwidth_bps:50000000}]}};
    rerender(<Network/>);
    expect(within(baseline).queryByText('25 Mbps')).not.toBeInTheDocument();
    expect(within(baseline).queryByText('50 Mbps')).not.toBeInTheDocument();
  });

  it('distinguishes reported WAN state from actual reachability and idle WireGuard peers',()=>{
    fixture.monitor.latest={...sample,detail:{...sample.detail,routing_status_uptime_s:10,routing_status:{status:'observed',total_interfaces:3,rows:[
      {interface:'wan',protocol:'dhcp',up:true,pending:false,default_ipv4:true,default_ipv6:false},
      {interface:'wan6',protocol:'dhcpv6',up:false,pending:true},
      {interface:'wg0',protocol:'wireguard',up:true,handshake_status:'observed',peers:3,peers_ever_handshaken:2,peers_recent_handshake:0}
    ]}}};
    render(<Internet/>);
    const panel=within(screen.getByRole('heading',{name:'WAN and VPN interface state'}).closest('section')!);
    expect(panel.getByText('Connecting')).toBeInTheDocument();
    expect(panel.getByText('IPv4: Yes · IPv6: No')).toBeInTheDocument();
    expect(panel.getByText('2 / 3 peers ever')).toBeInTheDocument();
    expect(panel.getByText('0 within 180 s')).toBeInTheDocument();
    expect(panel.getByText('Youngest: —')).toBeInTheDocument();
  });

  it('excludes unavailable connectivity results from measured reachability',()=>{
    fixture.monitor.latest={...sample,detail:{...sample.detail,connectivity:{ipv4:{available:true,reachable:true,latency_ms:20},ipv6:{available:false,reason:'probe_failed_or_incomplete'},gateway:{available:true,reachable:false,loss_pct:100}}}};
    render(<Internet/>);
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText('1 failed · 2 unavailable')).toBeInTheDocument();
    const panel=within(screen.getByRole('heading',{name:'Internet reachability'}).closest('section')!);
    expect(panel.getAllByText('Unavailable').length).toBeGreaterThan(0);
    expect(panel.getByText('Failed')).toBeInTheDocument();
  });

  it('shows applied CAKE rate and selected queue history, not capacity as bandwidth',async()=>{
    const now=Date.now();
    const q={kind:'cake',interface:'ifb4wan',handle:'1:',bandwidth_bps:25000000,capacity_estimate_bps:90000000,rate_mode:'limited'};
    fixture.monitor.latest={...sample,detail:{...sample.detail,qdiscs:[q],qdisc_status:'observed',qdisc_uptime_s:3600}};
    fixture.monitor.range={from:new Date(now-3600000).toISOString(),to:new Date(now).toISOString(),live:true,hours:1};
    fixture.monitor.refreshAt=now;
    fixture.shaperHistory=[{device_id:'dev-1',boot_id:'boot1',effective_at:new Date(now-20000).toISOString(),uptime_s:3580,qdisc_uptime_s:3580,qdisc_status:'observed',qdiscs:[{...q,bandwidth_bps:20000000}]},
      {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(now-10000).toISOString(),uptime_s:3590,qdisc_uptime_s:3590,qdisc_status:'observed',qdiscs:[q]}];
    render(<Network/>);
    const card=screen.getByRole('heading',{name:'SQM and queue disciplines'}).closest('section')!;
    expect(within(card).getByText('25 Mbps')).toBeInTheDocument();
    expect(within(card).getByText('90 Mbps')).toBeInTheDocument();
    expect(fixture.sparseReads).toBe(0);
    fireEvent.click(screen.getByRole('button',{name:'Load SQM history'}));
    await waitFor(()=>expect(screen.getByLabelText('CAKE queue history')).toBeInTheDocument());
    expect(fixture.sparseReads).toBe(1);
    const summary=screen.getByText('Observed minimum').closest('.chart-summary')! as HTMLElement;
    expect(within(summary).getByText('20 Mbps')).toBeInTheDocument();
    expect(within(summary).getByText('25 Mbps')).toBeInTheDocument();
    expect(fixture.orFilters).toEqual(['detail->>qdisc_uptime_s.not.is.null,detail->>connectivity_uptime_s.not.is.null']);
    fireEvent.click(screen.getByRole('button',{name:'Close SQM history'}));
    expect(screen.queryByLabelText('CAKE queue history')).not.toBeInTheDocument();
  });

  it('shows last observed PHY metadata without presenting it as fixed capability',()=>{
    const radio=sample.detail.wifi.radios[0];
    fixture.monitor.latest={...sample,detail:{...sample.detail,wifi:{...sample.detail.wifi,radios:[{...radio,clients:[{...radio.clients[0],rx_phy:'HE/MCS11/NSS2/80MHz/GI1',tx_phy:'VHT/MCS9/NSS2/80MHz/short-GI'}]}]}}};
    render(<WiFi/>);
    expect(screen.getByText('Rx HE · MCS11 · NSS2 · 80MHz · GI1')).toBeInTheDocument();
    expect(screen.getByText('Tx VHT · MCS9 · NSS2 · 80MHz · short-GI')).toBeInTheDocument();
  });

  it('shows observed Ethernet link settings separately from standard interface error counters',()=>{
    fixture.monitor.latest={...sample,detail:{...sample.detail,link_errors_uptime_s:10,link_errors:{status:'observed',total_interfaces:13,rows:[{interface:'wan',carrier:true,speed_mbps:1000,duplex:'full',rx_errors:'3',tx_carrier_errors:'0'},{interface:'br-lan',rx_errors:'0'}]}}};
    render(<Network/>);
    const panel=within(screen.getByRole('heading',{name:'Interface errors and Ethernet link'}).closest('section')!);
    expect(panel.getByText('1,000 Mbps')).toBeInTheDocument();
    expect(panel.getByText('full')).toBeInTheDocument();
    expect(panel.getByText('Showing 2 of 13 interfaces.')).toBeInTheDocument();
  });

  it('separates recent wireless transfer rates and retries from association totals',()=>{
    const radio=sample.detail.wifi.radios[0];
    fixture.monitor.latest={...sample,detail:{...sample.detail,wifi:{...sample.detail.wifi,radios:[{...radio,clients:[{...radio.clients[0],interval_s:20,rx_bytes_delta:'2500000',tx_bytes_delta:'500000',tx_retries_delta:'2',tx_failed_delta:'0'}]}]}}};
    render(<WiFi/>);
    expect(screen.getByText('1 Mbps / 0.2 Mbps')).toBeInTheDocument();
    expect(screen.getByText('Over 20 s')).toBeInTheDocument();
    expect(screen.getByText('2 / 0')).toBeInTheDocument();
    expect(screen.getByText('4 / 0')).toBeInTheDocument();
  });

  it('does not present lifetime survey counters as recent utilization', () => {
    render(<WiFi />);
    const label=screen.getByText('Recent channel busy');
    expect(label.parentElement?.querySelector('strong')?.textContent).toBe('—');
  });

  it('renders interval utilization with its actual observation window', () => {
    fixture.monitor.latest={...sample,detail:{...sample.detail,wifi:{...sample.detail.wifi,radios:[
      {...sample.detail.wifi.radios[0],survey:{frequency:5180,active_ms:'50000',busy_ms:'25000',window_s:30,interval_busy_pct:12}}
    ]}}};
    render(<WiFi />);
    const label=screen.getByText('Recent channel busy');
    expect(label.parentElement?.querySelector('strong')?.textContent).toMatch(/^12(?:\.0+)?%$/);
    expect(screen.getByText('Over 30 s')).toBeInTheDocument();
  });

  it.each([
    { reported: [0, undefined], expected: '—' },
    { reported: [2, -1], expected: '—' },
    { reported: [0, 0], expected: '0' },
    { reported: [1, 2], expected: '3' },
  ])('shows $expected associated stations for radio counts $reported', async ({ reported, expected }) => {
    fixture.monitor.latest = {
      ...sample,
      detail: {
        ...sample.detail,
        wifi: { ...sample.detail.wifi, radios: reported.map((stations, index) => ({ name: `wlan${index}`, stations })) },
      },
    };
    await act(async () => {
      render(<WiFi />);
    });
    const stationStat = screen.getByText('Associated stations', { selector: '.eyebrow' }).closest('.stat');
    expect(stationStat?.querySelector('strong')?.textContent).toBe(expected);
  });

  it('shows aggregate AdGuard Home statistics separately from DNS probes and clears failed observations',()=>{
    fixture.monitor.latest={...sample,detail:{...sample.detail,adguard_stats:{status:'observed',queries:100,blocked_filtering:25,blocked_pct:25,average_processing_ms:12.5}}};
    const {rerender}=render(<DNS/>);
    const panel=within(screen.getByRole('heading',{name:'AdGuard Home statistics'}).closest('section')!);
    expect(panel.getByText('100')).toBeInTheDocument();
    expect(panel.getByText('25%')).toBeInTheDocument();
    expect(panel.getByText('12.5 ms')).toBeInTheDocument();
    fixture.monitor.latest={...sample,detail:{...sample.detail,adguard_stats:{status:'authentication_required'}}};
    rerender(<DNS/>);
    expect(panel.getByText('Local authentication required')).toBeInTheDocument();
    expect(panel.queryByText('100')).not.toBeInTheDocument();
  });

  it('renders AdBlock Fast status from services and service_checks on DNS page', () => {
    render(<DNS />);
    expect(screen.getByText('Ad blocking (AdBlock Fast)')).toBeInTheDocument();
    expect(screen.getByText('Active (procd)')).toBeInTheDocument();
    expect(within(document.getElementById('section-dns-resolver-health')!).getByText('14.5 ms')).toBeInTheDocument();
  });

  it('renders structured thermal, overlay storage, and conntrack telemetry on CPU page', () => {
    render(<CPU />);
    expect(screen.getByText('/overlay')).toBeInTheDocument();
    expect(screen.getAllByText('320 / 65,536').length).toBeGreaterThan(0);
    expect(screen.getByText('fw4 table active')).toBeInTheDocument();
    expect(screen.getAllByText('58.2 °C').length).toBe(2);
    expect(within(document.getElementById('section-thermal-zones')!).queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText('58.2%')).not.toBeInTheDocument();
  });

  it('keeps omitted firewall offload flags as Unknown while showing explicit false as Disabled', () => {
    fixture.monitor = {
      ...fixture.monitor,
      latest: {
        ...sample,
        detail: {
          ...sample.detail,
          firewall: { conntrack_count: 100, conntrack_max: 65536, flow_offloading: false },
        },
      },
    };
    render(<CPU />);
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });

  it('loads monthly quota usage independently of the selected chart range', async () => {
    vi.setSystemTime(new Date('2026-01-31T12:00:00Z'));
    fixture.monitor.refreshAt = Date.now();
    const range = { from: '2026-01-31T06:00:00Z', to: '2026-01-31T12:00:00Z', live: false, hours: 6 };
    fixture.monitor = {
      ...fixture.monitor,
      device: { id: 'dev-1', name: 'JIDU6111', model: 'JioRouter AX6000', config: { monthly_quota_gb: 200, billing_day: 1 } },
      range,
    };
    fixture.bandwidthDaily = Array.from({ length: 31 }, (_, day) =>
      ['eth0', 'eth1', 'usb0', 'usb1'].map((name) => ({
        device_id: 'dev-1',
        day: `2026-01-${String(day + 1).padStart(2, '0')}`,
        interface_name: name,
        role: name.startsWith('eth') ? 'wan' : 'usbwan',
        rx_bytes: 900_000_000,
        tx_bytes: 100_000_000,
      })),
    ).flat();
    fixture.bandwidthDaily.push(
      { ...fixture.bandwidthDaily[0], day: '2025-12-31' },
      { ...fixture.bandwidthDaily[0], day: '2026-02-01' },
      { ...fixture.bandwidthDaily[0], device_id: 'dev-2' },
    );

    const { rerender } = render(<Network />);
    expect(await screen.findByText('124 GB used of 200 GB')).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Daily table view'),{target:{value:'interfaces'}});
    expect(await within(screen.getByRole('table',{name:'Daily internet usage'})).findAllByText('2026-01-31')).toHaveLength(4);
    expect(within(screen.getByRole('table',{name:'Daily internet usage'})).getAllByText('2026-01-30')).toHaveLength(4);
    fireEvent.change(screen.getByLabelText('Daily usage range'),{target:{value:'selected'}});
    await waitFor(()=>expect(within(screen.getByRole('table',{name:'Daily internet usage'})).queryByText('2026-01-30')).toBeNull());

    fixture.monitor.range = { ...range, from: '2026-01-30T12:00:00Z', hours: 24 };
    rerender(<Network />);
    await waitFor(() => expect(within(screen.getByRole('table',{name:'Daily internet usage'})).getAllByText('2026-01-30')).toHaveLength(4));
    expect(screen.getByText('124 GB used of 200 GB')).toBeInTheDocument();

    fixture.bandwidthDaily[0].rx_bytes = 1_900_000_000;
    fixture.monitor.tick = 1;
    rerender(<Network />);
    expect(screen.getByText('124 GB used of 200 GB')).toBeInTheDocument();
    vi.setSystemTime(new Date('2026-01-31T12:02:00Z'));
    rerender(<Network />);
    await act(async()=>{});
    expect(screen.getByText('124 GB used of 200 GB')).toBeInTheDocument();
    fixture.monitor.refreshAt = Date.now();
    fixture.monitor.tick = 2;
    rerender(<Network />);
    expect(await screen.findByText('125 GB used of 200 GB')).toBeInTheDocument();
  });

  it('separates speed and consumed traffic stats on Network without flashing quota loading on poll', async () => {
    vi.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    fixture.monitor.refreshAt = Date.now();
    fixture.monitor = {
      ...fixture.monitor,
      device: { id: 'dev-1', name: 'JIDU6111', model: 'JioRouter AX6000', config: { monthly_quota_gb: 200, billing_day: 1 } },
      history: [
        { ...sample, rx_bytes_delta: 5_242_880, tx_bytes_delta: 1_048_576, elapsed_s: 10 },
        { ...sample, rx_bytes_delta: 5_242_880, tx_bytes_delta: 1_048_576, elapsed_s: 10 },
      ],
    };
    fixture.bandwidthDaily = [{ device_id: 'dev-1', day: '2026-11-25', interface_name: 'eth0', role: 'wan', rx_bytes: 2_000_000_000, tx_bytes: 0 }];
    const { rerender } = render(<Network />);
    expect(await screen.findByText('2 GB used of 200 GB')).toBeInTheDocument();
    expect(screen.getAllByText('12 MiB').length).toBeGreaterThan(0);
    expect(screen.getByText('Approx. consumed in window')).toBeInTheDocument();
    expect(screen.getByText('Approx. downloaded (↓)')).toBeInTheDocument();
    expect(screen.getByText('Approx. uploaded (↑)')).toBeInTheDocument();
    expect(screen.getByText('Internet speed (Rx & Tx)')).toBeInTheDocument();
    expect(screen.getByText('Data consumed per interval')).toBeInTheDocument();

    fixture.monitor = { ...fixture.monitor, tick: 1 };
    rerender(<Network />);
    expect(screen.queryByText('Loading billing-cycle quota usage…')).toBeNull();
    expect(screen.getByText('2 GB used of 200 GB')).toBeInTheDocument();
  });

  it('shows a WAN-specific empty state when only LAN counters are reported', () => {
    fixture.monitor.latest = { ...sample, interfaces: [{ name: 'br-lan', role: 'lan' }] };
    render(<Interfaces wanOnly />);
    expect(screen.getByText('No WAN uplink counters reported')).toBeInTheDocument();
  });

  it('loads daily traffic past one API page and keeps incomplete current-day totals unavailable', async () => {
    vi.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    fixture.monitor.refreshAt = Date.now();
    fixture.monitor.range = {from: '2026-11-24T12:00:00Z', to: '2026-11-25T12:00:00Z', live: false, hours: 24};
    fixture.bandwidthDaily = Array.from({ length: 1000 }, (_, index) => ({
      device_id: 'dev-1', day: '2026-11-24', interface_name: `fixture-${index}`, role: 'wan', rx_bytes: 0, tx_bytes: 0,
    }));
    fixture.bandwidthDaily.push({
      device_id: 'dev-1', day: '2026-11-25', interface_name: 'fixture-last', role: 'wan', rx_bytes: 1024, tx_bytes: null,
    });
    render(<Network />);
    fireEvent.change(await screen.findByLabelText('Daily table view'),{target:{value:'interfaces'}});
    expect(await screen.findByText('fixture-last')).toBeInTheDocument();
    expect(screen.getByText('Rows 1–14 of 1001')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Next page: Daily internet usage'}));
    expect(screen.getByText('Rows 15–28 of 1001')).toBeInTheDocument();
    expect(screen.queryByText('fixture-last')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Previous page: Daily internet usage'}));
    expect(screen.getByText('fixture-last')).toBeInTheDocument();
    expect(screen.getByText('↓ 1 KiB · ↑ — · incomplete data')).toBeInTheDocument();
  });

  it('does not calculate a remaining allowance from one missing traffic direction',async()=>{
    vi.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    fixture.monitor.refreshAt = Date.now();
    fixture.monitor.device={id:'dev-1',name:'JIDU6111',config:{monthly_quota_gb:200}};
    fixture.bandwidthDaily=[{device_id:'dev-1',day:'2026-11-25',rx_bytes:2_000_000_000,tx_bytes:null}];
    render(<Network/>);
    await screen.findByText('Remaining allowance');
    expect(screen.getByText('Remaining allowance').parentElement?.textContent).toBe('Remaining allowance—');
    expect(screen.getByText('— used of 200 GB')).toBeInTheDocument();
  });

  it('hides the previous quota usage from the first render for another router', async () => {
    vi.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    fixture.monitor.refreshAt = Date.now();
    const router = { id: 'dev-1', name: 'JIDU6111', model: 'JioRouter AX6000', config: { monthly_quota_gb: 200 } };
    fixture.monitor.device = router;
    fixture.bandwidthDaily = [
      { device_id: 'dev-1', day: '2026-11-25', rx_bytes: 2_000_000_000, tx_bytes:0 },
      { device_id: 'dev-2', day: '2026-11-25', rx_bytes: 1_000_000_000, tx_bytes:0 },
    ];
    const commits: string[] = [];

    function QuotaRender() {
      const root = React.useRef<HTMLDivElement>(null);
      // Observe the DOM commit before useQuery's effect starts the next read.
      React.useLayoutEffect(() => {
        commits.push(root.current?.textContent ?? '');
      });
      return <div ref={root}><Network /></div>;
    }

    const { rerender } = render(<QuotaRender />);
    expect(await screen.findByText('2 GB used of 200 GB')).toBeInTheDocument();

    fixture.monitor.device = { ...router, id: 'dev-2', config: { monthly_quota_gb: 100 } };
    rerender(<QuotaRender />);
    expect(commits.at(-1)).toContain('— used of 100 GB');
    expect(await screen.findByText('1 GB used of 100 GB')).toBeInTheDocument();
  });
});

describe('deep system telemetry', () => {
  it('exposes the RAM counter difference and reservations as separate measurements', () => {
    fixture.monitor = {
      latest: { ...sample, detail: { ...sample.detail, memory: {
        accounting_kb: { total: 409600, free: 102400, counter_difference: 2048, measured_categories: 407552 },
        reservations: [
          { id: 'reservation-1', name: 'q6-region', bytes: 45088768, no_map: true },
          { id: 'reservation-2', name: 'q6-region', bytes: 1048576 },
        ],
        allocinfo: [{ name: 'drivers/net/ethernet/qualcomm/ppe/ppe.c:123', allocated_bytes: 4096, allocations: '2' }],
      } } },
      history: [], zone: 'Asia/Kolkata',
    };
    render(<Memory />);
    expect(screen.getByRole('row', { name: 'Unattributed / counter difference 2 MiB' })).toBeInTheDocument();
    expect(screen.getAllByText('q6-region')).toHaveLength(2);
    expect(screen.getByRole('row', { name: /ppe\.c:123 4 KiB 2/ })).toBeInTheDocument();
    expect(screen.getByText(/Not reported:.*Per-CPU memory/)).toBeInTheDocument();
  });

  it('shows observed memory pressure, signed slab changes and physical ZRAM independently', () => {
    fixture.monitor = { latest: { ...sample, detail: { ...sample.detail,
      memory_activity: { uptime_s: 3590, window_s: 30,
        vm: [{name:'oom_kill',total:4,delta:0,per_s:0},{name:'pgscan_direct',total:10,delta:null,per_s:null}],
        psi: [{resource:'memory',scope:'some',interval_pct:2.5,avg10:1,avg60:0.5}],
        slab: {unreclaimable_kb: 49152,unreclaimable_delta_kb:-2048,reclaimable_kb:10240,reclaimable_delta_kb:1024},
        swap: {total_kb:102400,free_kb:92160},
        zram: [{name:'zram0',original_bytes:10485760,compressed_bytes:2097152,allocated_bytes:4194304,effective_ratio:2.5}],
      },
    } }, history: [], zone: 'Asia/Kolkata' };
    render(<Memory />);
    const card=within(screen.getByRole('heading',{name:'Recent memory activity'}).closest('section')!);
    expect(card.getByText(/Measurement window: 30 s/)).toBeInTheDocument();
    expect(card.getByRole('row',{name:/At least one task stalled/})).toHaveTextContent('2.5%');
    expect(card.getByRole('row',{name:/^Unreclaimable slab/})).toHaveTextContent('-2 MiB');
    expect(card.getAllByRole('row',{name:/^Direct reclaim pages scanned/})[0]).toHaveTextContent('—');
    const zram=within(screen.getByRole('heading',{name:'ZRAM efficiency'}).closest('section')!);
    expect(zram.getByRole('row',{name:/^zram0/})).toHaveTextContent('10 MiB4 MiB2.5×');
  });

  it('keeps valid per-core modes when the aggregate interval is invalid', () => {
    fixture.monitor = { latest: { ...sample, detail: { ...sample.detail,
      cpu: { cores: { cpu0: 20 }, modes: {}, core_modes: { cpu0: [7, 0, 0, 80, 0, 0, 13, 0, 0, 0] } },
    } }, history: [], zone: 'Asia/Kolkata' };
    render(<CPU />);
    expect(screen.getByRole('row', { name: 'User — 7%' })).toBeInTheDocument();
  });

  it('shows worker elapsed time and distinguishes body totals from wire traffic',()=>{
    fixture.monitor.latest={...sample,detail:{...sample.detail,monitor_health_uptime_s:20,monitor_health:{
      workers:[{name:'wifi',state:'waiting',launched:4,completed:3,unrecorded_runs:1,exit_failures:1,exit_code:7,started_uptime_s:12,finished_uptime_s:14.5},{name:'process',state:'running',launched:1,completed:0,unrecorded_runs:0,exit_code:null}],
      attempted_body_bytes:4096,acknowledged_body_bytes_saved:1024,acknowledged_body_bytes:2048,successful_uploads:1,failed_uploads:2
    }}};
    render(<CPU/>);
    const panel=within(screen.getByRole('heading',{name:'Collector health'}).closest('section')!);
    expect(panel.getByText('2.5 s')).toBeInTheDocument();
    expect(panel.getByText('5.5 s')).toBeInTheDocument();
    expect(panel.getByText('Running')).toBeInTheDocument();
    expect(panel.getByText('Waiting')).toBeInTheDocument();
    expect(panel.getByText('Unrecorded completions')).toBeInTheDocument();
    expect(panel.getByText('4 KiB')).toBeInTheDocument();
    expect(panel.getByText('2 KiB')).toBeInTheDocument();
    expect(panel.getByText('Acknowledged compression savings')).toBeInTheDocument();
    expect(panel.getByText('1 KiB')).toBeInTheDocument();
    expect(panel.getByText(/not measured wire usage/)).toBeInTheDocument();
  });

  it('loads service history only on request and never presents partial memory as a complete total',async()=>{
    const now=Date.now();
    const service={name:'nicx-telemetry',cpu_pct:2,memory_bytes:2097152,memory_state:'active'};
    fixture.monitor.range={from:new Date(now-3600000).toISOString(),to:new Date(now).toISOString(),live:true,hours:1};
    fixture.monitor.refreshAt=now;
    fixture.shaperHistory=[
      {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(now-60000).toISOString(),uptime_s:3540,service_resources_uptime_s:3540,service_resources:{rows:[service]}},
      {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(now-30000).toISOString(),uptime_s:3570,service_resources_uptime_s:3570,service_resources:{rows:[{...service,memory_state:'partial',memory_bytes:104857600}]}}
    ];
    render(<Memory/>);
    expect(fixture.sparseReads).toBe(0);
    fireEvent.click(screen.getByRole('button',{name:'Load service history'}));
    const panel=within(screen.getByRole('heading',{name:'Recent service resource history'}).closest('section')!);
    await waitFor(()=>expect(panel.getByText(/minimum 2 MiB · maximum 2 MiB · 1 measurements/)).toBeInTheDocument());
    expect(fixture.sparseReads).toBe(1);
    fireEvent.click(panel.getByRole('button',{name:'Close service history'}));
    expect(panel.queryByLabelText('Service resource history')).not.toBeInTheDocument();
  });

  it('shows verified monitor CPU but does not claim a partial cgroup memory charge is complete',()=>{
    const service={name:'nicx-telemetry',cpu_pct:1.25,window_s:60,memory_bytes:4096,memory_state:'partial'};
    fixture.monitor.latest={...sample,detail:{...sample.detail,service_resources:{agent_membership_verified:true,rows:[service]}}};
    const {rerender}=render(<CPU/>);
    const panel=screen.getByRole('heading',{name:'Monitoring service overhead'}).closest('section')!;
    expect(within(panel).getByText('1.25%')).toBeInTheDocument();
    expect(within(panel).getByText('Partial controller coverage')).toBeInTheDocument();
    expect(within(panel).queryByText('4 KiB')).not.toBeInTheDocument();
    fixture.monitor.latest={...sample,detail:{...sample.detail,service_resources:{agent_membership_verified:false,rows:[service]}}};
    rerender(<CPU/>);
    expect(within(panel).getByText('Monitor service accounting unavailable')).toBeInTheDocument();
  });

  it('ranks native services by scanned PSS when charged memory is inactive and does not add the measurements', () => {
    fixture.monitor = { latest: { ...sample, detail: { ...sample.detail,
      service_resources: { reported_services: 2, discovered_services: 3, omitted_or_unverified: 1, rows: [
        { name: 'alpha', cpu_pct: 2, core_equivalent_pct: 8, memory_state: 'partial', memory_bytes: 10485760 },
        { name: 'zeta', cpu_pct: 1, core_equivalent_pct: 4, memory_state: 'inactive', memory_bytes: null },
      ] },
      process_groups: [
        { kind: 'service', name: 'alpha', count: 2, pss_count: 1, pss_kb: 2048 },
        { kind: 'service', name: 'zeta', count: 1, pss_count: 1, pss_kb: 4096 },
      ],
      service_resources_uptime_s: 3500,
    } }, history: [], zone: 'Asia/Kolkata' };
    render(<Memory />);
    const card=within(screen.getByRole('heading',{name:'Native service resources'}).closest('section')!);
    expect(card.getByText(/Ranked by PSS of scanned groups/)).toBeInTheDocument();
    expect(card.getAllByRole('row')[1]).toHaveTextContent('zeta');
    expect(card.getByRole('row',{name:/^alpha/})).toHaveTextContent('Partial controller coverage');
    expect(card.getByRole('row',{name:/^alpha/})).toHaveTextContent('2 MiB (partial)');
    expect(card.getByRole('row',{name:/^zeta/})).toHaveTextContent('Controller inactive');
    expect(card.getByText(/1 outside the reporting limit or not verified/)).toBeInTheDocument();
    fireEvent.change(card.getByRole('searchbox',{name:'Search native services'}),{target:{value:'alpha'}});
    expect(card.queryByRole('row',{name:/^zeta/})).not.toBeInTheDocument();
  });

  it('distinguishes runtime inactivity from compiled capability support', () => {
    fixture.monitor = { latest: { ...sample, detail: { ...sample.detail,
      kernel_capabilities: { service_memory:{compiled:'y',state:'inactive'}, psi:{compiled:'n',state:'not_compiled'} },
    } }, history: [], zone: 'Asia/Kolkata' };
    render(<CPU />);
    const card=within(screen.getByRole('heading',{name:'Collector capabilities'}).closest('section')!);
    fireEvent.click(card.getByText('Kernel accounting capabilities'));
    expect(card.getByRole('row',{name:'Service memory controller Built in Inactive'})).toBeInTheDocument();
    expect(card.getByRole('row',{name:'CPU pressure interface Disabled Not compiled'})).toBeInTheDocument();
  });

  it('shows per-core CPU states and task CPU independently of resident RAM', () => {
    fixture.monitor = {
      latest: { ...sample, detail: { ...sample.detail,
        cpu: { ...sample.detail.cpu, modes: { user: 10, idle: 70, softirq: 20 },
          core_modes: { cpu0: [7, 0, 0, 73, 0, 0, 20, 0, 0, 0] } },
        detail_uptime_s: 3500,
        processes_cpu: [{ name: 'ksoftirqd', pid: 9, cpu_pct: 12 }],
      } },
      history: [], zone: 'Asia/Kolkata',
    };
    render(<CPU />);
    expect(screen.getByText('CPU time by state')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'ksoftirqd 9 12%' })).toBeInTheDocument();
    const userCells = within(screen.getByRole('row', { name: /^User / })).getAllByRole('cell');
    expect(userCells.map(cell => cell.textContent)).toEqual(['User', '10%', '7%']);
    expect(screen.getByRole('row', { name: 'Low priority — 0%' })).toBeInTheDocument();
    expect(screen.getByTitle('Per-core CPU collector ran 100s before the latest core sample')).toBeInTheDocument();
  });
});

it('shows original UTC imports separately from the rolling local calendar and never adds their rows',async()=>{
  vi.setSystemTime(new Date('2026-11-29T16:00:00Z'));
  fixture.monitor.refreshAt=Date.now();
  fixture.monitor.range={from:'2026-11-29T10:00:00Z',to:'2026-11-29T16:00:00Z',live:true,hours:6};
  fixture.bandwidthDaily=[{device_id:'dev-1',day:'2026-11-28',interface_name:'wan',role:'wan',rx_bytes:200,tx_bytes:100}];
  fixture.importedDays=[{device_id:'dev-1',day:'2026-11-25',interface_name:'wan',role:'wan',rx_bytes:400,tx_bytes:80,coverage_s:600}];
  render(<Network/>);
  expect(await within(await screen.findByRole('table',{name:'Combined daily usage'})).findByText('2026-11-28')).toBeInTheDocument();
  expect(await screen.findByText('2026-11-25')).toBeInTheDocument();
  expect(screen.getByRole('heading',{name:'Imported daily usage (UTC)'})).toBeInTheDocument();
  expect(screen.getByText(/must not be added to it/)).toBeInTheDocument();
});

it('distinguishes missing calendar dates from zero traffic and labels the selected historical day',async()=>{
 vi.setSystemTime(new Date('2026-11-29T16:00:00Z'));
 fixture.monitor.refreshAt=Date.now();
 fixture.monitor.range={from:'2026-11-25T00:00:00Z',to:'2026-11-27T12:00:00Z',live:false,hours:60};
 fixture.bandwidthDaily=[{device_id:'dev-1',day:'2026-11-25',interface_name:'wan',role:'wan',rx_bytes:0,tx_bytes:0},{device_id:'dev-1',day:'2026-11-27',interface_name:'wan',role:'wan',rx_bytes:2048,tx_bytes:1024}];
 render(<Network/>);
 fireEvent.change(screen.getByLabelText('Daily usage range'),{target:{value:'selected'}});
 expect(await screen.findByText(/1 calendar day has no quarter-hour ledger observations/)).toBeInTheDocument();
 expect(screen.getByText('Selected day consumed')).toBeInTheDocument();
 expect(screen.getByText('2026-11-27 · ↓ 2 KiB · ↑ 1 KiB')).toBeInTheDocument();
});

it('shows the same current-cycle billing summary from Overview even while inspecting historical data',async()=>{
 vi.setSystemTime(new Date('2026-11-29T16:00:00Z'));
 fixture.monitor.refreshAt=Date.now();
 fixture.monitor.range={from:'2026-11-25T00:00:00Z',to:'2026-11-26T00:00:00Z',live:false,hours:24};
 fixture.monitor.device={id:'dev-1',name:'Router',config:{billing_day:1,monthly_quota_gb:200,billing_timezone:'UTC'}};
 fixture.bandwidthDaily=[{device_id:'dev-1',day:'2026-11-28',role:'wan',rx_bytes:60e9,tx_bytes:10e9}];
 render(<ActionProvider><Overview/></ActionProvider>);
 expect(screen.getByRole('heading',{name:'Historical vitals'})).toBeInTheDocument();
 const card=screen.getByRole('heading',{name:'Internet usage this cycle'}).closest('section')!;
 expect(await within(card).findByText('70 GB')).toBeInTheDocument();
 expect(within(card).getByText('of 200 GB')).toBeInTheDocument();
 expect(within(card).getByText(/independent of the selected history window/)).toBeInTheDocument();
 expect(within(card).getByRole('link',{name:/View quota and billing breakdown/})).toHaveAttribute('href','#Network/Billing%20cycle');
});

it('clears the previous billing cycle immediately on the next billing day',async()=>{
 vi.setSystemTime(new Date('2026-11-30T23:59:00Z'));
 fixture.monitor.refreshAt=Date.now();
 fixture.monitor.device={id:'dev-1',name:'Router',config:{billing_day:1,billing_timezone:'UTC',monthly_quota_gb:200}};
 fixture.bandwidthDaily=[{device_id:'dev-1',day:'2026-11-30',rx_bytes:70e9,tx_bytes:10e9}];
 const view=render(<Network/>);
 expect(await screen.findByText('80 GB used of 200 GB')).toBeInTheDocument();
 vi.setSystemTime(new Date('2026-12-01T00:01:00Z'));
 fixture.monitor.refreshAt=Date.now();
 fixture.bandwidthDaily=[{device_id:'dev-1',day:'2026-12-01',rx_bytes:1e9,tx_bytes:0}];
 view.rerender(<Network/>);
 expect(screen.queryByText('80 GB used of 200 GB')).toBeNull();
 expect(await screen.findByText('1 GB used of 200 GB')).toBeInTheDocument();
});


it('keeps resource investigation focused on RAM headroom and preserves advanced counters',()=>{
 fixture.monitor.latest={...sample,detail:{...sample.detail,processes:[{name:'fixture-task',pid:123,rss_kb:4096,pss_kb:2048}]}};
 render(<Memory/>);
 expect(screen.getByText('Available memory is the useful headroom.')).toBeVisible();
 expect(screen.getByText('OOM kills since boot')).toBeVisible();
 const advanced=screen.getByText('Kernel counters and pressure details').closest('details')!;
 expect(advanced.open).toBe(false);
 expect(advanced.querySelector('#section-kernel-memory-categories')).toBeTruthy();
 expect(screen.getByRole('checkbox',{name:'Show detailed PSS and swap columns'})).toBeVisible();
 expect(screen.queryByRole('columnheader',{name:'Swap PSS'})).toBeNull();
 fireEvent.click(screen.getByRole('checkbox',{name:'Show detailed PSS and swap columns'}));
 expect(screen.getByRole('columnheader',{name:'Swap PSS'})).toBeVisible();
});


it('ranks services by comparable PSS and switches to RSS if any group is only partially measured',()=>{
 const groups=[
  {name:'large-rss',kind:'service',count:2,pss_count:2,rss_kb:20000,pss_kb:4000,members:[{name:'fixture-member',pid:1}]},
  {name:'large-pss',kind:'service',count:1,pss_count:1,rss_kb:10000,pss_kb:8000,members:[]},
 ];
 fixture.monitor.latest={...sample,detail:{...sample.detail,process_accounting:{scanned:3,pss_measured:3,omitted:0},process_groups:groups}};
 const view=render(<Memory/>);
 expect(document.querySelector('.process-group .process-name strong')?.textContent).toBe('large-pss');
 expect(screen.getByRole('combobox',{name:'Sort by'})).toHaveValue('auto');
 expect(document.querySelectorAll('.process-group .table-wrap')).toHaveLength(0);
 fixture.monitor.latest={...sample,detail:{...sample.detail,process_accounting:{scanned:3,pss_measured:2,omitted:0},process_groups:[{...groups[0],pss_count:1},groups[1]]}};
 view.rerender(<Memory/>);
 expect(document.querySelector('.process-group .process-name strong')?.textContent).toBe('large-rss');
 expect(screen.getByText(/Ranked by resident RAM/)).toBeVisible();
});


it('combines WAN interface records by day without treating missing byte directions as zero',async()=>{
 vi.setSystemTime(new Date('2026-11-29T16:00:00Z'));
 fixture.monitor.refreshAt=Date.now();
 fixture.bandwidthDaily=[
  {device_id:'dev-1',day:'2026-11-28',interface_name:'wan',role:'wan',rx_bytes:1024,tx_bytes:1024},
  {device_id:'dev-1',day:'2026-11-28',interface_name:'usb',role:'usbwan',rx_bytes:2048,tx_bytes:1024},
  {device_id:'dev-1',day:'2026-11-27',interface_name:'wan',role:'wan',rx_bytes:1024,tx_bytes:null},
 ];
 render(<Network/>);
 const table=await screen.findByRole('table',{name:'Combined daily usage'});
 const day=within(table).getByText('2026-11-28').closest('tr')!;
 expect(within(day).getByText('5 KiB')).toBeVisible();
 const incomplete=within(table).getByText('2026-11-27').closest('tr')!;
 expect(within(incomplete).getAllByText('—')).toHaveLength(2);
 fireEvent.change(screen.getByLabelText('Daily table view'),{target:{value:'interfaces'}});
 expect(within(screen.getByRole('table',{name:'Daily internet usage'})).getAllByText('2026-11-28')).toHaveLength(2);
});

it('shows unknown Wi-Fi signals last and filters by reported radio band',async()=>{
 fixture.monitor.latest={...sample,detail:{...sample.detail,wifi:{radios:[
  {name:'phy0',frequency:2412,stations:2,clients:[{client_id:'unknown-client'},{client_id:'weak-client',signal_dbm:-85}]},
  {name:'phy1',frequency:5180,stations:1,clients:[{client_id:'strong-client',signal_dbm:-50}]},
 ]}}};
 render(<WiFi/>);
 const table=screen.getByRole('table',{name:'Associated stations'});
 expect(within(table).getAllByRole('row')[1]).toHaveTextContent('weak-client');
 expect(within(table).getAllByRole('row').at(-1)).toHaveTextContent('unknown-client');
 fireEvent.change(screen.getByLabelText('Filter wireless band'),{target:{value:'5 GHz'}});
 expect(within(table).getAllByRole('row')).toHaveLength(2);
 expect(within(table).getByText('strong-client')).toBeVisible();
});

it('distinguishes unavailable probes from failures and excludes failed lookup duration from latency',()=>{
 fixture.monitor.latest={...sample,detail:{...sample.detail,connectivity:{gateway:{reachable:true,latency_ms:1},ipv4:{available:false,reachable:false,latency_ms:999},dns:{reachable:false,latency_ms:3000}}}};
 render(<Internet/>);
 expect(screen.getByText('1 failed · 2 unavailable')).toBeVisible();
 expect(screen.queryByText('999 ms')).toBeNull();
 expect(screen.queryByText('3,000 ms')).toBeNull();
 expect(screen.getByText(/cause is not established/)).toBeVisible();
});

it('keeps the pressure shortcut available without a fast memory report',async()=>{
 render(<><SectionIndex sections={[[ 'Pressure','Memory pressure & VM counters' ]]}/><Memory/></>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Pressure'})).toBeEnabled());
 expect(screen.getByRole('heading',{name:'Slow pressure & VM snapshot'}).closest('section')?.id).toBe('section-memory-pressure-vm-counters');
});
it('falls back to slow OOM only if fast count is absent; zero is authoritative',()=>{
 const stat=()=>within(screen.getByText('OOM kills since boot').closest('.stat')!);
 fixture.monitor.latest={...sample,detail:{...sample.detail,memory:{vmstat:{oom_kill:7}},memory_activity:{vm:[{name:'pgscan_direct',total:2}]}}};
 const view=render(<Memory/>);
 expect(stat().getByText('7',{exact:true})).toBeInTheDocument();
 expect(stat().getByText('Slow VM diagnostic snapshot')).toBeInTheDocument();
 fixture.monitor.latest={...sample,detail:{...sample.detail,memory:{vmstat:{oom_kill:7}},memory_activity:{vm:[{name:'oom_kill',total:0}]}}};
 view.rerender(<Memory/>);
 expect(stat().getByText('0',{exact:true})).toBeInTheDocument();
 expect(stat().getByText('Latest VM activity report')).toBeInTheDocument();
});
it('includes a late-emitted service observation before the historical end, excludes at-end source time',async()=>{
 const end=Date.now()-3600000;
 const service={name:'nicx-telemetry',cpu_pct:2,memory_bytes:2097152,memory_state:'active'};
 fixture.monitor.range={from:new Date(end-60000).toISOString(),to:new Date(end).toISOString(),live:false,hours:0};
 fixture.shaperHistory=[
 {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(end+1000).toISOString(),uptime_s:1002,service_resources_uptime_s:1000,service_resources:{rows:[service]}},
 {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(end+2000).toISOString(),uptime_s:1003,service_resources_uptime_s:1001,service_resources:{rows:[{...service,memory_bytes:104857600}]}}
 ];
 render(<Memory/>);
 fireEvent.click(screen.getByRole('button',{name:'Load service history'}));
 await waitFor(()=>expect(screen.getByText(/minimum 2 MiB · maximum 2 MiB · 1 measurements/)).toBeInTheDocument());
 expect(fixture.sparseReads).toBe(2);
});
it('reads a new service window immediately when the live preset grows',async()=>{
 const now=Date.now(),service={name:'nicx-telemetry',cpu_pct:2,memory_bytes:2097152,memory_state:'active'};
 fixture.monitor.refreshAt=now;
 fixture.monitor.range={from:new Date(now-3600000).toISOString(),to:new Date(now).toISOString(),live:true,hours:1};
 fixture.shaperHistory=[{device_id:'dev-1',boot_id:'boot1',effective_at:new Date(now-60000).toISOString(),uptime_s:3540,service_resources_uptime_s:3540,service_resources:{rows:[service]}},
 {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(now-5400000).toISOString(),uptime_s:1800,service_resources_uptime_s:1800,service_resources:{rows:[{...service,memory_bytes:4194304}]}}];
 const view=render(<Memory/>);
 fireEvent.click(screen.getByRole('button',{name:'Load service history'}));
 await waitFor(()=>expect(screen.getByText(/minimum 2 MiB · maximum 2 MiB · 1 measurements/)).toBeInTheDocument());
 fixture.monitor.range={from:new Date(now-6*3600000).toISOString(),to:new Date(now).toISOString(),live:true,hours:6};
 view.rerender(<Memory/>);
 await waitFor(()=>expect(screen.getByText(/minimum 2 MiB · maximum 4 MiB · 2 measurements/)).toBeInTheDocument());
 expect(fixture.sparseReads).toBe(2);
});
it('includes a late-emitted queue observation and excludes a source at the historical end',async()=>{
 const end=Date.now()-3600000,q={kind:'cake',interface:'ifb4wan',handle:'1:',bandwidth_bps:20000000,rate_mode:'limited'};
 fixture.monitor.range={from:new Date(end-60000).toISOString(),to:new Date(end).toISOString(),live:false,hours:0};
 fixture.shaperHistory=[
 {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(end+1000).toISOString(),uptime_s:1002,qdisc_uptime_s:1000,qdisc_status:'observed',qdiscs:[q]},
 {device_id:'dev-1',boot_id:'boot1',effective_at:new Date(end+2000).toISOString(),uptime_s:1003,qdisc_uptime_s:1001,qdisc_status:'observed',qdiscs:[{...q,bandwidth_bps:90000000}]}];
 fixture.monitor.latest={...sample,detail:{...sample.detail,qdiscs:[q],qdisc_status:'observed',qdisc_uptime_s:3600}};
 render(<Network/>);fireEvent.click(screen.getByRole('button',{name:'Load SQM history'}));
 await waitFor(()=>expect(screen.getByLabelText('CAKE queue history')).toBeInTheDocument());
 const history=within(screen.getByText('Observed minimum').closest('.chart-summary')! as HTMLElement);
 expect(history.getAllByText('20 Mbps')).toHaveLength(2);
 expect(history.queryByText('90 Mbps')).toBeNull();
 expect(fixture.sparseReads).toBe(2);
 expect(fixture.orFilters).toEqual(Array(2).fill('detail->>qdisc_uptime_s.not.is.null,detail->>connectivity_uptime_s.not.is.null'));
});

 it.each([null,0,-1])('does not label available memory as a used percentage when total is %s',(total)=>{
  fixture.monitor.latest={...sample,mem_total_kb:total};
  render(<HistoryChart metric="mem_used_pct" title="Used memory"/>);
  expect(screen.queryByLabelText('Window summary')).toBeNull();
  expect(screen.getByText('No valid measurements in this window')).toBeInTheDocument();
 });
 it('shows used percentages with positive total memory',()=>{
  render(<HistoryChart metric="mem_used_pct" title="Used memory"/>);
  expect(screen.getByLabelText('Window summary')).toHaveTextContent('Point avg 50%');
 });

 it('shows the last valid memory point including zero, not a fabricated percentage for a trailing gap',()=>{
  fixture.monitor.history=[{...sample,mem_available_kb:204800},{...sample,mem_available_kb:0},{...sample,mem_available_kb:null}];
  const view=render(<HistoryChart metric="mem_used_pct" title="Used memory"/>);
  expect(screen.getByLabelText('Window summary')).toHaveTextContent('Latest valid point 100%');
  view.rerender(<HistoryChart metric="mem_available_mib" title="Available memory"/>);
  expect(screen.getByLabelText('Window summary')).toHaveTextContent('Latest valid point 0 MiB');
  fixture.monitor.history=[{...sample,mem_available_kb:null}];
  view.rerender(<HistoryChart metric="mem_used_pct" title="Used memory"/>);
  expect(screen.queryByLabelText('Window summary')).toBeNull();
 });


it('uses the inclusive frozen contact instant at a billing month boundary',async()=>{
 vi.setSystemTime(new Date('2026-12-05T00:00:00Z'));
 fixture.monitor.refreshAt=Date.now();
 fixture.monitor.snapshotAnchor=Date.parse('2026-12-01T00:00:00Z');
 fixture.monitor.device={id:'dev-1',name:'Router',config:{billing_day:1,billing_timezone:'UTC',monthly_quota_gb:200}};
 fixture.bandwidthDaily=[{device_id:'dev-1',day:'2026-11-30',rx_bytes:70e9,tx_bytes:10e9},{device_id:'dev-1',day:'2026-12-01',rx_bytes:1e9,tx_bytes:0}];
 render(<Network/>);
 expect(await screen.findByText('80 GB used of 200 GB')).toBeInTheDocument();
});
