"""Matched fixture and generated input parity for all Qualcomm sources."""
import json,os,pathlib,random,re,subprocess,sys,tempfile
ROOT=pathlib.Path(sys.argv[1])
cmd=sys.argv[2:]
LIB=ROOT/'openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry'
rng=random.Random(2312)
count=0
def native(kind,name,text):
    return json.loads(subprocess.check_output(cmd+[kind,name],input=text,text=True,timeout=10))
def compare(kind,name,text):
    global count
    a=json.loads(subprocess.check_output(['awk','-v','source='+name,'-f',str(LIB/f'{kind}-snapshot.awk')],input=text,text=True))
    b=native(kind,name,text)
    assert a==b,(kind,name,text[:400],a,b)
    count+=1
fixtures={}
for kind in ('ppe','edma'):
    parts=re.split(r'^--- (\w+) ---\s*$',(ROOT/f'tests/router/fixtures/qualcomm/{kind}.txt').read_text(),flags=re.M)
    fixtures[kind]=dict(zip(parts[1::2],parts[2::2]))
    for name,body in fixtures[kind].items():
        compare(kind,name,body)
for data in ['QUEUE TX/PEND/DROP: 1/8192/0(queue=1)','unknown format','QUEUE TX/PEND/DROP:','QUEUE TX/PEND/DROP: 1/1/1(queue=0001) 2/2/2(queue=1)','QUEUE TX/PEND/DROP: 4294967296/0/0(queue=0)']:
    compare('ppe','qm',data)
for data in ['txdesc[31]:no_desc_avail = 18446744073709551615\ntxdesc[31]:tso_max_seg_exceed = 0\n','txdesc[31]:no_desc_avail = 18446744073709551616\n','txdesc[31]:no_desc_avail = 0\n','txdesc[31]:no_desc_avail = 0\ntxdesc[031]:no_desc_avail = 1\n','header only\n']:
    compare('edma','tx_ring_stats',data)
for _ in range(60):
    order=list(range(rng.randrange(0,300)));rng.shuffle(order)
    text='QUEUE TX/PEND/DROP: '+' '.join(f'{rng.randrange(2**32)}/{rng.randrange(8192)}/{rng.randrange(2)}(queue={i:04})' for i in order)
    compare('ppe','qm',text)
for _ in range(60):
    rows=[]
    for i in rng.sample(range(256),rng.randrange(1,100)):
        rows.append(f'txdesc[{i}]:no_desc_avail = {rng.randrange(2**64)}')
        if rng.randrange(2):rows.append(f'txdesc[{i}]:tso_max_seg_exceed = {rng.randrange(2**64)}')
    rng.shuffle(rows)
    compare('edma','tx_ring_stats','\n'.join(rows))
print('PASS',count,'matched Qualcomm shell/C source cases')
with tempfile.TemporaryDirectory() as d:
    base=pathlib.Path(d)
    for kind in ('ppe','edma'):
        folder=base if kind=='ppe' else base/'edma/stats'
        folder.mkdir(parents=True,exist_ok=True)
        for name,body in fixtures[kind].items():(folder/name).write_text(body)
        snap=json.loads(subprocess.check_output(cmd+[kind,'capture'],cwd=base,text=True,timeout=10))
        assert set(snap['sources'])==set(fixtures[kind])
        assert snap['finished_uptime_s']>=snap['started_uptime_s']
        for name,body in fixtures[kind].items():
            parsed=native(kind,name,body)
            assert snap['sources'][name]==parsed,(kind,name,snap['sources'][name],parsed)
        print(json.dumps({'stream':'diagnostics','seq':1 if kind=='ppe' else 2,'policy_revision':1,'source_ms':round(snap['finished_uptime_s']*1000),'interval_start_ms':None,'observed_at':None,'status':'valid','detail':{'kind':kind,'request_id':'11111111-1111-4111-8111-111111111111','snapshot':snap}},separators=(',',':')))
