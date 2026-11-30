#!/usr/bin/env python3
"""Compare local batch sealing with a baseline commit. No router/cloud contact."""
import argparse
import json
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests/router'))
from test_envelope import Envelope, LIB, STAGING

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', help='Local git revision containing the previous agent.sh')
    parser.add_argument('--runs', type=int, default=10)
    args = parser.parse_args()
    if not 1 <= args.runs <= 100:
        parser.error('--runs must be between 1 and 100')
    if not (STAGING / 'bin/jshn').exists():
        parser.error('Native test jshn required; set NICX_TEST_STAGING')
    previous = subprocess.check_output(
        ['git', 'show', f'{args.baseline}:{(LIB / "agent.sh").relative_to(ROOT)}'], cwd=ROOT)
    fixture = Envelope()
    fixture.setUp()
    try:
        (fixture.state / 'old-agent.sh').write_bytes(previous)
        for count in (0, 100):
            durations = {'old': [], 'new': []}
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
                    start = time.perf_counter()
                    output = fixture.shell(('. "$STATE/old-agent.sh"; ' if variant == 'old' else '') +
                        'boot_id=22222222-2222-4222-8222-222222222222;seal_batch || exit 41;cat "$STATE/pending"')
                    durations[variant].append((time.perf_counter() - start) * 1000)
                    batch = json.loads(output)
                    selected[variant] = (batch['samples'], batch['logs'])
                if selected['old'] != selected['new']:
                    raise AssertionError('Selected records differ')
            print(json.dumps({'critical_logs': count, 'paired_runs': args.runs,
                'old_median_ms': round(statistics.median(durations['old']), 2),
                'new_median_ms': round(statistics.median(durations['new']), 2),
                'samples': len(selected['new'][0]), 'logs': len(selected['new'][1])}))
    finally:
        fixture.doCleanups()

if __name__ == '__main__':
    main()
