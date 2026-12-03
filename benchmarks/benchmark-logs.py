#!/usr/bin/env python3
"""Compare local log import without contacting router or cloud."""
import argparse
import json
from pathlib import Path
import statistics
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests/router'))
from test_envelope import Envelope, LIB, STAGING


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', help='Trusted compatible local git revision')
    parser.add_argument('--runs', type=int, default=10)
    args = parser.parse_args()
    if not 1 <= args.runs <= 100:
        parser.error('--runs must be 1–100')
    if not (STAGING / 'bin/jshn').exists():
        parser.error('Set NICX_TEST_STAGING to native jshn staging directory')
    old = subprocess.check_output(
        ['git', 'show', f'{args.baseline}:{(LIB / "agent.sh").relative_to(ROOT)}'], cwd=ROOT)
    for count in (1, 12, 48):
        times = {'old': [], 'new': []}
        for i in range(args.runs):
            outputs = {}
            for variant in (('old', 'new') if i % 2 == 0 else ('new', 'old')):
                fixture = Envelope('test_live_host_collectors_produce_bounded_sample')
                fixture.setUp()
                try:
                    (fixture.state / 'old.sh').write_bytes(old)
                    logs = fixture.state / 'logs'
                    logs.mkdir()
                    for k in range(0, count, 12):
                        (logs / f'{k // 12}.ready').write_text(''.join(
                            json.dumps({'severity': 2 if j % 3 == 0 else 5,
                                        'service': 'fixture', 'message': 'm' * 300 + str(j),
                                        'count': 1, 'uptime_s': 20, 'observed_at': None,
                                        'first_at': None, 'last_at': None}) + '\n'
                            for j in range(k, min(k + 12, count))))
                    start = time.perf_counter()
                    fixture.shell(('. "$STATE/old.sh"; ' if variant == 'old' else '') +
                                  'import_logs;test ! -e "$STATE/logs/0.ready"')
                    times[variant].append((time.perf_counter() - start) * 1000)
                    rows = []
                    previous = 0
                    for path in sorted((fixture.state / 'queue').iterdir()):
                        row = json.loads(path.read_text())
                        seq = row.pop('seq')
                        assert seq > previous
                        previous = seq
                        rows.append((path.suffix, row))
                    outputs[variant] = rows
                finally:
                    fixture.doCleanups()
            if outputs['old'] != outputs['new'] or len(outputs['new']) != count:
                raise AssertionError('Log content, order or priority differs')
        print(json.dumps({'records': count, 'paired_runs': args.runs,
            'old_median_ms': round(statistics.median(times['old']), 2),
            'new_median_ms': round(statistics.median(times['new']), 2)}))


if __name__ == '__main__':
    main()
