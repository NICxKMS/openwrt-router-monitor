"""Benchmark summaries must not manufacture absent resource readings."""
import csv
import importlib.util
import os
import subprocess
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


class NativeBenchmarkFixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.proc = self.root / "proc"
        self.proc.mkdir()
        path = Path(__file__).resolve().parents[2] / "benchmarks/router-benchmark.sh"
        self.helpers = path.read_text().split("# end benchmark helper functions", 1)[0]
        self.shell = [os.environ["NICX_BENCH_TEST_BUSYBOX"], "ash"] if os.environ.get("NICX_BENCH_TEST_BUSYBOX") else ["/bin/sh"]

    def process(self, pid, parent, start, comm="nicx-daemon", exe="/usr/lib/nicx-telemetry/nicx-daemon", ticks=10):
        d = self.proc / str(pid)
        d.mkdir(exist_ok=True)
        fields = ["S", str(parent)] + ["0"] * 17 + [str(start)]
        fields[11] = str(ticks)
        (d / "stat").write_text(f"{pid} ({comm}) " + " ".join(fields) + "\n")
        if exe is not None:
            (d / "exe").symlink_to(exe)
        return d

    def call(self, command, *args):
        return subprocess.check_output([*self.shell, "-c", self.helpers + "\n" + command, "fixture", *map(str,args)], text=True).strip()

    def identity(self):
        return self.call('native_identity "$1"', self.proc)

    def test_absent_exact_native_and_reused_pid(self):
        self.assertEqual(self.identity(), "none")
        self.assertEqual(self.call('native_identity "$1"', self.root/"absent"), "unknown")
        self.process(12, 1, 100)
        self.assertEqual(self.identity(), "12:100")
        self.process(12, 1, 200, exe=None)
        self.assertEqual(self.identity(), "12:200")
        self.assertEqual(self.call('proc_start "$1" 12', self.proc), "200")

    def test_ambiguous_or_unreadable_or_wrong_executable(self):
        a = self.process(12, 1, 100, exe=None)
        self.assertEqual(self.identity(), "unknown")
        (a / "exe").symlink_to("/usr/lib/nicx-telemetry/nicx-daemon (deleted)")
        self.assertEqual(self.identity(), "unknown")
        (a / "exe").unlink()
        (a / "exe").symlink_to("/tmp/nicx-daemon")
        self.assertEqual(self.identity(), "unknown")
        (a / "exe").unlink()
        (a / "exe").symlink_to("/usr/lib/nicx-telemetry/nicx-daemon")
        self.process(13, 1, 150)
        self.assertEqual(self.identity(), "unknown")

    def test_tree_includes_supervised_descendants_and_starttimes(self):
        self.process(12, 1, 100, ticks=11)
        self.process(13, 12, 110, comm="nicx-http", exe=None, ticks=4)
        self.process(14, 13, 120, comm="nicx-capture", exe=None, ticks=3)
        self.process(15, 1, 130, comm="unrelated", exe=None, ticks=99)
        values = self.call('tree_snapshot "$1" 12', self.proc).split()
        self.assertEqual(values[:2], ["12:100", "18"])
        self.assertEqual(set(values[2:]), {"12:100","13:110","14:120"})
        self.assertEqual(self.call('tree_snapshot "$1" 99', self.proc), "unknown")

    def test_allocated_native_scope_and_shared_state(self):
        state=self.root / "state"
        active=state / "native-v2/active"
        spool=active / "spool"
        spool.mkdir(parents=True)
        (spool / "data").write_bytes(b"x"*8192)
        (state / "legacy").write_bytes(b"x"*16384)
        (active / "other").write_bytes(b"x"*4096)
        result=self.call('allocation_snapshot "$1" "$2" "$3" yes', state, active, spool)
        measured=[int(x) for x in result.split(",")]
        expected=[int(subprocess.check_output(["du","-sk",str(x)],text=True).split()[0]) for x in (spool,active,state)]
        self.assertEqual(measured,expected)
        self.assertLess(measured[0], measured[1])
        self.assertLess(measured[1], measured[2])
        missing=self.call('allocation_snapshot "$1" "$2" "$3" yes',state,active,active/"missing")
        self.assertEqual(missing.split(",")[0],"")
        missing=self.call('allocation_snapshot "$1" "$2" "$3" yes',state,state/"absent",state/"absent/spool")
        self.assertEqual(missing.split(",")[:2],["",""])
        absent=self.root/"missing"
        self.assertEqual(self.call('allocation_snapshot "$1" "$2" "$3" no',absent,absent/"active",absent/"active/spool"),"0,0,0")
        self.assertEqual(self.call('allocation_snapshot "$1" "$2" "$3" yes',absent,absent/"active",absent/"active/spool"),",,")

    def test_native_summary_and_wrong_protocol(self):
        case=RouterBenchmark()
        x=case.summary(["12:100"]*3,[20,21,24],["",1000,""],"native",["native"]*3,[4,8,12])
        self.assertEqual(x["agent_tree_cpu_pct_estimate"],2)
        self.assertEqual(x["agent_pss_observations"],1)
        self.assertTrue(x["agent_protocol_matches_entire_window"])
        y=case.summary(["12:100","12:200","12:200"],[20,21,24],[1000]*3,"native",["native"]*3)
        self.assertIsNone(y["agent_tree_cpu_pct_estimate"])
        z=case.summary(["12:100"]*3,[20,21,24],[1000]*3,"native",["v2"]*3)
        self.assertIsNone(z["agent_tree_cpu_pct_estimate"])
        self.assertIsNone(z["agent_pss_kb_max"])
        self.assertFalse(z["agent_protocol_matches_entire_window"])
        stopped=case.summary(["none"]*3,[0]*3,[""]*3,"native",["none"]*3)
        self.assertIsNone(stopped["agent_tree_cpu_pct_estimate"])
        self.assertEqual(stopped["agent_pss_observations"],0)

    def test_comparison_requires_stopped_native_baseline_and_continuous_identity(self):
        case=RouterBenchmark()
        def run(identity, protocol, observed):
            return case.summary(identity,[20,21,24],[1500]*3,protocol,observed)
        stopped=run(["none"]*3,"native",["none"]*3)
        active=run(["12:100"]*3,"native",["native"]*3)
        restarted=run(["12:100","12:200","12:200"],"native",["native"]*3)
        shell=run(["13:100"]*3,"v2",["v2"]*3)
        self.assertTrue(module.compare(stopped,active)["native_windows_comparable"])
        for before,after in ((active,active),(stopped,restarted),(shell,active),(stopped,shell)):
            result=module.compare(before,after)
            self.assertFalse(result["native_windows_comparable"])
            self.assertIsNone(result["system_busy_delta_percentage_points"])
            self.assertIsNone(result["mem_available_median_delta_kb"])
