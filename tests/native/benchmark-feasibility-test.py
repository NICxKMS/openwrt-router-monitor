"""Benchmark harness regressions; no production services or devices."""
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("benchmark",Path(__file__).resolve().parents[2]/"benchmarks"/"benchmark-native-feasibility.py")
b=importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)

class Harness(unittest.TestCase):
    def test_stderr_and_missing_memory(self):
        child=[sys.executable,"-c","import sys;sys.stderr.write('x'*262144);print('first',flush=True);print('done',flush=True)"]
        with patch.object(b,"tree_memory",return_value=(None,None)):
            row=b.measure(child)
        self.assertIsNone(row["sampled_peak_pss_kib"])
        self.assertIsNone(row["sampled_peak_rss_kib"])
        self.assertEqual(row["memory_availability"]["pss"],"no readable Pss sample")
        with patch.object(b,"tree_memory",return_value=(0,5)):
            row=b.measure(child)
        self.assertEqual(row["sampled_peak_pss_kib"],0)
        self.assertEqual(row["sampled_peak_rss_kib"],5)
        self.assertEqual(b.median_metric([{"m":None},{"m":0},{"m":6}],"m"),3)
        self.assertIsNone(b.median_metric([{"m":None}],"m"))

    def test_independent_proc_sources(self):
        # Root memory must survive unsupported child enumeration. Conversely,
        # readable descendants must survive missing parent memory.
        def read(path):
            files={
                "/proc/42/smaps_rollup":"Pss: 12 kB\nRss: 20 kB\n",
                "/proc/43/task/43/children":"44 45",
                "/proc/44/smaps_rollup":"Pss: 0 kB\nRss: 9 kB\n",
                "/proc/45/smaps_rollup":"Pss: 7 kB\nRss: 10 kB\n",
            }
            if str(path) not in files:
                raise FileNotFoundError(str(path))
            return files[str(path)]
        with patch.object(Path,"read_text",autospec=True,side_effect=read):
            self.assertEqual(b.tree_memory(42),(12,20))
            self.assertEqual(b.tree_memory(43),(7,19))
            self.assertEqual(b.tree_memory(99),(None,None))

    def test_explicit_validation(self):
        rows=list(range(128))
        batches=[rows[i:i+16] for i in range(0,128,16)]
        b.validate_batches(batches,rows)
        with self.assertRaises(RuntimeError):b.validate_batches(batches[:-1],rows)
        good={"digest":"same","tls_connections":1}
        b.validate_results({"shell":[good],"c":[good],"target":[good]})
        with self.assertRaises(RuntimeError):
            b.validate_results({"shell":[{"digest":"different","tls_connections":1}],"c":[good],"target":[]})
        with self.assertRaises(RuntimeError):
            b.validate_results({"shell":[good],"c":[{"digest":"same","tls_connections":2}],"target":[]})

if __name__=="__main__":unittest.main()
