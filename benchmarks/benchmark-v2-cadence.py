#!/usr/bin/env python3
"""Measure historical shell V2 fixture items and file allocation, not native C or router CPU,
actual traffic, database allocation or compressed HTTP bytes. No cloud or router
connection. Output contains only counts, sizes and status names, never payloads.
"""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests/router'))
from test_v2_agent import V2Agent
from test_envelope import STAGING
from historical_collectors import REVISION, materialize_library
import tempfile

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runs', type=int, default=3)
    args = parser.parse_args()
    if not 1 <= args.runs <= 20 or not (STAGING / 'bin/jshn').exists():
        parser.error('Use 1–20 runs and host jshn NICX_TEST_STAGING')
    with tempfile.TemporaryDirectory() as directory:
        registry = materialize_library(ROOT, Path(directory) / 'reference') / 'v2-streams.tsv'
        rows = [line.split() for line in registry.read_text().splitlines()]
    output = {row[0]: [] for row in rows}
    for _ in range(args.runs):
        fixture = V2Agent()
        fixture.setUp()
        try:
            limits = ''.join(f'{name} {int(pub)*1000} {points} {size} {priority}\\n' for name, sample, pub, minimum, maximum, points, size, priority in rows)
            fixture.shell("printf '"+limits+"' > \"$STATE/limits\"; "
                          "for stream in cpu memory traffic temperature; do v2_capture \"$stream\" || exit 61; done; "
                          "for stream in "+" ".join(row[0] for row in rows if row[0] not in ('cpu','memory','traffic','temperature'))+
                          "; do v2_capture_slow \"$stream\" && v2_finish_slow \"$stream\" || exit 62; done")
            seen=set()
            for path in (fixture.state/'spool').iterdir():
                raw=path.read_bytes()
                item=json.loads(raw)
                name=item['stream']
                if name in seen or name not in output:
                    raise ValueError('Unexpected observation')
                seen.add(name)
                # Matches historical shell conservative seal charging, including newline.
                output[name].append((len(raw),len(raw)+raw.count(b':')+raw.count(b','),path.stat().st_blocks*512,item['status']))
            if seen != set(output):
                raise ValueError('Incomplete fixture')
        finally:
            fixture.doCleanups()
    print(json.dumps({'runs':args.runs,'head':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
      'reference_revision':REVISION,
      'scope':'WSL historical shell V2 fixture, source availability varies; no native C or physical measurements',
      'families':{name:{'bytes':int(statistics.median(x[0] for x in values)),
                         'charge':max(x[1] for x in values),'allocated':max(x[2] for x in values),
                         'statuses':sorted(set(x[3] for x in values))} for name,values in output.items()}},indent=2))
if __name__=='__main__':
    main()
