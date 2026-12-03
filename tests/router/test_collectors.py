"""Historical shell/AWK collector oracles and shared clock-hook fixtures; not physical router or native C performance evidence."""
import csv
import os
import runpy
import json
import pathlib
import subprocess
import tempfile
import time
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
from historical_collectors import materialize

class Collectors(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._historical = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls._historical.cleanup)
        cls.lib = materialize(ROOT, pathlib.Path(cls._historical.name) / 'collectors')

    def run_awk(self, name, data, **variables):
        self.assertTrue((self.lib / name).exists(), 'collector has not been implemented')
        args = [os.environ['NICX_BUSYBOX'], 'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
        for key, value in variables.items():
            args += ['-v', f'{key}={value}']
        result=subprocess.check_output(args + ['-f', str(self.lib / name)], input=data, text=True)
        if name=='network.awk':
            pathlib.Path(variables['state']+'.new').replace(variables['state'])
        return result

    def assert_v2_report_budget(self, stream, detail):
        record={'stream':stream,'seq':1,'policy_revision':1,'source_ms':40000,
                'interval_start_ms':None,'observed_at':None,'status':'partial','detail':detail}
        proc=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';"
            "const item=observationSchema.parse(JSON.parse(readFileSync(0,'utf8')));"
            "item.detail=sanitizeCollectorDetail(item.stream,item.detail);observationSchema.parse(item);"],
            input=json.dumps(record),text=True,capture_output=True,cwd=ROOT,timeout=20)
        self.assertEqual(proc.returncode,0,proc.stderr)

    def test_qualcomm_pinned_fixtures_preserve_scope_and_sparse_semantics(self):
        import re
        reports={}
        for kind in ('edma','ppe'):
            data=(ROOT/'tests/router/fixtures/qualcomm'/f'{kind}.txt').read_text()
            parts=re.split(r'^--- (\w+) ---\s*$',data,flags=re.M)
            for name,body in zip(parts[1::2],parts[2::2]):
                report=json.loads(self.run_awk(f'{kind}-snapshot.awk',body,source=name))
                self.assertIn(report['status'],('observed','observed_sparse'),name)
                reports[name]=report
        self.assertEqual(reports['rx_ring_stats']['rows'][0]['index'],20)
        self.assertEqual(reports['tx_ring_stats']['total_rows'],48)
        self.assertEqual(len(reports['tx_ring_stats']['rows']),48)
        self.assertEqual(reports['err_stats']['rows'][0]['counters']['Tx_timeout'],'0')
        self.assertEqual(reports['bm']['rows'],[])
        self.assertEqual(reports['port_rx']['rows'][0],{'scope':'port_rx','index':2,'counters':{'rx':'5974312','drops':'4'}})
        self.assertEqual(reports['cpu_code']['rows'][0]['code'],121)
        self.assertEqual(reports['qm']['rows'][1]['index'],8)

    def test_qualcomm_v2_wire_round_trip(self):
        import re
        items=[]
        for kind in ('edma','ppe'):
            data=(ROOT/'tests/router/fixtures/qualcomm'/f'{kind}.txt').read_text()
            parts=re.split(r'^--- (\w+) ---\s*$',data,flags=re.M)
            sources={name:json.loads(self.run_awk(f'{kind}-snapshot.awk',body,source=name))
                     for name,body in zip(parts[1::2],parts[2::2])}
            items.append({'stream':'diagnostics','seq':len(items)+1,'policy_revision':1,
                          'source_ms':20000,'interval_start_ms':None,'observed_at':None,
                          'status':'valid','detail':{'kind':kind,
                          'request_id':'11111111-1111-4111-8111-111111111111',
                          'snapshot':{'started_uptime_s':10,'finished_uptime_s':20,'sources':sources}}})
        result=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';"
            "for(const i of JSON.parse(readFileSync(0,'utf8'))){observationSchema.parse(i);"
            "observationSchema.parse({...i,detail:sanitizeCollectorDetail(i.stream,i.detail)});}"],
            input=json.dumps(items),text=True,capture_output=True,cwd=ROOT,timeout=20)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_qualcomm_parsers_reject_malformed_and_prioritize_bounded_errors(self):
        def edma(text):return json.loads(self.run_awk('edma-snapshot.awk',text,source='tx_ring_stats'))
        valid='txdesc[31]:no_desc_avail = 18446744073709551615\ntxdesc[31]:tso_max_seg_exceed = 0\n'
        self.assertEqual(edma(valid)['rows'][0]['counters']['no_desc_avail'],'18446744073709551615')
        self.assertEqual(edma(valid+valid)['status'],'invalid_response')
        self.assertEqual(edma(valid.replace('18446744073709551615','18446744073709551616'))['rows'],[])
        self.assertEqual(edma('txdesc[31]:no_desc_avail = 0\n')['status'],'observed_partial')
        def ppe(text):return json.loads(self.run_awk('ppe-snapshot.awk',text,source='qm'))
        many='QUEUE TX/PEND/DROP: '+' '.join(f'100/0/{int(i==299)}(queue={i:04})' for i in range(300))
        report=ppe(many)
        self.assertEqual(report['total_rows'],300)
        self.assertEqual(len(report['rows']),8)
        self.assertEqual(report['rows'][0]['index'],299)
        self.assertEqual(ppe('QUEUE TX/PEND/DROP: 1/8192/0(queue=1)')['status'],'invalid_response')
        self.assertEqual(ppe('unknown format')['rows'],[])
        self.assertEqual(ppe('QUEUE TX/PEND/DROP:')['status'],'observed_sparse')

    def test_ppe_adjacent_fixed_width_records(self):
        def parse(text):return json.loads(self.run_awk('ppe-snapshot.awk',text,source='vlan_rx'))
        valid='VLAN RX: 123456789(vsi=0000)1000000000(vsi=0001)'
        data=parse(valid)
        self.assertEqual(data['status'],'observed_sparse')
        self.assertEqual([r['counters']['rx'] for r in data['rows']],['123456789','1000000000'])
        self.assertEqual(parse(valid+'garbage')['status'],'invalid_response')
        self.assertEqual(parse(valid+'1(vsi=0001)')['status'],'invalid_response')

    def test_softnet_flow_limit_requires_known_support(self):
        with tempfile.TemporaryDirectory() as d:
            for flag in ('','n','y'):
                state=pathlib.Path(d)/('prior-'+flag)
                row=' '.join(['0']*15)+'\n'
                for t in (10,40):
                    data=json.loads(self.run_awk('softnet.awk',row,state=state,now=t,flow_limit_supported=flag))
                    pathlib.Path(str(state)+'.new').replace(state)
                self.assertEqual(data['softnet']['cores'][0]['flow_limit_delta'],0 if flag=='y' else None)

    def test_ping_summary_distinguishes_loss_from_missing_and_single_reply(self):
        def parse(summary):return self.run_awk('ping-summary.awk',summary).split()
        self.assertEqual(parse('2 packets transmitted, 2 packets received, 0% packet loss\nround-trip min/avg/max = 1.0/2.0/3.0 ms\n'),['reachable','2','2','0.000','2.000','2.000'])
        self.assertEqual(parse('2 packets transmitted, 1 received, 50% packet loss, time 1000ms\nrtt min/avg/max/mdev = 12.0/12.0/12.0/0.0 ms\n'),['reachable','2','1','50.000','12.000','-'])
        self.assertEqual(parse('2 packets transmitted, 0 packets received, 100% packet loss\n'),['unreachable','2','0','100.000','-','-'])
        self.assertEqual(parse('ping: permission denied\n')[0],'unknown')
        self.assertEqual(parse('2 packets transmitted, 3 received, 0% packet loss\n')[0],'unknown')

    def test_softnet_cpu_ids_wrap_reset_and_queue_gauges(self):
        with tempfile.TemporaryDirectory() as d:
            state=pathlib.Path(d)/'previous'
            def row(cpu,processed,drops,squeeze,queued):
                vals=[processed,drops,squeeze,0,0,0,0,0,0,9,3,queued,cpu,queued,0]
                return ' '.join(f'{v:08x}' for v in vals)+'\n'
            def sample(t,data):
                result=json.loads(self.run_awk('softnet.awk',data,state=state,now=t))['softnet']
                pathlib.Path(str(state)+'.new').replace(state)
                return result
            first=sample(10,row(3,0xfffffff0,20,5,1)+row(1,100,10,0,0))
            self.assertIsNone(first['cores'][0]['processed_delta'])
            second=sample(40,row(1,125,0,2,4)+row(3,16,22,7,2))
            self.assertEqual(second['window_s'],30)
            self.assertEqual(second['cores'][0]['cpu'],1)
            self.assertEqual(second['cores'][0]['processed_delta'],25)
            self.assertIsNone(second['cores'][0]['dropped_delta'])
            self.assertEqual(second['cores'][0]['backlog'],4)
            self.assertEqual(second['cores'][1]['processed_delta'],32)
            self.assertEqual(second['cores'][1]['time_squeeze_delta'],2)
            self.assertEqual(sample(70,'invalid\n')['invalid_rows'],1)
            self.assertIsNone(sample(100,row(1,140,1,3,0))['cores'][0]['processed_delta'])

    def test_softnet_softirq_matches_explicit_cpu_header(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);state=root/'previous';net=root/'net';irq=root/'irq'
            net.write_text(' '.join(['0']*12+['3','0','0'])+'\n'+' '.join(['0']*12+['1','0','0'])+'\n')
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            def sample(t,content):
                irq.write_text(content)
                data=json.loads(subprocess.check_output(args+['-v',f'state={state}','-v',f'now={t}','-v',f'softirq_path={irq}','-f',str(self.lib/'softnet.awk'),str(net),str(irq)],text=True))['softnet']
                pathlib.Path(str(state)+'.new').replace(state)
                return {r['cpu']:r for r in data['softirq']}
            self.assertIsNone(sample(10,'CPU1 CPU3\nNET_RX: 10 100\nNET_TX: 20 200\n')[3]['rx_delta'])
            result=sample(40,'CPU3 CPU1\nNET_RX: 150 12\nNET_TX: 210 22\n')
            self.assertEqual(result[3]['rx_delta'],50)
            self.assertEqual(result[1]['tx_delta'],2)

    def test_wireguard_handshakes_never_infer_health_from_idle_peers_or_future_clock(self):
        def parse(time,lines):return self.run_awk('wg-handshakes.awk',lines,now=time).split()
        a='A'*43+'=';b='B'*43+'=';c='C'*43+'='
        lines=f'{a} 1000\n{b} 0\n{c} 600\n'
        self.assertEqual(parse(1100,lines),['3','2','1','1','100'])
        self.assertEqual(parse(0,lines),['3','2','1','-','-'])
        self.assertEqual(parse(900,lines),['3','2','1','-','-'])
        self.assertEqual(parse(1100,''),['0','0','0','0','-'])

    def test_wifi_station_phy_metadata_is_allowlisted_and_unknown_is_not_guessed(self):
        fixture=(ROOT/'tests/router/fixtures/qualcomm/iw-station.txt').read_text()
        rows=[line.split() for line in self.run_awk('wifi-stations.awk',fixture).splitlines()]
        self.assertEqual(rows[0][-2:],['HE/MCS11/NSS2/80MHz/GI1','HE/MCS11/NSS2/80MHz/GI0'])
        self.assertEqual(rows[1][-2:],['VHT/MCS9/NSS2/80MHz/short-GI','-'])
        malformed='Station 02:00:00:00:00:01\n rx bitrate: 100 MBit/s HE-MCS 11 HE-NSS 99 private.example\n tx bitrate: 100 MBit/s MCS 7 40MHz short GI\n'
        row=self.run_awk('wifi-stations.awk',malformed).split()
        self.assertEqual(row[-2:],['-','HT/MCS7/40MHz/short-GI'])
        self.assertNotIn('private.example',row)

    def test_wifi_client_intervals_require_continuous_association_and_exact_counters(self):
        with tempfile.TemporaryDirectory() as d:
            state=pathlib.Path(d)/'previous';nextstate=pathlib.Path(d)/'next'
            key='a'*32
            def sample(now,age,rx,tx=100,retry=5,failed=1,idx=5,iface='wlan0',present=True):
                nextstate.write_text('')
                line=f'{key} -50 {rx} {tx} {retry} {failed} 600 600 {age}\n' if present else ''
                result=self.run_awk('wifi-client-interval.awk',line,iface=iface,idx=idx,now=now,state=state,nextstate=nextstate)
                nextstate.replace(state)
                return result.split()[9:]
            self.assertEqual(sample(10,100,9007199254740993),['-']*5)
            self.assertEqual(sample(40,130,9007199254741000,120,7,1),['30.000','7','20','2','0'])
            self.assertEqual(sample(70,2,9007199254741001,130,8,1),['-']*5)
            self.assertEqual(sample(100,32,9007199254741002,140,9,1),['-']*5)
            self.assertEqual(sample(130,62,9007199254741003,150,10,2),['30.000','1','10','1','1'])
            self.assertEqual(sample(160,92,9007199254741004,1,11,2),['-']*5)
            self.assertEqual(sample(190,122,9007199254741005,2,12,2,idx=6),['-']*5)
            self.assertEqual(sample(220,152,9007199254741006,3,13,2,idx=6,present=False),[])
            self.assertEqual(sample(250,182,9007199254741007,4,14,2,idx=6),['-']*5)
            self.assertEqual(sample(280,'-',9007199254741008,5,15,2,idx=6),['-']*5)

    def test_wifi_survey_intervals(self):
        with tempfile.TemporaryDirectory() as d:
            state=pathlib.Path(d)/'previous'
            nextstate=pathlib.Path(d)/'next'
            def sample(t,a,b,f=5180,idx=5):
                nextstate.write_text('')
                result=self.run_awk('wifi-survey.awk',f'frequency {f}\nactive_ms {a}\nbusy_ms {b}\n',iface='wlan0',idx=idx,now=t,state=state,nextstate=nextstate)
                nextstate.replace(state)
                return result.strip()
            self.assertEqual(sample(10,1000,500),'')
            self.assertEqual(sample(40,31000,6500),'30.00 20.00')
            self.assertEqual(sample(70,61000,6500),'30.00 0.00')
            self.assertEqual(sample(100,100,10),'')
            self.assertEqual(sample(130,500,30,5200),'')
            self.assertEqual(sample(160,700,60,5200,6),'')
            self.assertEqual(sample(190,800,900,5200,6),'')
            self.assertEqual(sample(220,900,60,5200,6),'')
            self.assertEqual(sample(1,1000,70,5200,6),'')

    def test_cpu_guest_excluded_and_per_core(self):
        with tempfile.TemporaryDirectory() as d:
            state = str(pathlib.Path(d) / 'cpu')
            first = 'cpu 100 0 50 800 20 10 20 0 30 0\ncpu0 100 0 50 800 20 10 20 0 30 0\n'
            second = 'cpu 120 0 60 860 25 10 25 0 40 0\ncpu0 120 0 60 860 25 10 25 0 40 0\n'
            a = json.loads(self.run_awk('cpu.awk', first, state=state))
            self.assertIsNone(a['cpu_pct'])
            b = json.loads(self.run_awk('cpu.awk', second, state=state))
            self.assertAlmostEqual(b['cpu_pct'], 35)
            self.assertEqual(b['cores']['cpu0'], 35)

    def test_cpu_real_window_hotplug_reset_and_malformed_fields(self):
        with tempfile.TemporaryDirectory() as d:
            state=str(pathlib.Path(d)/'cpu')
            def collect(t,rows):
                return json.loads(self.run_awk('cpu.awk',rows,state=state,uptime=t))
            a='cpu 100 0 50 800 20 10 20 0 0 0\ncpu0 100 0 50 800 20 10 20 0 0 0\n'
            b='cpu 120 0 60 860 25 10 25 0 0 0\ncpu0 120 0 60 860 25 10 25 0 0 0\n'
            self.assertIsNone(collect(10,a)['cpu_pct'])
            good=collect(22,b)
            self.assertEqual(good['window_s'],12)
            self.assertEqual(good['cpu_pct'],35)
            self.assertEqual(good['cores']['cpu0'],35)
            self.assertEqual(good['modes']['softirq'],5)
            c=b.replace('120 0 60 860 25','140 0 70 920 30')
            third=c.replace('140 0 70 920 30','160 0 80 980 35')
            self.assertIsNone(collect(32,c+'cpu1 0 0 0 100 0 0 0 0 0 0\n')['cpu_pct'])
            self.assertIsNone(collect(42,third)['cpu_pct'])
            self.assertIsNone(collect(52,third.replace('980 35','990 34'))['cpu_pct'])
            self.assertIsNone(collect(62,third.replace('160 0','oops 0'))['cpu_pct'])
            collect(72,a)
            self.assertIsNone(collect(1,b)['cpu_pct'])

    def test_memory_activity_real_intervals_resets_and_zram(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);proc=root/'proc';(proc/'pressure').mkdir(parents=True)
            zram=root/'zram0';zram.mkdir()
            (zram/'mm_stat').write_text(' 4096  1024  2048 0 8192 1 2 3 4\n')
            (zram/'io_stat').write_text('0 1 2 3\n')
            state=root/'previous'
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            def collect(t,scans,stall,slab):
                (proc/'vmstat').write_text(f'pgscan_direct {scans}\npswpin 0\noom_kill 1\npgmajfault bad\n')
                (proc/'meminfo').write_text(f'Slab: 120 kB\nSReclaimable: 20 kB\nSUnreclaim: {slab} kB\nSwapTotal: 100 kB\nSwapFree: 40 kB\n')
                (proc/'pressure'/'memory').write_text(f'some avg10=2.00 avg60=1.00 avg300=0.50 total={stall}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n')
                (proc/'pressure'/'cpu').write_text('some avg10=5.00 avg60=0.00 avg300=0.00 total=10\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n')
                data=json.loads(subprocess.check_output(args+['-v',f'proc={proc}','-v',f'state={state}','-v',f'uptime={t}','-f',str(self.lib/'memory-activity.awk'),str(zram/'mm_stat')],text=True))['memory_activity']
                pathlib.Path(str(state)+'.new').replace(state)
                return data
            first=collect(10,100,100000,80)
            self.assertIsNone(first['window_s'])
            self.assertTrue(all(v['delta'] is None for v in first['vm']))
            second=collect(30,140,1100000,100)
            self.assertEqual(second['window_s'],20)
            vm={v['name']:v for v in second['vm']}
            self.assertEqual(vm['pgscan_direct']['delta'],40)
            self.assertEqual(vm['pgscan_direct']['per_s'],2)
            self.assertEqual(vm['pswpin']['delta'],0)
            self.assertNotIn('pgmajfault',vm)
            psi={(v['resource'],v['scope']):v for v in second['psi']}
            self.assertEqual(psi['memory','some']['interval_pct'],5)
            self.assertNotIn(('cpu','full'),psi)
            self.assertEqual(second['slab']['unreclaimable_delta_kb'],20)
            self.assertEqual(second['zram'][0]['compression_ratio'],4)
            self.assertEqual(second['zram'][0]['effective_ratio'],2)
            self.assertEqual(second['zram'][0]['failed_writes'],1)
            reset=collect(50,1,10,90)
            self.assertIsNone(next(v for v in reset['vm'] if v['name']=='pgscan_direct')['delta'])
            self.assertIsNone(next(v for v in reset['psi'] if v['resource']=='memory' and v['scope']=='some')['interval_pct'])
            self.assertEqual(reset['slab']['unreclaimable_delta_kb'],-10)
            impossible=collect(60,2,20000000,90)
            self.assertIsNone(next(v for v in impossible['psi'] if v['resource']=='memory' and v['scope']=='some')['interval_pct'])
            small=collect(90,3,20000400,90)
            self.assertAlmostEqual(next(v for v in small['psi'] if v['resource']=='memory' and v['scope']=='some')['interval_pct'],0.0013)
            self.assertIsNone(collect(1,1,10,90)['window_s'])

    def test_native_service_parent_cpu_and_conditional_memory(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);proc=root/'proc';cg=root/'cg';proc.mkdir();cg.mkdir()
            service=cg/'services'/'dnsmasq';leaf=service/'instance1';leaf.mkdir(parents=True)
            (cg/'cgroup.controllers').write_text('cpu memory\n')
            (cg/'services'/'cgroup.subtree_control').write_text('\n')
            mapping=root/'map';mapping.write_text('101 dnsmasq -\n102 dnsmasq -\n103 bogus -\n')
            for pid in (101,102,103):
                p=proc/str(pid);p.mkdir()
                (p/'stat').write_text(f'{pid} (task) S '+' '.join(['0']*18+['100'])+'\n')
                (p/'cgroup').write_text('0::/services/dnsmasq/instance1\n')
            (proc/'stat').write_text('cpu 1 0 1 10 0 0 0 0 0 0\ncpu0 1 0 1 10 0 0 0 0 0 0\ncpu1 1 0 1 10 0 0 0 0 0 0\n')
            state=root/'previous'
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            def collect(t,usage):
                (proc/'uptime').write_text(f'{t} 0\n')
                (service/'cpu.stat').write_text(f'usage_usec {usage}\nuser_usec 1\nsystem_usec 2\n')
                (leaf/'cpu.stat').write_text('usage_usec 999999999\n')
                result=json.loads(subprocess.check_output(args+['-v',f'proc={proc}','-v',f'root={cg}','-v',f'state={state}','-f',str(self.lib/'service-resources.awk'),str(mapping)],text=True))['service_resources']
                pathlib.Path(str(state)+'.new').replace(state)
                self.assertEqual(result['discovered_services'],2)
                self.assertEqual(result['reported_services'],1)
                self.assertEqual(result['omitted_or_unverified'],1)
                self.assertEqual(result['rows'][0]['verified_instances'],1)
                return result['rows'][0]
            first=collect(10,1000000)
            self.assertIsNone(first['cpu_pct'])
            self.assertEqual(first['memory_state'],'inactive')
            self.assertIsNone(first['memory_bytes'])
            second=collect(20,6000000)
            self.assertEqual(second['cpu_pct'],25)
            self.assertEqual(second['core_equivalent_pct'],50)
            self.assertEqual(second['window_s'],10)
            (service/'memory.current').write_text('4096\n')
            (service/'memory.stat').write_text('anon 2048\nfile 1024\nkernel 1024\nslab 512\n')
            (service/'cgroup.subtree_control').write_text('memory\n')
            self.assertEqual(collect(30,7000000)['memory_state'],'partial')
            (cg/'services'/'cgroup.subtree_control').write_text('memory\n')
            (leaf/'memory.current').write_text('4096\n')
            active=collect(40,8000000)
            self.assertEqual(active['memory_state'],'active')
            self.assertEqual(active['memory_bytes'],4096)
            self.assertEqual(active['slab_bytes'],512)
            self.assertIsNone(active['peak_bytes'])
            self.assertIsNone(collect(50,1)['cpu_pct'])
            (proc/'stat').write_text('cpu 1 0 1 10 0 0 0 0 0 0\ncpu0 1 0 1 10 0 0 0 0 0 0\n')
            self.assertIsNone(collect(60,1000000)['cpu_pct'])
            # Replace the directory while retaining the old inode to prevent reuse.
            service.rename(service.with_name('old'))
            leaf.mkdir(parents=True)
            self.assertIsNone(collect(70,2000000)['cpu_pct'])

    def test_monitor_cgroup_is_prioritized_only_with_verified_self_membership(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);proc=root/'proc';cg=root/'cg'
            proc.mkdir();(cg/'services').mkdir(parents=True)
            (cg/'cgroup.controllers').write_text('cpu memory\n')
            (cg/'services'/'cgroup.subtree_control').write_text('memory\n')
            (proc/'uptime').write_text('10 0\n')
            (proc/'stat').write_text('cpu0 1 0 1 10 0 0 0 0 0 0\n')
            mapping=[]
            for pid,name in [(100,'nicx-telemetry')]+[(101+i,f'a{i:02d}') for i in range(25)]:
                task=proc/str(pid);task.mkdir()
                (task/'stat').write_text(f'{pid} (task) S '+' '.join(['0']*18+['100'])+'\n')
                (task/'cgroup').write_text(f'0::/services/{name}/instance1\n')
                service=cg/'services'/name;leaf=service/'instance1';leaf.mkdir(parents=True)
                (service/'cpu.stat').write_text('usage_usec 1000000\n')
                (service/'memory.current').write_text('4096\n')
                (service/'cgroup.subtree_control').write_text('memory\n')
                (leaf/'memory.current').write_text('4096\n')
                if pid!=100:mapping.append(f'{pid} {name} -\n')
            state=root/'previous';status=root/'agent'
            def sample():
                return json.loads(self.run_awk('service-resources.awk',''.join(mapping),proc=proc,root=cg,state=state,self_pid=100,self_file=status))['service_resources']
            first=sample()
            self.assertTrue(first['agent_membership_verified'])
            self.assertEqual(first['rows'][0]['name'],'nicx-telemetry')
            self.assertEqual(len(first['rows']),24)
            self.assertEqual(status.read_text().split(),['10','null','null','4096','active'])
            (proc/'100'/'cgroup').write_text('0::/services/unrelated/instance1\n')
            second=sample()
            self.assertFalse(second['agent_membership_verified'])
            self.assertEqual(second['discovered_services'],25)
            self.assertEqual(status.read_text(),'')
            self.assertNotIn('nicx-telemetry',[r['name'] for r in second['rows']])

    def test_service_rows_fit_serialized_budget(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);proc=root/'proc';cg=root/'cg'
            proc.mkdir();(cg/'services').mkdir(parents=True)
            (cg/'cgroup.controllers').write_text('cpu memory\n')
            (cg/'services'/'cgroup.subtree_control').write_text('memory\n')
            (proc/'uptime').write_text('10 0\n')
            (proc/'stat').write_text('cpu0 1 0 1 10 0 0 0 0 0 0\n')
            mapping=[]
            for pid,name in [(100,'nicx-telemetry')]+[(101+i,f'a{i:02d}'+'x'*77) for i in range(23)]:
                task=proc/str(pid);task.mkdir()
                (task/'stat').write_text(f'{pid} (task) S '+' '.join(['0']*18+['100'])+'\n')
                (task/'cgroup').write_text(f'0::/services/{name}/instance1\n')
                service=cg/'services'/name;leaf=service/'instance1';leaf.mkdir(parents=True)
                (service/'cpu.stat').write_text('usage_usec 999999999999\nuser_usec 99999999999\nsystem_usec 99999999999\n')
                for key in ('memory.current','memory.peak','memory.swap.current'):
                    (service/key).write_text('999999999999\n')
                (service/'memory.stat').write_text('anon 999999999999\nfile 999999999999\nkernel 999999999999\nslab 999999999999\n')
                (service/'memory.events').write_text('oom 999999999999\noom_kill 999999999999\n')
                (service/'cgroup.subtree_control').write_text('memory\n')
                (leaf/'memory.current').write_text('4096\n')
                mapping.append(f'{pid} {name} -\n')
            raw=self.run_awk('service-resources.awk',''.join(mapping),proc=proc,root=cg,state=root/'previous',self_pid=100,self_file=root/'agent')
            self.assertLessEqual(len(raw.encode('utf-8')),11000)
            data=json.loads(raw)['service_resources']
            self.assertEqual(data['rows'][0]['name'],'nicx-telemetry')
            self.assertGreater(data['reported_services'],1)
            self.assertLess(data['reported_services'],24)
            self.assertEqual(data['reported_services'],len(data['rows']))
            self.assertEqual(data['omitted_or_unverified'],24-len(data['rows']))

    def test_process_cpu_uses_machine_ticks_and_ignores_reused_pid(self):
        with tempfile.TemporaryDirectory() as d:
            state = str(pathlib.Path(d) / 'previous')

            def snapshot(idle, start, ticks, name="dnsmasq"):
                fields = ['S'] + ['0'] * 19
                fields[11:13] = [str(ticks), '4']
                fields[19] = str(start)
                data = f"cpu 100 0 50 {idle} 0 0 0 0\n9 ({name}) {' '.join(fields)}\n"
                output = self.run_awk('process-cpu.awk', data, state=state).strip()
                pathlib.Path(state + '.new').replace(state)
                return output

            self.assertEqual(snapshot(800, 1, 10), '')
            self.assertEqual(snapshot(900, 1, 30), '20.000 9 dnsmasq')
            self.assertEqual(snapshot(1000, 2, 50), '')
            self.assertEqual(snapshot(1100, 2, 60, 'ksoftirqd/0'), '10.000 9 ksoftirqd/0')

    def test_counter_exact_above_float_precision_and_reset(self):
        with tempfile.TemporaryDirectory() as d:
            state = str(pathlib.Path(d) / 'net')
            a = 'eth1 wan 2 100 18446744073709551000 9007199254740993\n'
            b = 'eth1 wan 2 110 18446744073709551091 9007199254741000\n'
            self.run_awk('network.awk', a, state=state)
            result = json.loads(self.run_awk('network.awk', b, state=state))
            self.assertEqual(result['interfaces'][0]['rx_delta'], 91)
            self.assertEqual(result['interfaces'][0]['tx_delta'], 7)
            self.assertEqual(result['interfaces'][0]['rx_bytes'], '18446744073709551091')
            self.assertEqual(result['rx_bytes_delta'], 91)
            reset = json.loads(self.run_awk('network.awk', 'eth1 wan 3 120 100 200\n', state=state))
            self.assertTrue(reset['interfaces'][0]['reset'])
            self.assertIsNone(reset['rx_bytes_delta'])

    def test_lan_excluded_from_uplink_and_elapsed_monotonic(self):
        with tempfile.TemporaryDirectory() as d:
            state = str(pathlib.Path(d) / 'net')
            self.run_awk('network.awk', 'wan0 wan 1 50 20 30\nusb0 usbwan 2 50 30 40\nbr-lan lan 3 50 80 90\n', state=state)
            r = json.loads(self.run_awk('network.awk', 'wan0 wan 1 60 30 50\nusb0 usbwan 2 60 60 80\nbr-lan lan 3 60 180 190\n', state=state))
            self.assertEqual((r['rx_bytes_delta'], r['tx_bytes_delta'], r['elapsed_s']), (40, 60, 10))
            self.assertEqual([i['role'] for i in r['interfaces']], ['wan', 'usbwan', 'lan'])

    def test_disappearing_or_reclassified_uplink_marks_aggregate_unknown(self):
        with tempfile.TemporaryDirectory() as d:
            state = str(pathlib.Path(d) / 'net')
            initial = 'wan0 wan 1 10 100 100\nusb0 usbwan 2 10 100 100\n'
            for suffix in ('', 'usb0 lan 2 20 200 200\n'):
                self.run_awk('network.awk', initial, state=state)
                result = json.loads(self.run_awk('network.awk', 'wan0 wan 1 20 200 200\n'+suffix, state=state))
                self.assertIsNone(result['rx_bytes_delta'])
                self.assertIsNone(result['elapsed_s'])
                self.assertEqual(result['interfaces'][0]['rx_delta'], 100)
                result = json.loads(self.run_awk('network.awk', 'wan0 wan 1 30 300 300\n', state=state))
                self.assertEqual(result['rx_bytes_delta'], 100)

    def test_lan_counters_are_not_reused_for_a_wan_total(self):
        with tempfile.TemporaryDirectory() as d:
            state = str(pathlib.Path(d) / 'net')
            self.run_awk('network.awk', 'eth1 lan 3 10 1000 2000\n', state=state)
            changed = json.loads(self.run_awk('network.awk', 'eth1 wan 3 20 1020 2030\n', state=state))
            self.assertIsNone(changed['interfaces'][0]['rx_delta'])
            self.assertTrue(changed['interfaces'][0]['reset'])
            self.assertIsNone(changed['rx_bytes_delta'])
            continued = json.loads(self.run_awk('network.awk', 'eth1 wan 3 30 1030 2040\n', state=state))
            self.assertEqual(continued['rx_bytes_delta'], 10)

    def test_uplink_disappearance_invalidates_aggregate_without_losing_survivor(self):
        with tempfile.TemporaryDirectory() as d:
            state=str(pathlib.Path(d)/'net')
            def collect(data):return json.loads(self.run_awk('network.awk',data,state=state))
            collect('wan0 wan 1 10 100 200\nusb0 usbwan 2 10 300 400\n')
            both=collect('wan0 wan 1 20 120 230\nusb0 usbwan 2 20 330 440\n')
            self.assertEqual(both['rx_bytes_delta'],50)
            lost=collect('wan0 wan 1 30 140 260\n')
            self.assertIsNone(lost['rx_bytes_delta'])
            self.assertIsNone(lost['elapsed_s'])
            self.assertEqual(lost['interfaces'][0]['rx_delta'],20)
            stable=collect('wan0 wan 1 40 160 290\n')
            self.assertEqual(stable['rx_bytes_delta'],20)
            returned=collect('wan0 wan 1 50 180 320\nusb0 usbwan 2 50 390 500\n')
            self.assertIsNone(returned['rx_bytes_delta'])
            self.assertTrue(returned['interfaces'][1]['reset'])
            role=collect('wan0 lan 1 60 200 350\nusb0 usbwan 2 60 420 540\n')
            self.assertIsNone(role['rx_bytes_delta'])
            self.assertIsNone(role['interfaces'][0]['rx_delta'])
            self.assertEqual(role['interfaces'][1]['rx_delta'],30)


    def test_v2_uplink_projection_preserves_independent_survivors(self):
        with tempfile.TemporaryDirectory() as d:
            state=str(pathlib.Path(d)/'net')
            def sample(data,failed=0):
                return json.loads(self.run_awk('network.awk',data,state=state,v2=1,discovery_failed=failed))
            self.assertEqual(sample('wan0 wan 1 10 100 200\nusb0 usbwan 2 10 300 400\n')['uplinks'],{})
            both=sample('wan0 wan 1 20 120 230\nusb0 usbwan 2 20 330 440\n')
            self.assertEqual(both['rx_bytes_delta'],50)
            self.assertEqual(both['uplinks'],{'wan':{'ifindex':1,'rx_bytes_delta':'20','tx_bytes_delta':'30'},'usbwan':{'ifindex':2,'rx_bytes_delta':'30','tx_bytes_delta':'40'}})
            missing=sample('wan0 wan 1 30 140 260\n')
            self.assertIsNone(missing['rx_bytes_delta'])
            self.assertEqual(missing['uplink_elapsed_s'],10)
            self.assertEqual(missing['uplinks'],{'wan':both['uplinks']['wan']})
            failed=sample('wan0 wan 1 40 160 290\n',failed=1)
            self.assertIsNone(failed['rx_bytes_delta'])
            self.assertEqual(failed['uplinks'],missing['uplinks'])
            returned=sample('wan0 wan 1 50 180 320\nusb0 usbwan 2 50 390 500\n')
            self.assertEqual(returned['uplinks'],missing['uplinks'])
            self.assertIsNone(returned['rx_bytes_delta'])
            moved=sample('wan0 usbwan 1 60 200 350\n')
            self.assertEqual(moved['uplinks'],{})
            self.assertIsNone(moved['uplink_elapsed_s'])
            self.assertEqual(sample('wan0 usbwan 1 70 220 380\n')['uplinks']['usbwan']['rx_bytes_delta'],'20')
            long_gap=sample('wan0 usbwan 1 4000 240 400\n')
            self.assertEqual(long_gap['uplinks'],{})
            self.assertIsNone(long_gap['rx_bytes_delta'])
            # Two interface names with the same index are not independent.
            sample('wan0 wan 3 4010 100 100\nusb0 usbwan 3 4010 100 100\n')
            alias=sample('wan0 wan 3 4020 120 120\nusb0 usbwan 3 4020 120 120\n')
            self.assertEqual(alias['uplinks'],{})
            self.assertIsNone(alias['rx_bytes_delta'])

    def test_benchmark_omits_a_reset_or_changed_uplink_window(self):
        analyze = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[2] / 'benchmarks/analyze-router.py'))['analyze']
        fields = ('uptime_s', 'cpu_total_ticks', 'cpu_idle_ticks', 'mem_available_kb', 'agent_rss_kb', 'queue_disk_kb',
                  'wan_device', 'wan_rx_bytes', 'wan_tx_bytes', 'usbwan_device', 'usbwan_rx_bytes', 'usbwan_tx_bytes')
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / 'observations.csv'
            for interruption in (('wan0', 100, 120), ('wan1', 1100, 1200), ('', '', '')):
                with self.subTest(interruption=interruption):
                    with path.open('w', newline='') as output:
                        writer = csv.writer(output)
                        writer.writerow(fields)
                        writer.writerow((1, 100, 80, 100, 10, 2, 'wan0', 1000, 1000, 'usb0', 10, 20))
                        writer.writerow((2, 200, 150, 100, 12, 2, *interruption, 'usb0', 20, 30))
                        writer.writerow((3, 300, 220, 100, 11, 2, 'wan0', 1500, 1500, 'usb0', 30, 40))
                    report = analyze(path)
                    self.assertEqual(report['observations'], 3)
                    self.assertEqual(report['agent_rss_kb_max'], 12)
                    self.assertEqual(set(report['uplinks']), {'usbwan'})
                    self.assertEqual(report['uplinks']['usbwan']['rx_bytes_delta'], 20)

    def test_parent_usage_is_machine_cpu_share_and_real_rss(self):
        with tempfile.TemporaryDirectory() as d:
            parent=pathlib.Path(d)/'parent';system=pathlib.Path(d)/'system';status=pathlib.Path(d)/'status';state=str(pathlib.Path(d)/'previous')
            def write_sample(user,sys_ticks,system_line,rss,hwm):
                fields=['S']+['0']*21;fields[1]='1';fields[11]=str(user);fields[12]=str(sys_ticks)
                parent.write_text('123 (ash worker) '+' '.join(fields)+'\n')
                system.write_text(system_line+'\n')
                status.write_text(f'VmRSS: {rss} kB\nVmHWM: {hwm} kB\n')
            def collect():
                self.assertTrue((self.lib/'parent-usage.awk').exists(),'parent usage collector missing')
                args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
                return subprocess.check_output(args+['-v',f'state={state}','-f',str(self.lib/'parent-usage.awk'),str(parent),str(system),str(status)],text=True).split()
            write_sample(100,20,'cpu 100 0 50 800 20 10 20 0 5000 0',2048,3072)
            self.assertEqual(collect(),['null','2048','3072'])
            write_sample(120,25,'cpu 200 0 100 1100 30 20 50 0 9000 0',2500,4096)
            self.assertEqual(collect(),['5.000','2500','4096'])
            write_sample(1,0,'cpu 1 0 1 10 0 0 0 0 0 0',1000,1000)
            self.assertEqual(collect(),['null','1000','1000'])

    def test_process_memory_groups_service_children_and_shared_pss(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            mapping=root/'services';mapping.write_text('101 dnsmasq dnsmasq-full-2.92-r1\n')
            fixtures=[(101,1,'dnsmasq',1000,600),(102,101,'helper',400,200),(103,102,'curl',200,100),(104,1,'standalone',500,None),(105,1,'kernel',None,None)]
            paths=[]
            for pid,ppid,name,rss,pss in fixtures:
                proc=root/str(pid);proc.mkdir()
                status=proc/'status'
                status.write_text(f'Name:\t{name}\nPid:\t{pid}\nPPid:\t{ppid}\n'+(f'VmRSS:\t{rss} kB\n' if rss is not None else ''))
                (proc/'stat').write_text(f'{pid} ({name}) S '+ ' '.join(['0']*18+['100'])+'\n')
                if pss is not None:
                    (proc/'smaps_rollup').write_text(f'Pss: {pss} kB\nPss_Anon: {pss} kB\nPss_File: 0 kB\nPss_Shmem: 0 kB\nSwapPss: 0 kB\nPrivate_Clean: 10 kB\nPrivate_Dirty: 20 kB\nPrivate_Hugetlb: 0 kB\nSwap: 0 kB\n')
                paths.append(status)
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            data=json.loads(subprocess.check_output(args+['-v','read_pss=1','-f',str(self.lib/'process-memory.awk'),str(mapping),*map(str,paths)],text=True))
            self.assertEqual(data['process_accounting'],{'observed':4,'scanned':4,'pss_measured':3,'omitted':0,'rss_kb':2100,'measured_pss_kb':900})
            group=data['process_groups'][0]
            self.assertEqual((group['name'],group['package'],group['count'],group['rss_kb'],group['pss_kb']),('dnsmasq','dnsmasq-full-2.92-r1',3,1600,900))
            self.assertEqual([m['pid'] for m in group['members']],[101,102,103])
            self.assertEqual(group['members'][0]['uss_kb'],30)
            self.assertEqual(data['processes'][0]['private_hugetlb_kb'],0)
            self.assertIsNone(next(p for p in data['processes'] if p['pid']==104)['uss_kb'])
            self.assertIsNone(data['process_groups'][1]['pss_kb'])
            data=json.loads(subprocess.check_output(args+['-v','read_pss=0','-f',str(self.lib/'process-memory.awk'),str(mapping),*map(str,paths)],text=True))
            self.assertEqual(data['process_accounting']['pss_measured'],0)
            self.assertIsNone(data['process_accounting']['measured_pss_kb'])

    def test_process_memory_size_fallback_reuses_observed_totals_and_group_order(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);mapping=root/'services';paths=[]
            mapping.write_text(''.join(f'{pid} service{pid} package{pid}-1.0-r1\n' for pid in range(100,164,2)))
            for pid in range(100,164):
                name='long_process_name_'+str(pid)
                proc=root/str(pid);proc.mkdir()
                status=proc/'status';paths.append(str(status))
                status.write_text(f'Name: {name}\nPid: {pid}\nPPid: {1 if pid%2==0 else pid-1}\nVmRSS: {pid*10} kB\n')
                (proc/'stat').write_text(f'{pid} ({name}) S '+' '.join(['0']*18+['100'])+'\n')
                (proc/'smaps_rollup').write_text(f'Pss: {pid*5} kB\n')
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            def read(*options):
                return subprocess.check_output(args+['-v','read_pss=1',*options,'-f',str(self.lib/'process-memory.awk'),str(mapping),*paths],text=True)
            full=read();summary=read('-v','summary_only=1');bounded=read('-v','max_bytes=10500')
            self.assertGreater(len(full.encode()),10500)
            self.assertLess(len(summary.encode()),10500)
            self.assertEqual(json.loads(bounded),json.loads(summary))
            f=json.loads(full);b=json.loads(bounded)
            self.assertEqual(f['process_accounting'],b['process_accounting'])
            self.assertEqual(f['processes'],b['processes'])
            self.assertEqual([g['name'] for g in f['process_groups']],[g['name'] for g in b['process_groups']])
            self.assertTrue(all(not g['members'] for g in b['process_groups']))

    def test_irq_parser_rejects_out_of_range_duplicate_cpu_ids_and_long_actions(self):
        with tempfile.TemporaryDirectory() as d:
            state=str(pathlib.Path(d)/'previous')
            for header in (' CPU0 CPU00',' CPU0 CPU9999',' CPU00000000000000000001 CPU2'):
                out=json.loads(self.run_awk('irq-detail.awk',header+'\n101: 1 2 GIC DP_EXT_IRQ\n',state=state,now=20))
                self.assertEqual(out['irq_rows'],[])
                self.assertEqual(out['irq_cpu_count'],0)
            out=json.loads(self.run_awk('irq-detail.awk',' CPU0 CPU2\n101: 1 2 GIC ath11k-'+('x'*130)+'\n102: 3 4 GIC ce1\n',state=state,now=20))
            self.assertEqual(out['irq_invalid'],1)
            self.assertEqual([r['irq'] for r in out['irq_rows']],[102])
            self.assertEqual(out['irq_cpu_ids'],[0,2])

    def test_process_memory_extreme_names_shrink_ranked_subset_without_losing_totals(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);mapping=root/'services';paths=[]
            mapping.write_text(''.join(f'{pid} svc{pid}{"a"*70} pkg{pid}{"b"*150}\n' for pid in range(100,164)))
            for pid in range(100,164):
                name=f'task{pid}'+('c'*70)
                proc=root/str(pid);proc.mkdir()
                status=proc/'status';paths.append(str(status))
                status.write_text(f'Name: {name}\nPid: {pid}\nPPid: 1\nVmRSS: {pid*1000000} kB\n')
                (proc/'stat').write_text(f'{pid} ({name}) S '+' '.join(['0']*18+['100'])+'\n')
                (proc/'smaps_rollup').write_text(f'Pss: {pid*500000} kB\n')
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            def read(*options):
                return subprocess.check_output(args+['-v','read_pss=1',*options,'-f',str(self.lib/'process-memory.awk'),str(mapping),*paths],text=True)
            full=json.loads(read('-v','summary_only=1'))
            self.assertGreater(len(json.dumps(full,separators=(',',':')).encode()),10500)
            for budget in (10500,5000,1000):
                raw=read('-v',f'max_bytes={budget}')
                self.assertLessEqual(len(raw.encode()),budget)
                result=json.loads(raw);a=result['process_accounting'];groups=result['process_groups']
                self.assertEqual(a,full['process_accounting'])
                self.assertEqual(sum(g['count'] for g in groups)+result['process_group_omitted_count'],a['scanned'])
                self.assertEqual(sum(g['rss_kb'] for g in groups)+result['process_group_omitted_rss_kb'],a['rss_kb'])
                self.assertEqual(sum(g['pss_kb'] or 0 for g in groups)+result['process_group_omitted_pss_kb'],a['measured_pss_kb'])
                self.assertEqual([g['name'] for g in groups],[g['name'] for g in full['process_groups'][:len(groups)]])
            self.assertEqual(len(json.loads(read('-v','max_bytes=1000'))['process_groups']),0)

    def test_sparse_admission_checks_timestamp_and_exact_expanded_cost(self):
        def check(data,key='stamp',uptime=10):
            return self.run_awk('sparse-admission.awk',data+'\n',key=key,uptime=uptime).strip()
        fragment='"data":{"message":"a:b,c"},"stamp": 10.0 '
        self.assertEqual(check(fragment),f'ready {len(fragment)} {len(fragment)+1+fragment.count(":")+fragment.count(",")}')
        self.assertEqual(check('"stamp":11'),'future')
        self.assertEqual(check('"stamp":null'),'invalid')
        self.assertEqual(check('"stamp":1,"another":2'),'invalid')
        self.assertEqual(check('"legacy":true'),'ready 13 15')
    def test_process_memory_report_fits_budget_without_losing_scan_totals(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            mapping=root/'services'
            # Maximal valid names and package versions create a report that
            # would exceed the wire budget even without individual children.
            mapping.write_text(''.join(f'{100+i*8} svc{i:02d}'+ 'x'*75 +
                                       ' pkg'+str(i).zfill(2)+'y'*155+'\n' for i in range(32)))
            paths=[]
            rss_total=pss_total=0
            for i in range(260):
                pid=100+i
                parent=1 if i%8==0 else 100+(i//8)*8
                name=f'task{i:03d}'+'z'*73
                rss=1000+i
                pss=500+i
                proc=root/str(pid);proc.mkdir()
                status=proc/'status'
                status.write_text(f'Name:\t{name}\nPid:\t{pid}\nPPid:\t{parent}\nVmRSS:\t{rss} kB\n')
                (proc/'stat').write_text(f'{pid} ({name}) S '+' '.join(['0']*18+['100'])+'\n')
                (proc/'smaps_rollup').write_text(f'Pss: {pss} kB\nPrivate_Clean: 10 kB\nPrivate_Dirty: 20 kB\n')
                paths.append(status)
                if i<256:
                    rss_total+=rss
                    pss_total+=pss
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            raw=subprocess.check_output(args+['-v','read_pss=1','-v','max_bytes=10500','-f',str(self.lib/'process-memory.awk'),str(mapping),*map(str,paths)])
            self.assertLessEqual(len(raw),10500)
            report=json.loads(raw)
            self.assertEqual(report['process_accounting'], {'observed':260,'scanned':256,'pss_measured':256,'omitted':4,'rss_kb':rss_total,'measured_pss_kb':pss_total})
            groups=report['process_groups']
            self.assertGreater(len(groups),0)
            self.assertLess(len(groups),32)
            self.assertEqual(sum(g['count'] for g in groups)+report['process_group_omitted_count'],256)
            self.assertEqual(sum(g['rss_kb'] for g in groups)+report['process_group_omitted_rss_kb'],rss_total)
            self.assertEqual(sum(g['pss_kb'] for g in groups)+report['process_group_omitted_pss_kb'],pss_total)
            self.assertEqual(len(report['processes']),8)
            self.assertTrue(all(g['pss_count']==g['count'] for g in groups))
            self.assertEqual([g['rss_kb'] for g in groups],sorted([g['rss_kb'] for g in groups],reverse=True))
            self.assertLessEqual(sum(len(g['members']) for g in groups),64)
            self.assert_v2_report_budget('process_memory',{**report,'processes_uptime_s':40})

    def test_running_package_dependency_graph_is_bounded_and_nonadditive(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            installed=root/'installed'
            installed.write_text('P:package-a\nV:1.0-r1\nD:package-b>=1 so:libunknown.so.0\n\nP:package-b\nV:1.0-r1\nD:package-c package-a\n\nP:package-c\nV:1.0-r1\n\n')
            services=root/'services';services.write_text('101 a package-a-1.0-r1\n102 b package-b-1.0-r1\n103 c package-c-1.0-r1\n')
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            data=json.loads(subprocess.check_output(args+['-f',str(self.lib/'package-dependencies.awk'),str(installed),str(services)],text=True))
            a=next(x for x in data['package_dependencies'] if x['package']=='package-a-1.0-r1')
            self.assertEqual(set(a['running_dependencies']),{'package-b-1.0-r1','package-c-1.0-r1'})
            self.assertEqual(a['unresolved_references'],1)
            self.assertFalse(a['limited'])

    def test_package_graph_retains_bounded_subset_at_worst_case_size(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            names=['pkg'+str(i).zfill(2)+'x'*72 for i in range(24)]
            version='v'+'a'*78
            installed=root/'installed';services=root/'services'
            installed.write_text(''.join(f'P:{name}\nV:{version}\nD:{" ".join(n for n in names if n!=name)}\n\n' for name in names))
            args=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            rows=[f'{i+1} x {name}-{version}\n' for i,name in enumerate(names)]
            services.write_text(''.join(rows))
            cmd=args+['-f',str(self.lib/'package-dependencies.awk'),str(installed),str(services)]
            raw=subprocess.check_output(cmd,text=True)
            services.write_text(''.join(reversed(rows)))
            self.assertEqual(subprocess.check_output(cmd,text=True),raw)
            data=json.loads(raw)
            self.assertLessEqual(len(raw.encode()),10500)
            self.assertGreater(len(data['package_dependencies']),0)
            self.assertGreater(data['package_dependency_omitted'],0)
            self.assertEqual(len(data['package_dependencies'])+data['package_dependency_omitted'],24)
            self.assertTrue(all(r['limited'] for r in data['package_dependencies']))
            item={'stream':'structural','seq':1,'policy_revision':1,'source_ms':10000,'interval_start_ms':None,'observed_at':None,'status':'valid','detail':{'kind':'package_dependencies','payload':data}}
            result=subprocess.run(['node','--import','tsx','--input-type=module','-e',
                "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
                "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
                "import {readFileSync} from 'node:fs';const i=observationSchema.parse(JSON.parse(readFileSync(0,'utf8')));"
                "observationSchema.parse({...i,detail:sanitizeCollectorDetail(i.stream,i.detail)});"],
                input=json.dumps(item),text=True,capture_output=True,cwd=ROOT,timeout=20)
            self.assertEqual(result.returncode,0,result.stderr)

    def test_sqm_config_allowlisted_baseline_zero_and_unknown(self):
        fixture="""sqm.@queue[0]=queue
sqm.@queue[0].interface='wan'
sqm.@queue[0].enabled='1'
sqm.@queue[0].download='30000'
sqm.@queue[0].upload='0'
sqm.@queue[0].qdisc='cake'
sqm.@queue[0].script='piece_of_cake.qos'
sqm.@queue[0].ingress_extra='secret raw value'
sqm.other=queue
sqm.other.interface='eth0'
sqm.other.enabled='maybe'
sqm.other.download='bad'
sqm.other.upload='12345'
sqm.other.upload='67890'
sqm.other.script='bad script'
sqm.unrelated=other
sqm.unrelated.interface='secret'
"""
        report=json.loads(self.run_awk('sqm-config.awk',fixture))
        self.assertEqual(report['queue_count'],2)
        a,b=report['queues']
        self.assertEqual(a,{'section':'@queue[0]','interface':'wan','enabled':True,'ingress_kbps':30000,'egress_kbps':0,'qdisc':'cake','script':'piece_of_cake.qos'})
        self.assertEqual(b['interface'],'eth0')
        for key in ('enabled','ingress_kbps','egress_kbps','script'):
            self.assertIsNone(b[key])
        self.assertNotIn('secret',json.dumps(report))
        capped=json.loads(self.run_awk('sqm-config.awk',''.join(f'sqm.q{i}=queue\n' for i in range(15))))
        self.assertEqual((capped['queue_count'],capped['reported_count']), (15,12))
        self.assertEqual(capped['queues'][0]['section'],'q0')

    def test_qdisc_allowlist_and_counters(self):
        source="qdisc cake 8001: dev wan root bandwidth 30Mbit\n Sent 1200 bytes 12 pkt (dropped 0, overlimits 5 requeues 2)\nqdisc fq_codel 8002: dev ifb4wan root\n Sent 99 bytes 1 pkt (dropped 1, overlimits 0 requeues 0)\nqdisc mq 0: dev eth0 root\n Sent 200 bytes 2 pkt (dropped 3, overlimits 4 requeues 5)\n"
        values=json.loads(self.run_awk('qdisc-detail.awk',source))
        self.assertEqual([(v['interface'],v['drops'],v['overlimits']) for v in values],[('wan','0','5'),('ifb4wan','1','0')])

    def test_cake_tins_parse_pinned_text_layout_and_do_not_invent_values(self):
        fixture=("qdisc cake 1: dev wan root bandwidth 30Mbit diffserv4\n"
                 " Bulk Best Effort Video Voice\n pkts 1 2 3 4\n bytes 10 9007199254740993 30 40\n"
                 " drops 0 1 2 3\n marks 0 2 3 4\n av_delay 900us 2ms 1e+03ms 4ms\n pk_delay 1ms bad 3ms 4ms\n"
                 "qdisc cake 2: dev ifb root besteffort\n Tin 0\n pkts 5\n marks 0\n"
                 "qdisc fq_codel 3: dev lan root\n pkts 999\n")
        report=json.loads(self.run_awk('cake-tins.awk',fixture))
        self.assertEqual(report['queue_count'],2)
        a,b=report['queues']
        self.assertEqual([t['name'] for t in a['tins']],['Bulk','Best Effort','Video','Voice'])
        self.assertEqual(a['tins'][1]['bytes'],'9007199254740993')
        self.assertEqual(a['tins'][0]['avg_delay_ms'],0.9)
        self.assertEqual(a['tins'][2]['avg_delay_ms'],1000)
        self.assertIsNone(a['tins'][1]['peak_delay_ms'])
        self.assertEqual(b['tins'],[{'name':'Tin 0','packets':'5','ecn_marks':'0'}])
        many=json.loads(self.run_awk('cake-tins.awk',('qdisc cake 1: dev wan root\n Tin 0\n pkts 5\n')*6))
        self.assertEqual((many['queue_count'],many['reported_count']),(6,4))

    def test_cake_shaper_rates_capacity_and_delay_units(self):
        fixture=("qdisc cake 1: dev wan root bandwidth 27.5Mbit diffserv4\n Sent 1 bytes 1 pkt\n"
                 " capacity estimate: 90Mbit\n av_delay 900us 2.5ms 1ms 0us\n pk_delay 3ms 10ms 0us 1ms\n"
                 "qdisc cake 2: dev ifb4wan root bandwidth 500Kbit autorate-ingress\n Sent 2 bytes 2 pkt\n"
                 " capacity estimate: 1.25Mbit\n av_delay 1ms bad\n"
                 "qdisc cake 3: dev other root unlimited\n Sent 3 bytes 3 pkt\n"
                 "qdisc fq_codel 4: dev lan root\n Sent 4 bytes 4 pkt\n")
        a,b,c,d=json.loads(self.run_awk('qdisc-detail.awk',fixture))
        self.assertEqual((a['bandwidth_bps'],a['capacity_estimate_bps'],a['rate_mode']),(27500000,90000000,'limited'))
        self.assertEqual((a['max_tin_avg_delay_ms'],a['max_tin_peak_delay_ms']),(2.5,10))
        self.assertEqual((b['bandwidth_bps'],b['capacity_estimate_bps'],b['rate_mode']),(500000,1250000,'kernel_autorate_ingress'))
        self.assertIsNone(b['max_tin_avg_delay_ms'])
        self.assertEqual(c['rate_mode'],'unlimited')
        self.assertIsNone(c['bandwidth_bps'])
        self.assertIsNone(d['capacity_estimate_bps'])

    def test_cake_tin_backlog_does_not_override_queue_backlog(self):
        fixture="qdisc cake 1: dev wan root\n Sent 100 bytes 3 pkt\n backlog 100b 3p requeues 0\n Bulk Best Effort Video Voice\n backlog 0b 100b 0b 0b\n"
        row=json.loads(self.run_awk('qdisc-detail.awk',fixture))[0]
        self.assertEqual((row['backlog_bytes'],row['backlog_packets']),('100','3'))

    def test_qdisc_backlog_ecn_missing_and_malformed_values(self):
        fixture=("qdisc fq_codel 1: dev wan root\n Sent 123 bytes 4 pkt (dropped 0, overlimits oops12 requeues 0)\n"
                 " backlog 500b 2p requeues 0\n  maxpacket 1000 ecn_mark 4\n"
                 "qdisc cake 2: dev ifb root\n Sent 7 bytes 1 pkt (dropped 0, overlimits 0 requeues 0)\n")
        a,b=json.loads(self.run_awk('qdisc-detail.awk',fixture))
        self.assertEqual((a['backlog_bytes'],a['backlog_packets'],a['ecn_marks']),('500','2','4'))
        self.assertIsNone(a['overlimits'])
        self.assertIsNone(b['backlog_bytes'])
        self.assertIsNone(b['ecn_marks'])

    def test_conntrack_header_defined_totals_and_invalid_rows(self):
        fixture='entries drop early_drop insert_failed search_restart\n00000010 00000002 00000000 ffffffff 00000003\n00000010 00000004 00000001 00000001 00000000\n'
        result=json.loads(self.run_awk('conntrack.awk',fixture))
        self.assertTrue(result['complete'])
        self.assertEqual(result['cpu_rows'],2)
        self.assertEqual(result['counters'],{'drop':'6','early_drop':'1','insert_failed':'4294967296','search_restart':'3'})
        self.assertNotIn('entries',result['counters'])
        invalid=json.loads(self.run_awk('conntrack.awk',fixture+'0 0 badhex 0 0\n'))
        self.assertFalse(invalid['complete'])
        self.assertEqual(invalid['counters'],{})

    def test_irq_distribution_uses_per_core_delta_and_ignores_other_devices(self):
        with tempfile.TemporaryDirectory() as d:
            state=str(pathlib.Path(d)/'irq')
            fixture=" CPU0 CPU1 CPU2 CPU3\n101: 100 20 30 40 GIC 0001:01:00.0 DP_EXT_IRQ\n97: 10 0 0 1 GIC 0001:01:00.0 ce1\n55: 1 2 3 4 GIC private-name\n"
            first=json.loads(self.run_awk('irq-detail.awk',fixture,state=state,now=10))
            self.assertEqual(first['irq_rows'][0]['delta'],[None,None,None,None])
            pathlib.Path(state+'.new').replace(state)
            second=json.loads(self.run_awk('irq-detail.awk',fixture.replace('100 20 30 40','120 25 30 1'),state=state,now=40))
            self.assertEqual(second['irq_rows'][0]['delta'],[20,5,0,None])
            self.assertNotIn('private-name',json.dumps(second))
            self.assertNotIn('0001:',json.dumps(second))

    def test_irq_extreme_rows_fit_combined_payload_budget(self):
        with tempfile.TemporaryDirectory() as d:
            state=str(pathlib.Path(d)/'irq')
            header=' '.join('CPU%d'%i for i in range(8))+'\n'
            def fixture(n):
                return header+''.join(f'{i+1}: '+(' '.join([str(n)]*8))+' GIC ath11k_'+'x'*120+'\n' for i in range(24))
            first=json.loads(self.run_awk('irq-detail.awk',fixture(100000000000000),state=state,now=10))
            pathlib.Path(state+'.new').replace(state)
            second=json.loads(self.run_awk('irq-detail.awk',fixture(999999999999999),state=state,now=40))
            for result in (first,second):
                self.assertGreater(result['irq_omitted'],0)
                self.assertEqual(len(result['irq_rows'])+result['irq_omitted'],24)
                self.assertLessEqual(len(json.dumps(result).encode()),8100)
                self.assert_v2_report_budget('hardware',{'hardware':result,'conntrack_events':None,'hardware_uptime_s':40})
            self.assertTrue(all(row['delta']==[899999999999999]*8 for row in second['irq_rows']))

    def test_irq_cpu_identity_and_invalid_row_never_reuses_counts(self):
        with tempfile.TemporaryDirectory() as d:
            state=str(pathlib.Path(d)/'irq')
            def sample(t, fixture):
                result=json.loads(self.run_awk('irq-detail.awk',fixture,state=state,now=t))
                pathlib.Path(state+'.new').replace(state)
                return result
            sample(10,'CPU0 CPU2\n101: 10 100 GIC DP_EXT_IRQ\n')
            result=sample(40,'CPU2 CPU0\n101: 110 15 GIC DP_EXT_IRQ\n97: 3 bad GIC ce1\n')
            self.assertEqual(result['irq_cpu_ids'],[2,0])
            self.assertEqual(result['irq_rows'][0]['delta'],[10,5])
            self.assertEqual(result['irq_invalid'],1)
            self.assertEqual(len(result['irq_rows']),1)
            self.assertEqual(result['irq_window_s'],30)
            reset=sample(1,'CPU2 CPU0\n101: 120 20 GIC DP_EXT_IRQ\n')
            self.assertEqual(reset['irq_rows'][0]['delta'],[None,None])

    def test_memory_and_pressure(self):
        r = json.loads(self.run_awk('memory.awk', 'MemTotal: 500000 kB\nMemFree: 12000 kB\nMemAvailable: 140000 kB\nSlab: 12000 kB\nSReclaimable: 8000 kB\nSUnreclaim: 4000 kB\nCached: 30000 kB\n'))
        self.assertEqual(r['mem_available_kb'], 140000)
        self.assertEqual(r['sunreclaim_kb'], 4000)

    def test_memory_accounting_keeps_shared_ram_and_residual_separate(self):
        counters = {
            'MemTotal': 1000, 'MemFree': 200, 'MemAvailable': 400, 'AnonPages': 300,
            'Cached': 160, 'Shmem': 60, 'Buffers': 40, 'SwapCached': 5, 'Slab': 80,
            'SReclaimable': 30, 'KReclaimable': 40, 'KernelStack': 10,
            'PageTables': 20, 'SecPageTables': 2, 'Percpu': 3, 'VmallocUsed': 75,
        }
        text = ''.join(f'{key}: {value} kB\n' for key, value in counters.items())
        result = dict(line.split() for line in self.run_awk('memory.awk', text, mode='accounting').splitlines())
        self.assertEqual(result['file_cache'], '100')
        self.assertEqual(result['other_reclaimable_kernel'], '10')
        self.assertEqual(result['counter_difference'], '175')
        self.assertNotIn('swap_cache', result)
        self.assertNotIn('VmallocUsed', result)
        self.assertNotIn('counter_difference', self.run_awk('memory.awk', 'MemTotal: 100 kB\n', mode='accounting'))
        too_much = text.replace('MemTotal: 1000', 'MemTotal: 800')
        self.assertIn('counter_difference -25\n', self.run_awk('memory.awk', too_much, mode='accounting'))

    def test_cpu_modes_split_guest_without_double_counting(self):
        with tempfile.TemporaryDirectory() as directory:
            state = str(pathlib.Path(directory) / 'cpu')
            first = 'cpu 100 20 50 800 20 10 20 0 30 10\n'
            second = 'cpu 120 30 60 850 25 10 25 0 38 12\n'
            self.run_awk('cpu.awk', first, state=state)
            modes = json.loads(self.run_awk('cpu.awk', second, state=state))['modes']
            self.assertEqual((modes['user'], modes['nice'], modes['guest'], modes['guest_nice']), (12, 8, 8, 2))
            self.assertAlmostEqual(sum(modes.values()), 100)

    def test_reserved_memory_reports_sizes_only_for_complete_dt_tuples(self):
        def decode(reg, address_cells, size_cells):
            return self.run_awk('memory-detail.awk', reg+'\n', mode='reg', address_cells=address_cells, size_cells=size_cells)
        self.assertEqual(decode('00000000800000000000000002b0000000000000830000000000000000100000', 2, 2), '46137344\n')
        self.assertEqual(decode('8000000000100000', 1, 1), '1048576\n')
        self.assertEqual(decode('00000000800000000000000002b000', 2, 2), '')

    def test_allocator_detail_uses_backing_pages_and_strips_function_context(self):
        slabs = 'slabinfo - version: 2.1\n# header\nkmalloc-64 40 64 64 32 2 : tunables 0 0 0 : slabdata 2 3 0\n'
        self.assertEqual(self.run_awk('memory-detail.awk', slabs, mode='slab', page_kb=4), '24576 2560 kmalloc-64\n')
        source = 'allocinfo - version: 2.0\n# header\n 4096 2 drivers/net/ethernet/qualcomm/ppe/ppe.c:123 func:ppe_probe [qcom_ppe]\n 20000 3 mm/foo.c:4 func:bar accurate:no\n 2048 1 mm/bar.c:10 func:baz\n 8192 4 mm/high.c:2 func:bar\n'
        self.assertEqual(self.run_awk('memory-detail.awk', source, mode='allocinfo'), '8192 4 mm/high.c:2\n4096 2 drivers/net/ethernet/qualcomm/ppe/ppe.c:123\n2048 1 mm/bar.c:10\n')
        legacy = 'allocinfo - version: 1.0\n1024 1 mm/legacy.c:10 legacy_func\n'
        self.assertEqual(self.run_awk('memory-detail.awk', legacy, mode='allocinfo'), '1024 1 mm/legacy.c:10\n')

    def test_logs_redact_and_group_and_burst_bound(self):
        data = ('Wed Nov 25 10:00:00 2026 daemon.err hostapd: failed peer 192.168.1.25 aa:bb:cc:dd:ee:ff password=hunter2\n' * 20)
        rows = [json.loads(x) for x in self.run_awk('logs.awk', data, uptime=50, threshold=5, budget=8).splitlines()]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['count'], 8)
        self.assertNotIn('hunter2', rows[0]['message'])
        self.assertNotIn('192.168.1.25', rows[0]['message'])
        self.assertNotIn('aa:bb', rows[0]['message'])
        self.assertEqual(rows[0]['severity'], 3)

    def test_logs_redact_bare_credentials_and_sensitive_service_names(self):
        prefix='Wed Nov 25 10:00:00 2026 daemon.err '
        key='nxd_'+'a'*64
        code='nxe_'+'b'*64
        jwt='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature'
        data=''.join(prefix+line+'\n' for line in [
            'test: '+key,
            'test: '+code,
            'test: '+jwt,
            key+': failed',
            '192.0.2.25: failed',
            'test: psk=wifi-credential',
        ])
        for addresses in (0,1):
            raw=self.run_awk('logs.awk',data,uptime=10,threshold=7,addresses=addresses)
            self.assertNotIn(key,raw)
            self.assertNotIn(code,raw)
            self.assertNotIn(jwt,raw)
            self.assertNotIn('wifi-credential',raw)
            if not addresses:self.assertNotIn('192.0.2.25',raw)
            self.assertEqual(sum(json.loads(row)['count'] for row in raw.splitlines()),6)

    def test_v2_reader_suppresses_dns_and_alternate_secrets_and_unproven_wall_time(self):
        prefix='Wed Nov 25 10:00:00 2026 daemon.err '
        data=''.join(prefix+line+'\n' for line in [
            'AdGuardHome: upstream lookup private.example','unbound: query private.example',
            'kernel: refresh_token=fixture','kernel: SSID=private-network',
            'kernel: sb_secret_fixture','kernel: ghp_fixture',
            'kernel: ordinary queue failure'])
        rows=[json.loads(x) for x in self.run_awk('logs.awk',data,uptime=50,threshold=7,synced=1,private_v2=1,no_wall=1).splitlines()]
        self.assertEqual(sum(r['count'] for r in rows),5)
        self.assertTrue(all(r['first_at'] is None and r['last_at'] is None for r in rows))
        self.assertEqual({r['message'] for r in rows},{'[credential-bearing log redacted]','ordinary queue failure'})
        self.assertNotIn('private',json.dumps(rows))

    def test_log_json_escapes_and_ipv6_redaction(self):
        line = 'Wed Nov 25 10:00:00 2026 daemon.err test: peer 2001:db8::42 says "failed" at C:\\tmp\\name\n'
        row = json.loads(self.run_awk('logs.awk', line, uptime=10, threshold=7, budget=100))
        self.assertNotIn('2001:db8::42', row['message'])
        self.assertIn('"failed"', row['message'])
        self.assertIn('C:\\tmp', row['message'])

    def test_trusted_utc_log_first_last_timestamps(self):
        lines='Wed Nov 25 10:00:00 2026 daemon.err test: failed\nWed Nov 25 10:00:03 2026 daemon.err test: failed\n'
        row=json.loads(self.run_awk('logs.awk',lines,uptime=10,threshold=5,budget=100,synced=1))
        self.assertEqual(row['first_at'],'2026-11-25T10:00:00Z')
        self.assertEqual(row['last_at'],'2026-11-25T10:00:03Z')
        self.assertEqual(row['count'],2)

    def test_ntp_events_clear_invalid_stratum_marker(self):
        root = pathlib.Path(__file__).resolve().parents[2]
        hook = root/'openwrt/nicx-telemetry/files/etc/hotplug.d/ntp/90-nicx-telemetry'
        with tempfile.TemporaryDirectory() as directory:
            marker = pathlib.Path(directory)/'sync-marker'
            script = hook.read_text().replace('/tmp/nicx-telemetry-clock-synced', str(marker))
            shell = [os.environ['NICX_BUSYBOX'], 'ash'] if os.environ.get('NICX_BUSYBOX') else ['sh']
            for action, stratum in (('step',''), ('periodic','16'), ('stratum','0'), ('stratum','invalid'), ('unsync','1')):
                with self.subTest(action=action, stratum=stratum):
                    subprocess.run(shell+['-c',script],env=dict(os.environ,ACTION='periodic',stratum='3'),check=True)
                    self.assertFalse(marker.exists())
                    self.assertTrue(pathlib.Path(str(marker)+".v2").exists())
                    subprocess.run(shell+['-c',script],env=dict(os.environ,ACTION=action,stratum=stratum),check=True)
                    self.assertFalse(marker.exists())
                    self.assertFalse(pathlib.Path(str(marker)+".v2").exists())


    def test_ntp_proof_epoch_refresh_step_and_reboot_binding(self):
        hook=ROOT/'openwrt/nicx-telemetry/files/etc/hotplug.d/ntp/90-nicx-telemetry'
        with tempfile.TemporaryDirectory() as directory:
            marker=pathlib.Path(directory)/'sync-marker'
            proof=pathlib.Path(str(marker)+'.v2')
            script=hook.read_text().replace('/tmp/nicx-telemetry-clock-synced',str(marker))
            shell=[os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['sh']
            def fire(action):
                subprocess.run(shell+['-c',script],env=dict(os.environ,ACTION=action,stratum='3'),check=True)
                return proof.read_text().split()
            a=fire('stratum')
            self.assertEqual(a[0],pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip())
            self.assertEqual(fire('periodic')[1],a[1])
            self.assertNotEqual(fire('step')[1],a[1])
            current=proof.read_text().split()
            proof.write_text('other '+' '.join(current[1:])+'\n')
            self.assertNotEqual(fire('periodic')[1],current[1])


    def test_ntp_proof_periodic_refresh_rotates_after_staleness_or_wall_step(self):
        hook=ROOT/'openwrt/nicx-telemetry/files/etc/hotplug.d/ntp/90-nicx-telemetry'
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            marker=root/'sync-marker';proof=root/'sync-marker.v2'
            script=hook.read_text().replace('/tmp/nicx-telemetry-clock-synced',str(marker)).replace('/proc/uptime',str(root/'uptime')).replace('date +%s','cat "'+str(root/'wall')+'"')
            shell=[os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['sh']
            def fire(mono,wall,action='periodic'):
                (root/'uptime').write_text(str(mono)+' 0\n')
                (root/'wall').write_text(str(wall)+'\n')
                subprocess.run(shell+['-c',script],env=dict(os.environ,ACTION=action,stratum='3'),check=True)
                return proof.read_text().split()[1]
            epoch=fire(100,1800000100)
            self.assertEqual(fire(700,1800000700),epoch)
            stale=fire(2501,1800002501)
            self.assertNotEqual(stale,epoch)
            stepped=fire(2511,1800002600)
            self.assertNotEqual(stepped,stale)
            self.assertEqual(fire(2521,1800002610),stepped)
            self.assertNotEqual(fire(2522,1800002611,'step'),stepped)

    def test_stream_rechecks_clock_before_every_timestamp(self):
        with tempfile.TemporaryDirectory() as directory:
            spool = pathlib.Path(directory)
            marker = spool/'sync-marker'
            marker.touch()
            awk = [os.environ['NICX_BUSYBOX'], 'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
            args = awk + ['-v', 'stream=1', '-v', f'spool={spool}', '-v', f'clock_marker={marker}',
                          '-v', 'threshold=7', '-f', str(self.lib/'logs.awk')]
            with subprocess.Popen(args, stdin=subprocess.PIPE, text=True) as process:
                process.stdin.write('Wed Nov 25 10:00:00 2026 daemon.err test: before\n__NICX_TICK__\n')
                process.stdin.flush()
                first = spool/'1.ready'
                deadline = time.monotonic()+5
                while not first.exists() and time.monotonic()<deadline:
                    time.sleep(.01)
                if not first.exists():
                    process.kill()
                    self.fail('log collector did not emit its first group')
                marker.unlink()
                process.communicate('Wed Nov 25 10:00:03 2026 daemon.err test: after\n__NICX_TICK__\n', timeout=5)
                self.assertEqual(process.returncode, 0)
                self.assertEqual(json.loads(first.read_text())['first_at'], '2026-11-25T10:00:00Z')
                after = json.loads((spool/'2.ready').read_text())
                self.assertIsNone(after['first_at'])
                self.assertIsNone(after['last_at'])

    def test_sensitive_dns_logs_omitted(self):
        prefix = 'Wed Nov 25 10:00:00 2026 daemon.info '
        data = ''.join(prefix + line + '\n' for line in (
            'dnsmasq[1]: query[A] secret.example from 1.2.3.4',
            'dnsmasq[1]: config secret.example is 1.2.3.4',
            'dnsmasq[1]: /etc/hosts secret.example is 1.2.3.4',
            'dnsmasq[1]: CNAME secret.example is target.example',
            'dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.0.2.1 00:00:00:00:00:01 private-host',
            'dnsmasq[1]: started, version 2.91 cachesize 1000',
            'dnsmasq[1]: exiting on receipt of SIGTERM',
        ))
        rows = [json.loads(row) for row in self.run_awk('logs.awk', data, uptime=10, threshold=7).splitlines()]
        self.assertEqual([row['message'] for row in rows], [
            'started, version 2.91 cachesize 1000', 'exiting on receipt of SIGTERM',
        ])


if __name__ == '__main__':
    unittest.main()
