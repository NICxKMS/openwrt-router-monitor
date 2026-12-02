#!/usr/bin/env python3
"""Matched V2 overview static JS closure, not network/hosted egress.

Use a clean comparison commit with identical lockfile, shared package and
root tsconfig. The candidate is the current dashboard source. Build both
with synthetic public API settings and installed pinned dependencies;
temporary source/archive and build output are removed automatically.
"""
import argparse
import gzip
import io
import json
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


def measure(src, output, env):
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
    for name in ('AuthenticatedWorkspace', 'V2Workspace'):
        visit(next(k for k in manifest if k.endswith('/' + name + '.tsx')))
    files = sorted({manifest[k]['file'] for k in seen if manifest[k]['file'].endswith('.js')})
    data = [(output / f).read_bytes() for f in files]
    return {'files': files, 'raw_bytes': sum(map(len, data)),
            'gzip_bytes': sum(len(gzip.compress(b, compresslevel=6, mtime=0)) for b in data)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', help='Trusted local Git commit with matching shared dependencies')
    args = parser.parse_args()
    baseline = git('rev-parse', '--verify', '--end-of-options', args.baseline + '^{commit}').decode().strip()
    if git('diff', '--name-only', baseline, '--', *UNCHANGED).strip():
        parser.error('Shared dependencies/root configuration differ; use a matched baseline.')
    if git('ls-files', '--others', '--exclude-standard', '--', *UNCHANGED).strip():
        parser.error('Untracked shared dependency/configuration files prevent a matched comparison.')
    if not VITE.exists():
        parser.error('Install the repository-pinned dependencies first.')
    env = {**os.environ, 'VITE_EXPERIMENTAL_V2': '1',
           'VITE_SUPABASE_URL': 'https://fixture.supabase.co',
           'VITE_SUPABASE_ANON_KEY': 'fixture-public-key',
           'VITE_API_URL': 'https://fixture-api.example.test'}
    with tempfile.TemporaryDirectory(prefix='nicx-v2-bundle-') as temp:
        root = Path(temp)
        archive = git('archive', baseline, 'apps/dashboard', 'tsconfig.base.json')
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(root, filter='data')
        old = root / 'apps/dashboard'
        (old / 'node_modules').symlink_to(DASHBOARD / 'node_modules', target_is_directory=True)
        (root / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)
        before = measure(old, root / 'baseline', env)
        after = measure(DASHBOARD, root / 'candidate', env)
    print(json.dumps({'baseline': baseline, 'scope': 'entry + authenticated workspace + initial V2 overview static JS imports',
                      'baseline_assets': before, 'candidate_assets': after,
                      'raw_bytes_saved': before['raw_bytes'] - after['raw_bytes'],
                      'gzip_bytes_saved': before['gzip_bytes'] - after['gzip_bytes']}, indent=2))


if __name__ == '__main__':
    main()
