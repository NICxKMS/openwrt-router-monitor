#!/usr/bin/env python3
"""Local fixture comparison of memory scanning and idle sparse admission."""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests/router'))
from test_envelope import Envelope, LIB, STAGING
from historical_collectors import materialize_library


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', help='Trusted compatible local git revision')
    parser.add_argument('--runs', type=int, default=10)
    args = parser.parse_args()
    if not 1 <= args.runs <= 100:
        parser.error('--runs must be 1–100')
    if not (STAGING / 'bin/jshn').exists():
        parser.error('Set NICX_TEST_STAGING to native jshn staging directory')
    def old(name):
        return subprocess.check_output(['git', 'show', f'{args.baseline}:{(LIB / name).relative_to(ROOT)}'], cwd=ROOT)
    awk = [os.environ['NICX_BUSYBOX'], 'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
    times = {'old': [], 'new': []}
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        reference = materialize_library(ROOT, root / "reference")
        baseline = root / 'old.awk'
        baseline.write_bytes(old('process-memory.awk'))
        mapping = root / 'services'
        mapping.write_text(''.join(f'{pid} service{pid} package{pid}-1.0-r1\n' for pid in range(100,164,2)))
        paths = []
        for pid in range(100,164):
            name = 'long_process_name_' + str(pid)
            proc = root / str(pid)
            proc.mkdir()
            status = proc / 'status'
            paths.append(str(status))
            status.write_text(f'Name: {name}\nPid: {pid}\nPPid: {1 if pid%2==0 else pid-1}\nVmRSS: {pid*10} kB\n')
            (proc / 'stat').write_text(f'{pid} ({name}) S '+' '.join(['0']*18+['100'])+'\n')
            (proc / 'smaps_rollup').write_text(f'Pss: {pid*5} kB\n')
        for i in range(args.runs):
            outputs = {}
            for variant in (('old','new') if i%2==0 else ('new','old')):
                start = time.perf_counter()
                def run(script, *opts):
                    return subprocess.check_output(awk+['-v','read_pss=1',*opts,'-f',str(script),str(mapping),*paths])
                if variant == 'old':
                    data = run(baseline)
                    if len(data)>10500:
                        data = run(baseline,'-v','summary_only=1')
                    else:
                        raise AssertionError('Fixture did not exercise size fallback')
                else:
                    data = run(reference/'process-memory.awk','-v','max_bytes=10500')
                times[variant].append((time.perf_counter()-start)*1000)
                outputs[variant] = json.loads(data)
            if outputs['old'] != outputs['new']:
                raise AssertionError('Process summary differs')
    print(json.dumps({'case':'64-process size fallback','paired_runs':args.runs,
        'old_median_ms':round(statistics.median(times['old']),2),'new_median_ms':round(statistics.median(times['new']),2)}))
    times = {'old': [], 'new': []}
    old_collectors = old('collectors.sh')
    for i in range(args.runs):
        for variant in (('old','new') if i%2==0 else ('new','old')):
            fixture = Envelope('test_live_host_collectors_produce_bounded_sample')
            fixture.setUp()
            try:
                (fixture.state/'old-collectors.sh').write_bytes(old_collectors)
                body = ('. "$STATE/old-collectors.sh"; ' if variant=='old' else '') + """
uptime_now(){ uptime=$fixture_uptime; }
collect_network(){ printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/network.json"; }
collect_memory_activity(){ printf '%s\n' "$fixture_uptime" > "$STATE/memory-activity.last"; }
collect_softnet(){ :; }
for fixture_uptime in 10 20 30 40 50 60 70 80 90 100 110 120;do
    collect_sample || exit 41
done
cat "$STATE/sample"
"""
                start = time.perf_counter()
                data = json.loads(fixture.shell(body))
                times[variant].append((time.perf_counter()-start)*1000)
                # Later historical samples use an explicit compact marker
                # instead of duplicating the same memory columns. Check both
                # representations against the actual collection input.
                meminfo = data['detail']['meminfo']
                collected = json.loads((fixture.state/'memory.json').read_text())
                if meminfo == {'_from_sample_columns': True}:
                    meminfo = collected
                for field in ('mem_available_kb', 'mem_total_kb'):
                    assert data[field] == meminfo[field] == collected[field]
            finally:
                fixture.doCleanups()
    print(json.dumps({'case':'12 core samples without dirty sparse groups','paired_runs':args.runs,
        'old_median_ms':round(statistics.median(times['old']),2),'new_median_ms':round(statistics.median(times['new']),2)}))


if __name__ == '__main__':
    main()
