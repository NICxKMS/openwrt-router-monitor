#!/usr/bin/env python3
"""Exact day histories in a disposable local PostgreSQL instance."""
import importlib.util
import json
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

class DailyUsage(base.PostgreSQLRaces):
    def read(self,from_day,to_day,zone='UTC',scope='combined',owner=None,error=None):
        args=','.join(base.literal(s) for s in (self.device,from_day,to_day,zone,scope))
        sql=f"set role authenticated;set request.jwt.claim.sub={base.literal(owner or self.owner)};select monitor_v2.daily_usage_history({args})"
        if error:return self.sql(sql,role=False,error=error)
        return json.loads(self.sql(sql,role=False))

    def test_daily_exact_boundaries(self):
        d=base.literal(self.device);boot=base.literal(self.boot)
        # Use an interval which crosses UTC midnight; it is not attributable
        # to either day alone, but is attributable in the combined range.
        self.sql(f"""select monitor_v2.account_traffic({d},{boot},0,10000,18446744073709551615,0,
             date_trunc('day',now(),'UTC')-interval '1 day',date_trunc('day',now(),'UTC')-interval '1 day'+interval '10 seconds',now());
             select monitor_v2.account_traffic({d},{boot},10000,20000,12,7,
             date_trunc('day',now(),'UTC')-interval '5 seconds',date_trunc('day',now(),'UTC')+interval '5 seconds',now())""")
        dates=self.sql("select (now() at time zone 'UTC')::date-1;select (now() at time zone 'UTC')::date+2").splitlines()
        rows=self.read(*dates)['rows']
        self.assertEqual(len(rows),3)
        self.assertEqual(rows[0]['totals']['rx_bytes_exact'],'18446744073709551615')
        self.assertEqual(rows[0]['totals']['tx_bytes_exact'],'0')
        self.assertEqual(rows[0]['totals']['rx_possible_additional'],'12')
        self.assertEqual(rows[1]['totals']['rx_bytes_exact'],None)
        self.assertEqual(rows[1]['totals']['rx_possible_additional'],'12')
        self.assertEqual(rows[2]['totals']['rx_bytes_exact'],None)
        self.assertEqual(self.read(*dates,scope='usbwan')['rows'][0]['totals']['rx_bytes_exact'],None)
        for r in rows:
            self.assertNotIn('unallocated_all_retained',r['totals'])
        other=base.uid()
        self.sql(f"insert into auth.users values({base.literal(other)})",role=False)
        self.read(*dates,owner=other,error='device not owned')

    def test_daily_calendar_transitions(self):
        for a,b,seconds in [('2026-03-08','2026-03-09',82800),('2026-11-01','2026-11-02',90000)]:
            r=self.read(a,b,'America/New_York')['rows'][0]
            from datetime import datetime
            self.assertEqual((datetime.fromisoformat(r['end_at'])-datetime.fromisoformat(r['start_at'])).total_seconds(),seconds)
        self.assertIsNone(self.read('2011-12-30','2011-12-31','Pacific/Apia')['rows'][0]['totals'])
        self.read('2026-01-01','2026-02-02',error='invalid daily usage range')

if __name__=='__main__':
    suite=unittest.TestSuite(DailyUsage(n) for n in dir(DailyUsage) if n.startswith('test_daily_'))
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
