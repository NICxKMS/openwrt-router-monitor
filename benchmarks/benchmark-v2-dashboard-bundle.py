#!/usr/bin/env python3
"""Matched V2 overview and history static JS closure, optional local viewer workload.

Use a clean comparison commit with identical lockfile, shared package and
root tsconfig. The candidate is the current dashboard source. Build both
with synthetic public API settings and installed pinned dependencies;
temporary source/archive and build output are removed automatically.
"""
import argparse
import gzip
import io
import json
import math
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DASHBOARD = ROOT / 'apps/dashboard'
VITE = DASHBOARD / 'node_modules/.bin/vite'
UNCHANGED = ('pnpm-lock.yaml', 'package.json', 'pnpm-workspace.yaml', 'packages/shared', 'tsconfig.base.json', 'apps/dashboard/package.json')


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def measure(src, output, env, *, require_v2_only):
    subprocess.run([str(VITE), 'build', '--manifest', '--outDir', str(output)],
                   cwd=src, env=env, check=True, stdout=subprocess.DEVNULL, timeout=60)
    manifest = json.loads((output / '.vite/manifest.json').read_text())
    seen = set()

    def visit(key):
        if key in seen:
            return
        seen.add(key)
        for dep in manifest[key].get('imports', []):
            visit(dep)

    visit(next(k for k, v in manifest.items() if v.get('isEntry')))
    matches = [k for k in manifest if k.endswith('/V2Workspace.tsx')]
    if not matches or (require_v2_only and any(k.endswith('/AuthenticatedWorkspace.tsx') for k in manifest)):
        raise RuntimeError('Expected a V2-only workspace build')
    for k in matches:
        visit(k)

    def sizes(files):
        files = sorted(files)
        data = [(output / f).read_bytes() for f in files]
        return {'files': files, 'raw_bytes': sum(map(len, data)),
                'gzip_bytes': sum(len(gzip.compress(b, compresslevel=6, mtime=0)) for b in data)}

    overview = sizes({manifest[k]['file'] for k in seen if manifest[k]['file'].endswith('.js')})
    for key in [k for k in manifest if k.endswith('/V2History.tsx')]:
        visit(key)
    history = sizes({manifest[k]['file'] for k in seen if manifest[k]['file'].endswith('.js')})
    all_js = sizes({v['file'] for v in manifest.values() if v['file'].endswith('.js')})
    all_css = sizes({f.relative_to(output).as_posix() for f in output.rglob('*.css')})
    return {**overview, 'overview_plus_history': history, 'all_js': all_js, 'all_css': all_css,
            'largest_js_bytes': max((output / f).stat().st_size for f in all_js['files'])}


def project_native_viewer(log, before, after, viewer, current=False):
    """Re-use measured full native body sizes; apply measured browser poll ratio.
    Extra traffic assumptions are explicit, not measured hosted egress."""
    entries = [json.loads(line) for line in log.read_text().splitlines() if line.startswith('{')]
    measurements = [x for x in entries if x.get('type') == 'viewer-egress']
    if not measurements:
        raise ValueError('No native viewer measurement')
    native = measurements[-1]
    counts = native['daily_requests_by_projection']
    sizes = native['responses']
    if current:
        # The PG fixture log measures legacy separate live projections. Do
        # not re-label those smaller bodies as the new owner_overview RPC.
        # Use measured full synthetic browser overview bodies for both sides,
        # retain native measured other projections, and model all 8 visible
        # hours as overview polling (conservative relative to the mixed view).
        def projected(variant, assets):
            runs = viewer['pairs'][variant]
            requests = dict(counts)
            hours = native['visible_hours_per_day']
            requests['live'] = hours * 60
            requests['devices'] = hours * 6 * max(r['ten_visible_minutes']['devices'] for r in runs) + hours
            bodies = dict(sizes)
            bodies['live'] = {
                mode + '_response_bytes': max(math.ceil(r['responses']['live'][mode + '_bytes'] / r['responses']['live']['requests']) for r in runs)
                for mode in ('json', 'gzip')
            }
            monthly = {mode: 30 * sum(n * bodies[k][mode] for k, n in requests.items())
                       for mode in ('json_response_bytes', 'gzip_response_bytes')}
            static = assets['all_js']['raw_bytes'] * 30
            extras = (sum(requests.values()) * 2048 + 20480 + 262144) * 30
            return {'requests_per_day': requests, 'synthetic_overview_body_bytes': bodies['live'],
                    'monthly_body': monthly, 'monthly_full_uncached_js': static,
                    'monthly_assumed_extra': extras,
                    'monthly_uncompressed_sensitivity': monthly['json_response_bytes'] + static + extras}
        return {'scope': '8h/day all overview plus mixed native history/detail/etc measured PG body sizes; overview synthetic browser body (largest run average), full static daily and explicit overhead assumptions; not hosted proof',
                'source': str(log), 'baseline': projected('baseline', before), 'candidate': projected('candidate', after)}
    baseline_poll = viewer['baseline']['ten_visible_minutes']['devices']
    candidate_poll = viewer['candidate']['ten_visible_minutes']['devices']
    if baseline_poll <= 0 or candidate_poll < 0:
        raise ValueError('Invalid measured poll counts')
    updated = dict(counts)
    # One extra manual inventory refresh per visible hour, beyond periodic polls.
    updated['devices'] = math.ceil(counts['devices'] * candidate_poll / baseline_poll) + native['visible_hours_per_day']
    def totals(requests, assets):
        body = {mode: 30 * sum(n * sizes[k][mode] for k, n in requests.items())
                for mode in ('json_response_bytes', 'gzip_response_bytes')}
        # Conservative sensitivity: full uncached JS artifact every day,
        # 2 KiB overhead per API response and 20 KiB/day extra auth responses.
        # Excludes CSS/fonts/images (separate allowance), provider accounting.
        static = assets['all_js']['raw_bytes'] * 30
        overhead = (sum(requests.values()) * 2048 + 20480 + 262144) * 30
        return {'requests_per_day': requests, 'monthly_body': body,
                'monthly_full_uncached_js': static, 'monthly_assumed_extra': overhead,
                'monthly_uncompressed_sensitivity': body['json_response_bytes'] + static + overhead}
    return {'scope': '8 visible hours/day native mixed workload, measured local response bodies plus explicit static/auth/transport allowances; not hosted proof',
            'source': str(log), 'baseline': totals(counts, before), 'candidate': totals(updated, after)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', help='Trusted local Git commit with matching shared dependencies')
    parser.add_argument('--viewer', action='store_true', help='Run matched production browser fixture; requires browser lock and local Chrome')
    parser.add_argument('--native-pair', action='store_true', help='Require current owner_overview on both matched production builds; needs --viewer')
    parser.add_argument('--native-viewer-log', type=Path, help='Synthetic native benchmark JSONL containing viewer-egress measurements; requires --viewer')
    args = parser.parse_args()
    if (args.native_viewer_log or args.native_pair) and not args.viewer:
        parser.error('--native-viewer-log and --native-pair require --viewer')
    if os.environ.get('NICX_PRODUCT_VIEWER') == '1' and args.viewer:
        if not args.native_pair:
            parser.error('NICX_PRODUCT_VIEWER=1 requires --native-pair with --viewer')
        if args.native_viewer_log:
            parser.error('Product viewer profiles do not support --native-viewer-log')
    baseline = git('rev-parse', '--verify', '--end-of-options', args.baseline + '^{commit}').decode().strip()
    changed = set(git('diff', '--name-only', baseline, '--', *UNCHANGED).decode().splitlines())
    if 'package.json' in changed:
        # Native database CI coverage can evolve independently of the
        # dashboard build. Ignore precisely this test-only script value;
        # preserve the guard for all other root metadata and scripts.
        old_package = json.loads(git('show', baseline + ':package.json'))
        new_package = json.loads((ROOT / 'package.json').read_text())
        for package in (old_package, new_package):
            package.get('scripts', {}).pop('test:v2:postgres', None)
        if old_package == new_package:
            changed.remove('package.json')
    if changed:
        parser.error('Shared dependencies/root configuration differ; use a matched baseline.')
    if git('ls-files', '--others', '--exclude-standard', '--', *UNCHANGED).strip():
        parser.error('Untracked shared dependency/configuration files prevent a matched comparison.')
    if not VITE.exists():
        parser.error('Install the repository-pinned dependencies first.')
    env = {**os.environ,
           'VITE_SUPABASE_URL': 'https://fixture.supabase.co',
           'VITE_SUPABASE_ANON_KEY': 'fixture-public-key',
           'VITE_API_URL': 'https://fixture-api.example.test'}
    env.pop('VITE_EXPERIMENTAL_V2', None)
    # Only an immutable historical comparison may have the old build switch.
    # Current native V2 candidates must build without it.
    historical_env = {**env, 'VITE_EXPERIMENTAL_V2': '1'}
    with tempfile.TemporaryDirectory(prefix='nicx-v2-bundle-') as temp:
        root = Path(temp)
        archive = git('archive', baseline, 'apps/dashboard', 'tsconfig.base.json')
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(root, filter='data')
        old = root / 'apps/dashboard'
        (old / 'node_modules').symlink_to(DASHBOARD / 'node_modules', target_is_directory=True)
        (root / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)
        before = measure(old, root / 'baseline', historical_env, require_v2_only=False)
        after = measure(DASHBOARD, root / 'candidate', env, require_v2_only=True)
        viewer = None
        if args.viewer:
            result = subprocess.check_output(['node', str(ROOT / 'benchmarks/benchmark-v2-viewer.cjs'), *(['--native-pair'] if args.native_pair else []), str(root/'baseline'), str(root/'candidate')], cwd=ROOT, env=env, text=True, timeout=600 if env.get('NICX_PRODUCT_VIEWER') == '1' else 180)
            viewer = json.loads(result)
    luci_files = (
        'openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources/nicx-telemetry.css',
        'openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources/view/nicx-telemetry.js',
    )
    def luci_sizes(contents):
        return {'raw_bytes': sum(map(len, contents)),
                'gzip_bytes': sum(len(gzip.compress(b, compresslevel=6, mtime=0)) for b in contents)}
    luci = {'baseline': luci_sizes([git('show', baseline + ':' + name) for name in luci_files]),
            'candidate': luci_sizes([(ROOT / name).read_bytes() for name in luci_files])}
    projection = project_native_viewer(args.native_viewer_log, before, after, viewer, args.native_pair) if args.native_viewer_log else None
    print(json.dumps({'baseline': baseline, 'native_viewer_projection': projection, 'scope': 'entry + initial V2 overview/history static JS imports',
                      'viewer': viewer, 'luci_assets': luci,
                      'baseline_assets': before, 'candidate_assets': after,
                      'raw_bytes_saved': before['raw_bytes'] - after['raw_bytes'],
                      'gzip_bytes_saved': before['gzip_bytes'] - after['gzip_bytes']}, indent=2))


if __name__ == '__main__':
    main()
