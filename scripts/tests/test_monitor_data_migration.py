"""The wrapper uses a single transaction, archives before commit, and requires consent."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
SCRIPT=ROOT/'scripts/migrate-monitor-data.py'

class DataMigration(unittest.TestCase):
    def test_preview_and_apply_arguments_and_archive(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            psql=root/'psql'
            psql.write_text("""#!/usr/bin/env python3
import os,sys
from pathlib import Path
sql=sys.stdin.read()
Path(os.environ['CAPTURE']).write_text(sql)
if '\\\\copy' in sql:Path('legacy-bandwidth-daily.csv').write_text('device_id,day,rx_bytes\\nfixture,2026-11-25,42\\n')
""")
            psql.chmod(0o700)
            capture=root/'sql'
            env=dict(os.environ,PATH=str(root)+':'+os.environ['PATH'],PGSERVICE='fixture',CAPTURE=str(capture))
            command=['python3',str(SCRIPT),'--cutover','2020-01-01T00:00:00Z']
            def run(*args):
                return subprocess.run(command+list(args),env=env,text=True,capture_output=True)
            self.assertEqual(run('--apply').returncode,2)
            self.assertEqual(run('--apply','--backup-confirmed').returncode,2)
            self.assertEqual(run().returncode,0)
            self.assertTrue(capture.read_text().endswith('ROLLBACK;\n'))
            archive=root/'archive'
            result=run('--apply','--backup-confirmed','--archive-dir',str(archive))
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertTrue(capture.read_text().endswith('COMMIT;\n'))
            self.assertLess(capture.read_text().index('\\copy'),capture.read_text().rindex('COMMIT;'))
            csv=next(archive.glob('*/legacy-bandwidth-daily.csv'))
            self.assertEqual((csv.parent/'SHA256SUMS').read_text().split()[0],hashlib.sha256(csv.read_bytes()).hexdigest())


class HistoricalImport(unittest.TestCase):
    def test_frozen_csv_digest_is_required_before_database_access(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            psql=root/'psql'
            psql.write_text('#!/bin/sh\ncat > "$CAPTURE"\n')
            psql.chmod(0o700)
            capture=root/'capture.sql'
            snapshot=root/'recovered.csv'
            snapshot.write_text("device_id,day,interface_name,role,recovered_rx_bytes,recovered_tx_bytes\n00000000-0000-4000-8000-000000000001,2020-01-01,wan,wan,100,20\n")
            digest=hashlib.sha256(snapshot.read_bytes()).hexdigest()
            env=dict(os.environ,PATH=str(root)+':'+os.environ['PATH'],PGSERVICE='fixture',CAPTURE=str(capture))
            args=['python3',str(ROOT/'scripts/import-bandwidth-history.py'),'--cutover','2020-01-02T00:00:00Z','--recovered-ledger-csv',str(snapshot)]
            def run(*extra):
                return subprocess.run(args+list(extra),env=env,text=True,capture_output=True)
            self.assertNotEqual(run().returncode,0)
            self.assertNotEqual(run('--recovered-ledger-sha256','0'*64).returncode,0)
            self.assertFalse(capture.exists())
            self.assertEqual(run('--recovered-ledger-sha256',digest).returncode,0)
            self.assertTrue(capture.read_text().endswith('ROLLBACK;\n'))
            self.assertNotEqual(run('--recovered-ledger-sha256',digest,'--apply').returncode,0)
            snapshot.write_text(snapshot.read_text().replace(',100,20',',200,20'))
            capture.unlink()
            self.assertNotEqual(run('--recovered-ledger-sha256',digest,'--apply','--backup-confirmed').returncode,0)
            self.assertFalse(capture.exists())

if __name__=='__main__':unittest.main()
