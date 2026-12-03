"""Benchmark summaries must not manufacture absent resource readings."""
import csv
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("analyze_router", Path(__file__).resolve().parents[2]/"benchmarks/analyze-router.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class RouterBenchmark(unittest.TestCase):
    def summary(self, identities, ticks, pss, protocol=None, observed=None, queue=None, uptime=None):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"fixture.csv"
            with path.open("w") as f:
                fields=["uptime_s","cpu_total_ticks","cpu_idle_ticks","mem_available_kb","agent_identity","agent_ticks","agent_rss_kb","agent_pss_kb","queue_disk_kb","wan_device","usbwan_device","selected_protocol","observed_protocol","selected_state_disk_kb","total_state_disk_kb"]
                writer=csv.DictWriter(f,fieldnames=fields)
                writer.writeheader()
                for i,(identity,tick,value) in enumerate(zip(identities,ticks,pss)):
                    writer.writerow(dict(uptime_s=(uptime[i] if uptime else i+1),cpu_total_ticks=100+100*i,cpu_idle_ticks=80+80*i,mem_available_kb=10000,agent_identity=identity,agent_ticks=tick,agent_rss_kb=1700,agent_pss_kb=value,queue_disk_kb=(queue[i] if queue is not None else 4),wan_device="",usbwan_device="",selected_protocol=protocol or "",observed_protocol=(observed[i] if observed else ""),selected_state_disk_kb=12,total_state_disk_kb=20))
            return module.analyze(path)
    def test_same_process_monotonic_cpu(self):
        result=self.summary(["12:100"]*3,[20,21,24],["",1500,""])
        self.assertEqual(result["agent_tree_cpu_pct_estimate"],2)
        self.assertEqual(result["agent_pss_kb_max"],1500)
        self.assertEqual(result["agent_pss_observations"],1)
    def test_restart_suppresses_cpu_estimate(self):
        result=self.summary(["12:100","12:100","12:200"],[20,21,24],[""]*3)
        self.assertIsNone(result["agent_tree_cpu_pct_estimate"])
        self.assertIsNone(result["agent_pss_kb_max"])
    def test_missing_or_decreasing_counters_suppress_cpu(self):
        for ticks in ([20,"",24],[20,19,24]):
            self.assertIsNone(self.summary(["12:100"]*3,ticks,[""]*3)["agent_tree_cpu_pct_estimate"])

    def test_raced_observation_is_not_zero_or_a_valid_rss_sample(self):
        result=self.summary(["12:100","unknown","12:100"],[20,0,24],[1500,0,1600])
        self.assertEqual(result["agent_rss_observations"],2)
        self.assertEqual(result["agent_pss_observations"],2)
        self.assertIsNone(result["agent_tree_cpu_pct_estimate"])

    def test_v2_allocation_and_protocol_mismatch(self):
        result=self.summary(["12:100"]*3,[20,21,24],[1500]*3,"v2",["v2"]*3,["",8,12])
        self.assertEqual(result["queue_disk_kb_max"],12)
        self.assertEqual(result["queue_disk_observations"],2)
        self.assertEqual(result["selected_state_disk_kb_max"],12)
        self.assertEqual(result["total_state_disk_kb_max"],20)
        self.assertTrue(result["agent_protocol_matches_entire_window"])
        wrong=self.summary(["12:100"]*3,[20,21,24],[1500]*3,"v2",["v1"]*3,[""]*3)
        self.assertIsNone(wrong["agent_tree_cpu_pct_estimate"])
        self.assertIsNone(wrong["agent_pss_kb_max"])
        self.assertIsNone(wrong["queue_disk_kb_max"])
        self.assertFalse(wrong["agent_protocol_matches_entire_window"])

    def test_rejects_hidden_intermediate_uptime_reset(self):
        with self.assertRaisesRegex(ValueError,"intermediate"):
            self.summary(["12:100"]*3,[20,21,24],[1500]*3,uptime=[10,9,20])
