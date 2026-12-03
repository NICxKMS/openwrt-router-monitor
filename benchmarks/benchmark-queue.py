#!/usr/bin/env python3
"""Compare historical shell queue trimming on local fixtures. No native C, router or cloud measurements."""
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
from historical_collectors import PREFIX, REVISION, materialize_library


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', help='Trusted local git revision of common.sh')
    parser.add_argument('--runs', type=int, default=10)
    args = parser.parse_args()
    if not 1 <= args.runs <= 100:
        parser.error('--runs must be between 1 and 100')
    old = subprocess.check_output(
        ['git', 'show', f'{args.baseline}:{PREFIX}common.sh'], cwd=ROOT)
    shell = [os.environ['NICX_BUSYBOX'], 'ash'] if os.environ.get('NICX_BUSYBOX') else ['sh']
    with tempfile.TemporaryDirectory() as historical:
        lib = materialize_library(ROOT, Path(historical) / 'reference')
        for count in (1, 60, 120):
            durations = {'old': [], 'new': []}
            for i in range(args.runs):
                results = {}
                for variant in (('old', 'new') if i % 2 == 0 else ('new', 'old')):
                    with tempfile.TemporaryDirectory() as directory:
                        state = Path(directory)
                        queue = state / 'queue'
                        queue.mkdir()
                        (state / 'old.sh').write_bytes(old)
                        for kind in ('l', 's', 'c'):
                            for seq in range(1, 81):
                                (queue / f'{seq:010}.{kind}').write_bytes(b'x' * 4096)
                        env = dict(os.environ, NICX_STATE=directory, NICX_LIB=str(lib))
                        body = ('. "$NICX_STATE/old.sh"; ' if variant == 'old' else '. "$NICX_LIB/common.sh"; ')
                        body += (f'init_state;initial=$(queue_bytes);queue_limit=$((initial-{count}*4096));'
                                 'trim_queue || exit 41;test "$(queue_bytes)" -le "$queue_limit" || exit 42;cat "$STATE/dropped"')
                        start = time.perf_counter()
                        result = subprocess.run(shell + ['-c', body], env=env, text=True, capture_output=True, check=True)
                        durations[variant].append((time.perf_counter() - start) * 1000)
                        results[variant] = (int(result.stdout.strip()), sorted(p.name for p in queue.iterdir()))
                if results['old'] != results['new']:
                    raise AssertionError('Retained records or drop accounting differ')
            print(json.dumps({'evictions': results['new'][0], 'paired_runs': args.runs,
                'old_median_ms': round(statistics.median(durations['old']), 2),
                'new_median_ms': round(statistics.median(durations['new']), 2),
                'retained': len(results['new'][1])}))


if __name__ == '__main__':
    main()
