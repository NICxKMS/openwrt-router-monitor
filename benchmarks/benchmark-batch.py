#!/usr/bin/env python3
"""Compare historical shell batch sealing against the pinned reference; no native/runtime benchmark."""
import argparse
import json
import statistics
import subprocess
import sys
import time
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests/router'))
from test_envelope import Envelope, LIB, STAGING
from historical_collectors import REVISION, materialize_library

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', help='Local git revision containing the previous agent.sh')
    parser.add_argument('--runs', type=int, default=10)
    parser.add_argument('--measure-staging', action='store_true', help='Measure allocated staging bytes; timings include instrumentation')
    args = parser.parse_args()
    if not 1 <= args.runs <= 100:
        parser.error('--runs must be between 1 and 100')
    if not (STAGING / 'bin/jshn').exists():
        parser.error('Native test jshn required; set NICX_TEST_STAGING')
    previous = subprocess.check_output(
        ['git', 'show', f'{args.baseline}:{(LIB / "agent.sh").relative_to(ROOT)}'], cwd=ROOT)
    fixture = Envelope('test_live_host_collectors_produce_bounded_sample')
    historical = tempfile.TemporaryDirectory()
    fixture.addCleanup(historical.cleanup)
    try:
        fixture.reference_lib = materialize_library(ROOT, Path(historical.name) / 'library')
        fixture.setUp()
        (fixture.state / 'old-agent.sh').write_bytes(previous)
        for count in (0, 100):
            durations = {'old': [], 'new': []}
            staging = {'old': [], 'new': []}
            for i in range(args.runs):
                selected = {}
                for variant in (('old', 'new') if i % 2 == 0 else ('new', 'old')):
                    queue = fixture.state / 'queue'
                    queue.mkdir(exist_ok=True)
                    for path in queue.iterdir():
                        path.unlink()
                    for name in ('pending', 'pending.drops'):
                        (fixture.state / name).unlink(missing_ok=True)
                    for seq in range(1, 7):
                        (queue / f'{seq:010}.s').write_text(json.dumps({'seq': seq, 'detail': {'fixture': 'x' * 1600}}) + '\n')
                    for seq in range(7, 7 + count):
                        (queue / f'{seq:010}.c').write_text(json.dumps({'seq': seq, 'message': 'x' * 380}) + '\n')
                    instrumentation = r'''mv(){
 if [ "$1" = "$STATE/pending.new" ];then
  for f in "$STATE/pending.new" "$STATE/samples.part" "$STATE/logs.part" "$STATE/selected";do
   [ ! -f "$f" ] || du -sk "$f"
  done | awk '{n+=$1}END{print n*1024}' > "$STATE/staging-bytes"
 fi
 command mv "$@"
}
''' if args.measure_staging else ''
                    start = time.perf_counter()
                    output = fixture.shell(('. "$STATE/old-agent.sh"; ' if variant == 'old' else '') +
                        'boot_id=22222222-2222-4222-8222-222222222222\n'+instrumentation+
                        'seal_batch || exit 41;cat "$STATE/pending"')
                    durations[variant].append((time.perf_counter() - start) * 1000)
                    if args.measure_staging:
                        staging[variant].append(int((fixture.state/'staging-bytes').read_text()))
                    batch = json.loads(output)
                    selected[variant] = (batch['samples'], batch['logs'])
                if selected['old'] != selected['new']:
                    raise AssertionError('Selected records differ')
            print(json.dumps({'critical_logs': count, 'paired_runs': args.runs,
                'reference_revision': REVISION, 'scope': 'historical shell fixture',
                'old_median_ms': round(statistics.median(durations['old']), 2),
                'new_median_ms': round(statistics.median(durations['new']), 2),
                **({'old_staging_bytes':int(statistics.median(staging['old'])),'new_staging_bytes':int(statistics.median(staging['new']))} if args.measure_staging else {}),
                'samples': len(selected['new'][0]), 'logs': len(selected['new'][1])}))
    finally:
        fixture.doCleanups()

if __name__ == '__main__':
    main()
