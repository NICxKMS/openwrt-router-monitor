#!/usr/bin/env python3
"""Compare dependency graph collection on synthetic APK v3 metadata."""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests/router'))
from historical_collectors import materialize_library


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runs', type=int, default=20)
    args = parser.parse_args()
    if not 1 <= args.runs <= 100:
        parser.error('--runs must be 1–100')
    shell = [os.environ['NICX_BUSYBOX'], 'ash'] if os.environ.get('NICX_BUSYBOX') else ['sh']
    baseline = """. "$LIB/common.sh"; . "$LIB/collectors.sh"; if [ -r "$DB" ] && [ -s "$STATE/service-roots" ] &&
       [ "$(wc -c < "$DB")" -le 4194304 ] &&
       timeout 3 awk -f "$LIB/package-dependencies.awk" "$DB" "$STATE/service-roots" > "$STATE/packages.new" &&
       [ "$(wc -c < "$STATE/packages.new")" -le 11000 ];then
        mv "$STATE/packages.new" "$STATE/packages.json";: > "$STATE/packages.dirty"
    else exit 41;fi"""
    for count in (64, 512, 1024):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory)
            LIB = materialize_library(ROOT, state / "reference")
            db = state/'installed'
            db.write_text(''.join(f'P:pkg{i}\nV:1.0-r1\nD:pkg{max(0,i-1)}\n' +
                ''.join(f'F:usr/share/pkg{i}\nR:fixture-{n}\n' for n in range(25))+'\n' for i in range(count)))
            (state/'service-roots').write_text(''.join(f'{100+i} svc{i} pkg{i}-1.0-r1\n' for i in range(1, min(count,13))))
            env = dict(os.environ, STATE=directory, LIB=str(LIB), DB=str(db))
            new = '. "$LIB/common.sh"; . "$LIB/collectors.sh"; collect_package_dependencies "$DB"'
            # common.sh normally derives STATE from NICX_STATE.
            env.update(NICX_STATE=directory,NICX_LIB=str(LIB))
            def run(body):
                subprocess.run(shell+['-c',body],env=env,check=True,capture_output=True,timeout=10)
                return json.loads((state/'packages.json').read_text())
            expected=run(baseline)
            assert run(new)==expected
            timings={'old':[],'hit':[],'miss':[]}
            for i in range(args.runs):
                for variant in ('old','hit') if i%2==0 else ('hit','old'):
                    start=time.perf_counter()
                    actual=run(baseline if variant=='old' else new)
                    timings[variant].append((time.perf_counter()-start)*1000)
                    assert actual==expected
                (state/'package-dependencies.cache').unlink(missing_ok=True)
                start=time.perf_counter();actual=run(new);timings['miss'].append((time.perf_counter()-start)*1000)
                assert actual==expected
            print(json.dumps({'packages':count,'db_bytes':db.stat().st_size,'runs':args.runs,
                **{k+'_median_ms':round(statistics.median(v),2) for k,v in timings.items()}}))

if __name__ == '__main__':
    main()
