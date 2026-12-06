"""Strict clock-only host/QEMU cgroup parity and negative-diff tests."""
import copy
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO

FILE = Path(__file__).resolve().with_name("cgroup-parity.py")
spec = importlib.util.spec_from_file_location("cgroup_parity", FILE)
m = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = m
spec.loader.exec_module(m)


def object_row(ms=2101):
    return {
        "stream": "service_resources",
        "source_ms": ms,
        "status": "partial",
        "detail": {
            "processes_uptime_s": ms / 1000,
            "service_resources_uptime_s": ms / 1000,
            "service_resources": {
                "online_cores": 0,
                "rows": [{"name": "dns", "memory_bytes": 123456, "cpu_pct": None,
                           "core_equivalent_pct": None, "window_s": None,
                           "available": True}],
                "missing": None,
                "known_zero": 0,
            },
        },
        "loss": {"dropped": 0, "unknown": None},
    }


def lines(rows):
    return b"".join(json.dumps(r, sort_keys=True, separators=(",", ":")).encode()+b"\n" for r in rows)


def fixtures(delta=92):
    host = [object_row() for _ in range(3)]+[object_row(128708468)]
    target = copy.deepcopy(host)
    target[3] = object_row(128708468 + delta)
    return host, target


class ComparatorTests(unittest.TestCase):
    def test_accepts_only_correlated_dynamic_uptime_differences(self):
        host, target = fixtures()
        m.compare(lines(host), lines(target))
        target[3]["source_ms"] = host[3]["source_ms"]
        target[3]["detail"]["processes_uptime_s"] = host[3]["detail"]["processes_uptime_s"]
        target[3]["detail"]["service_resources_uptime_s"] = host[3]["detail"]["service_resources_uptime_s"]
        m.compare(lines(host), lines(target))

    def test_fourth_other_fields_must_be_identical(self):
        changes = [
            lambda row: row["detail"]["service_resources"]["rows"][0].__setitem__("memory_bytes", 123457),
            lambda row: row["detail"]["service_resources"]["rows"][0].__setitem__("cpu_pct", 0),
            lambda row: row["detail"]["service_resources"].__setitem__("known_zero", None),
            lambda row: row["loss"].__setitem__("dropped", 1),
            lambda row: row.__setitem__("status", "unavailable"),
            lambda row: row["detail"]["service_resources"]["rows"][0].__setitem__("available", 1),
            lambda row: row["detail"]["service_resources"].__setitem__("rows", []),
        ]
        for mutate in changes:
            with self.subTest(mutate=changes.index(mutate)):
                host, target = fixtures()
                mutate(target[3])
                with self.assertRaisesRegex(m.ParityFailure, "nonclock"):
                    m.compare(lines(host), lines(target))

    def test_one_of_the_three_correlated_fields_cannot_be_dropped_or_fabricated(self):
        for action in ("unset_ms", "negative_ms", "boolean_ms", "changed_process", "changed_service", "nan_service",
                       "string_uptime", "extra_mutation"):
            with self.subTest(action=action):
                host, target = fixtures()
                row = target[3]
                detail = row["detail"]
                if action == "unset_ms":
                    del row["source_ms"]
                elif action == "negative_ms":
                    row["source_ms"] = -1
                elif action == "boolean_ms":
                    row["source_ms"] = True
                elif action == "changed_process":
                    detail["processes_uptime_s"] = detail["processes_uptime_s"] + 0.001
                elif action == "changed_service":
                    detail["service_resources_uptime_s"] = detail["service_resources_uptime_s"] + 0.001
                elif action == "nan_service":
                    detail["service_resources_uptime_s"] = float("nan")
                elif action == "string_uptime":
                    detail["processes_uptime_s"] = "128708.560"
                else:
                    row["unrelated_monotonic_clock"] = "123"
                with self.assertRaises(m.ParityFailure):
                    m.compare(lines(host), lines(target))

    def test_first_three_rows_must_remain_raw_identical(self):
        host, target = fixtures()
        target[2]["detail"]["service_resources"]["rows"][0]["memory_bytes"] += 1
        with self.assertRaisesRegex(m.ParityFailure, "static_observations"):
            m.compare(lines(host), lines(target))

    def test_rejects_missing_extra_unterminated_or_oversized(self):
        host, target = fixtures()
        with self.assertRaisesRegex(m.ParityFailure, "unexpected_fixture_count"):
            m.compare(lines(host), lines(target[:-1]))
        with self.assertRaisesRegex(m.ParityFailure, "unexpected_fixture_count"):
            m.compare(lines(host), lines(target+[object_row()]))
        with self.assertRaisesRegex(m.ParityFailure, "unterminated"):
            m.compare(lines(host), lines(target).rstrip(b"\n"))
        with self.assertRaisesRegex(m.ParityFailure, "oversized"):
            m.compare(b" "*(m.MAX_BYTES+1), lines(target))

    def test_rejects_duplicate_json_keys_and_nonfinite_constants(self):
        host, target = fixtures()
        corrupt=lines(target).splitlines(keepends=True)
        corrupt[-1]=b'{"source_ms":2101,"source_ms":2101,"detail":{}}\n'
        with self.assertRaisesRegex(m.ParityFailure, "invalid_or_duplicate"):
            m.compare(lines(host), b"".join(corrupt))
        corrupt[-1]=b'{"source_ms":NaN,"detail":{}}\n'
        with self.assertRaisesRegex(m.ParityFailure, "invalid_or_duplicate"):
            m.compare(lines(host), b"".join(corrupt))

    def test_different_object_key_order_remains_semantically_identical(self):
        host, target = fixtures()
        row = target[-1]
        target[-1] = {key:row[key] for key in reversed(row)}
        m.compare(lines(host), lines(target))

    def test_cli_rejects_real_nonclock_mismatch_without_echoing_values(self):
        host, target = fixtures()
        target[-1]["detail"]["service_resources"]["rows"][0]["memory_bytes"] = 912345678
        with tempfile.TemporaryDirectory() as tmp:
            h,t=Path(tmp)/"host",Path(tmp)/"target"
            h.write_bytes(lines(host))
            t.write_bytes(lines(target))
            buffer=StringIO()
            with redirect_stderr(buffer):
                self.assertEqual(m.main([str(h),str(t)]), 1)
            self.assertNotIn("912345678", buffer.getvalue())
            self.assertIn("FAIL cgroup", buffer.getvalue())



if __name__ == "__main__":
    unittest.main()
