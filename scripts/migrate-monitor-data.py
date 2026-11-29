#!/usr/bin/env python3
"""Explicit, one-time monitor data migration, run locally with psql.
Uses the operator's PostgreSQL connection environment (PGSERVICE/.pgpass).
No network access except the PostgreSQL connection explicitly configured by the operator.
"""
import argparse
import datetime as dt
import hashlib
import os
import tempfile
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cutover', required=True, help='UTC timestamp of the modern billing ledger cutover; only earlier complete buckets are considered')
    parser.add_argument('--apply', action='store_true', help='Commit instead of the default rollback-only preview')
    parser.add_argument('--archive-dir', type=Path, help='Private local directory for an exact CSV of the original UTC daily totals; required when applying')
    parser.add_argument('--backup-confirmed', action='store_true', help='Confirm a verified database backup exists and ingestion is paused')
    args = parser.parse_args()
    try:
        cutoff = dt.datetime.fromisoformat(args.cutover.replace('Z', '+00:00'))
        if cutoff.utcoffset() != dt.timedelta(0):
            raise ValueError
        if cutoff > dt.datetime.now(dt.timezone.utc):
            raise ValueError
    except ValueError:
        parser.error('--cutover must be an explicit, non-future UTC ISO timestamp')
    if args.apply and not args.backup_confirmed:
        parser.error('--apply requires --backup-confirmed (verified backup and paused ingestion)')
    if args.apply and args.archive_dir is None:
        parser.error('--apply requires --archive-dir')
    if not os.environ.get('PGSERVICE') and not os.environ.get('PGHOST'):
        parser.error('Set PGSERVICE or PGHOST explicitly to select the database; never put passwords on the command line.')
    sql = (ROOT / 'migrate-monitor-data.sql').read_text() + '\n' + (ROOT / 'snapshot-recovered-ledger.sql').read_text() + '\n' + (ROOT / 'import-bandwidth-history.sql').read_text()
    # The only interpolation is a validated UTC datetime rendered by Python.
    sql = sql.replace('/* CUTOVER */', "'" + cutoff.isoformat() + "'::timestamptz")
    transaction = 'BEGIN;\nSET LOCAL lock_timeout=\'5s\';\nSET LOCAL statement_timeout=\'120s\';\n' + sql
    archive = None
    if args.apply:
        args.archive_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        archive = Path(tempfile.mkdtemp(prefix='nicx-cutover-', dir=args.archive_dir.resolve()))
        # Copy within the same locked transaction. A failed export prevents commit.
        # Fixed relative filename avoids interpolating a path into a psql command.
        transaction += "\n\\copy (select device_id,day,interface_name,role,rx_bytes,tx_bytes,coverage_s from public.bandwidth_daily order by device_id,day,interface_name,role) to 'legacy-bandwidth-daily.csv' with (format csv, header true)\nCOMMIT;\n"
    else:
        transaction += '\nROLLBACK;\n'
    print('APPLY: transaction will commit.' if args.apply else 'PREVIEW: all changes will be rolled back.', flush=True)
    old_umask = os.umask(0o077)
    try:
        subprocess.run(['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-f', '-'], input=transaction, text=True, check=True, cwd=archive)
    except FileNotFoundError:
        sys.exit('Install the PostgreSQL client (psql) before running this migration.')
    except subprocess.CalledProcessError:
        sys.exit('Migration command failed; verify transaction status before retrying. Any CSV in the archive directory may be incomplete.')
    finally:
        os.umask(old_umask)
    if archive:
        csv = archive / 'legacy-bandwidth-daily.csv'
        checksum = hashlib.sha256(csv.read_bytes()).hexdigest()
        with (archive / 'SHA256SUMS').open('x') as manifest:
            manifest.write(checksum + '  legacy-bandwidth-daily.csv\n')
        print('Original UTC daily totals archived at: ' + str(archive))
    print('Migration committed.' if args.apply else 'Preview complete; no persistent changes.')

if __name__ == '__main__':
    main()
