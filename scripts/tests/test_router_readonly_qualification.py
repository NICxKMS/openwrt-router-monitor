"""Strict no-router read-only firmware and package eligibility inspector tests."""
import importlib.util
import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
import time
import subprocess
import sys
import unittest
from unittest.mock import patch

SRC = Path(__file__).resolve().parents[1] / "router-readonly-qualification.py"
spec = importlib.util.spec_from_file_location("router_readonly_qualification", SRC)
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
SHA = "a" * 40
BUILD_ID = "b" * 32
PUB = "f" * 64
SOURCE_RESPONSE = "\n".join(f"{k}=readable" for k, _ in mod.SOURCE_FILES)
BOARD_JSON = json.dumps({
    "board_name": mod.EXPECTED_BOARD,
    "hostname": "private-hostname-never-output",
    "device_uuid": "secret-router-identifier-never-output",
    "release": {"target": "qualcommbe/ipq95xx", "distribution": "OpenWrt"},
})
INSTALLED = json.dumps([
    {"name": "kernel", "version": "6.18.65~ab123-r1", "arch": "aarch64_cortex-a53"},
    {"name": "nicx-telemetry", "version": "2.0.0_alpha2-r1", "arch": "aarch64_cortex-a53"},
    {"name": "luci-app-nicx-telemetry", "version": "2.0.0_alpha2-r1", "arch": "noarch"},
    {"name": "adguardhome", "version": "1.0.1-r1", "arch": "aarch64_cortex-a53"},
])


class Fixture:
    def __init__(self):
        self.data = {
            "cat /tmp/sysinfo/board_name": mod.EXPECTED_BOARD,
            "ubus call system board": BOARD_JSON,
            "cat /etc/apk/arch": mod.VALID_ARCH,
            "uname -r": "6.18.65",
            "sh -c "+mod.DB_PROOF: "4 "+"d"*64,
            "apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *": INSTALLED,
            "find /etc/apk/keys -maxdepth 1 -type f -exec sha256sum {} ;": PUB+"  /etc/apk/keys/public-key.pem",
            "sh -c "+mod.ROM_CHECK: f"source_commit={SHA}\nbuild_id={BUILD_ID}",
            "sh -c "+mod.PROBES: SOURCE_RESPONSE,
        }
        self.calls = []

    def __call__(self, address, command, *, limit):
        assert address == "192.168.1.1"
        key = " ".join(command)
        self.calls.append((address, command, limit))
        if key not in self.data:
            raise AssertionError("An unexpected SSH command was requested: "+key)
        value = self.data[key]
        if isinstance(value, list):
            value = value.pop(0)
        if isinstance(value, Exception):
            raise value
        return value


class QualificationTests(unittest.TestCase):
    def test_explicit_lan_address_rfc1918_only(self):
        for ip in ("192.168.1.1", "10.0.0.1", "172.16.0.1", "172.31.255.254"):
            self.assertEqual(mod.parse_address(ip), ip)
        for ip in ("127.0.0.1", "8.8.8.8", "169.254.1.1", "192.0.2.1",
                   "::1", "fe80::1", "example.com", "-oProxyCommand=x", "0.0.0.0"):
            with self.subTest(ip=ip), self.assertRaises(ValueError):
                mod.parse_address(ip)

    def test_complete_observed_package_absence_and_privacy(self):
        fixture = Fixture()
        result = mod.inspect("192.168.1.1", fixture)
        self.assertEqual(result["release_gate"], "IDENTITY_OBSERVED_NOT_DEPLOYMENT_APPROVED")
        self.assertEqual(result["board"], mod.EXPECTED_BOARD)
        self.assertEqual(result["target"], "qualcommbe/ipq95xx")
        self.assertEqual(result["rom_build"]["source_commit"], SHA)
        self.assertEqual(result["installed_packages"]["status"], "observed_complete")
        self.assertEqual(result["installed_packages"]["installed_count"], 4)
        self.assertEqual(result["installed_packages"]["monitor_pair_status"], "matches")
        self.assertEqual(result["installed_packages"]["selected"]["adguardhome"]["status"], "installed")
        self.assertEqual(result["installed_packages"]["selected"]["luci-app-sqm"]["status"], "not_installed")
        self.assertEqual(result["source_access_not_value"]["psi_cpu"]["status"], "readable_not_validated")
        text = json.dumps(result)
        self.assertNotIn("private-hostname-never-output", text)
        self.assertNotIn("secret-router-identifier-never-output", text)
        self.assertNotIn("192.168.1.1", text)
        self.assertNotIn("/etc/apk/keys/public-key.pem", text)
        self.assertEqual(len(fixture.calls), 10)
        self.assertNotIn("d"*64, text)  # raw installed DB digest never escapes

    def test_malformed_inventory_never_proves_absence(self):
        for inventory in ("[]", "{}", "invalid", INSTALLED[:-1], json.dumps([{"name": "kernel", "version": 123}]),
                          json.dumps([{"name": "kernel", "version": "6.18.66~wrong-r1"}])):
            with self.subTest(inventory=inventory[:33]):
                fixture = Fixture()
                fixture.data["apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *"] = inventory
                result = mod.inspect("192.168.1.1", fixture)
                self.assertEqual(result["installed_packages"]["status"], "unavailable")
                self.assertEqual(result["installed_packages"]["selected"]["luci-app-sqm"]["status"], "unknown")
                self.assertEqual(result["release_gate"], "IDENTITY_ONLY_INCOMPLETE")

    def test_optional_backend_package_presence_is_independent_of_luci_and_procd(self):
        rows = json.loads(INSTALLED) + [
            {"name":"cake-autorate","version":"1.0-r1","arch":"noarch"},
            {"name":"nlbwmon","version":"1.0-r2","arch":"aarch64_cortex-a53"},
        ]
        result=mod.package_snapshot(json.dumps(rows),"6.18.65",(len(rows),"d"*64))
        self.assertEqual(result["status"],"observed_complete")
        self.assertEqual(result["selected"]["cake-autorate"]["status"],"installed")
        self.assertEqual(result["selected"]["nlbwmon"]["status"],"installed")
        self.assertEqual(result["selected"]["luci-app-nlbwmon"]["status"],"not_installed")
        self.assertEqual(result["selected"]["sqm-scripts"]["status"],"not_installed")
        self.assertEqual(result["selected"]["luci-app-qosify"]["status"],"not_installed")
        self.assertEqual(mod.package_snapshot(json.dumps(rows[:-1]),"6.18.65",(len(rows),"d"*64))["selected"]["nlbwmon"]["status"],"unknown")

    def test_cake_autorate_and_sqm_config_source_only_report_read_access(self):
        fixture=Fixture()
        result=mod.inspect("192.168.1.1",fixture)
        self.assertEqual(result["source_access_not_value"]["cake_autorate_config"]["status"],"readable_not_validated")
        self.assertEqual(result["source_access_not_value"]["sqm_config"]["status"],"readable_not_validated")
        fixture.data["sh -c "+mod.PROBES] = SOURCE_RESPONSE.replace("cake_autorate_config=readable","cake_autorate_config=unavailable")
        result=mod.inspect("192.168.1.1",fixture)
        self.assertEqual(result["source_access_not_value"]["cake_autorate_config"]["status"],"unavailable")
        self.assertEqual(result["installed_packages"]["selected"]["nicx-telemetry"]["status"],"installed")
        self.assertEqual(result["installed_packages"]["selected"]["cake-autorate"]["status"],"not_installed")

    def test_duplicate_packages_not_complete(self):
        entries = json.loads(INSTALLED)
        entries.append(dict(entries[0]))
        self.assertEqual(mod.package_snapshot(json.dumps(entries), "6.18.65")["status"], "unavailable")

    def test_version_mismatch_between_installed_monitor_packages_blocks_release(self):
        fixture = Fixture()
        rows = json.loads(INSTALLED)
        next(r for r in rows if r["name"] == "luci-app-nicx-telemetry")["version"] = "2.1.0_alpha1-r1"
        fixture.data["apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *"] = json.dumps(rows)
        result = mod.inspect("192.168.1.1", fixture)
        self.assertEqual(result["installed_packages"]["status"], "observed_complete")
        self.assertEqual(result["installed_packages"]["monitor_pair_status"], "version_mismatch")
        self.assertEqual(result["release_gate"], "BLOCKED_MONITOR_PACKAGE_PAIR_INCOHERENT")

    def test_single_monitor_package_is_not_a_coherent_pair(self):
        fixture = Fixture()
        rows = [r for r in json.loads(INSTALLED) if r["name"] != "luci-app-nicx-telemetry"]
        fixture.data["sh -c "+mod.DB_PROOF] = "3 "+"d"*64  # full three-row database, not a filtered four-row query
        fixture.data["apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *"] = json.dumps(rows)
        result = mod.inspect("192.168.1.1", fixture)
        self.assertEqual(result["installed_packages"]["status"], "observed_complete")
        self.assertEqual(result["installed_packages"]["monitor_pair_status"], "partial_installed_pair")
        self.assertEqual(result["installed_packages"]["selected"]["luci-app-nicx-telemetry"]["status"], "not_installed")
        self.assertEqual(result["release_gate"], "BLOCKED_MONITOR_PACKAGE_PAIR_INCOHERENT")

    def test_native_package_arch_and_luci_arch_inconsistency_is_unavailable(self):
        for name, bad_arch in (("kernel", "arm_cortex-a9"),
                               ("nicx-telemetry", "mips_24kc"),
                               ("luci-app-nicx-telemetry", "aarch64_cortex-a53")):
            with self.subTest(name=name):
                fixture = Fixture()
                rows = json.loads(INSTALLED)
                next(r for r in rows if r["name"] == name)["arch"] = bad_arch
                fixture.data["apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *"] = json.dumps(rows)
                result = mod.inspect("192.168.1.1", fixture)
                self.assertEqual(result["installed_packages"]["status"], "unavailable")
                self.assertEqual(result["installed_packages"]["selected"]["adguardhome"]["status"], "unknown")

    def test_untrusted_secret_like_version_is_never_echoed(self):
        for value in ("eyJabc.eyJabc.sign", "tokenXYZ", "private_secret_111", "a"*150):
            with self.subTest(value=value[:16]):
                fixture = Fixture()
                rows = json.loads(INSTALLED)
                next(r for r in rows if r["name"] == "adguardhome")["version"] = value
                fixture.data["apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *"] = json.dumps(rows)
                result = mod.inspect("192.168.1.1", fixture)
                self.assertEqual(result["installed_packages"]["status"], "unavailable")
                self.assertNotIn(value, json.dumps(result))

    def test_inventory_query_fails_source_unknown(self):
        fixture = Fixture()
        key = "apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *"
        fixture.data[key] = mod.EvidenceMissing("source_read_failed")
        result = mod.inspect("192.168.1.1", fixture)
        self.assertEqual(result["installed_packages"]["status"], "unavailable")
        self.assertEqual(result["installed_packages"]["selected"]["nicx-telemetry"]["status"], "unknown")

    def test_bad_source_probe_tokens_do_not_report_any_metrics(self):
        for raw in ("meminfo=readable\nmeminfo=readable", "meminfo=readable\nunknown=readable",
                    "meminfo=0", "meminfo=readable\nsecret_token=password"):
            with self.subTest(raw=raw):
                fixture = Fixture()
                fixture.data["sh -c "+mod.PROBES] = raw
                result = mod.inspect("192.168.1.1", fixture)
                self.assertTrue(all(x["status"] == "unavailable" for x in result["source_access_not_value"].values()))
                self.assertNotIn("password", json.dumps(result))

    def test_wrong_rom_identity_is_unknown_without_fallback(self):
        for raw in ("source_commit=abc", "source_commit="+SHA+"\nbuild_id=123",
                    "source_commit="+SHA+"\nbuild_id="+BUILD_ID+"\nsecret=token"):
            with self.subTest(raw=raw[:24]):
                fixture = Fixture()
                fixture.data["sh -c "+mod.ROM_CHECK] = raw
                result = mod.inspect("192.168.1.1", fixture)
                self.assertEqual(result["rom_build"]["status"], "unavailable")
                self.assertEqual(result["release_gate"], "IDENTITY_ONLY_INCOMPLETE")

    def test_ssh_oversized_or_binary_source_is_not_echoed(self):
        code="import sys;sys.stdout.buffer.write(b'X'*1000000);sys.stdout.flush()"
        start=time.monotonic()
        with self.assertRaisesRegex(mod.EvidenceMissing,"source_too_large"):
            mod.bounded_exec([sys.executable,"-c",code],limit=32,timeout=3)
        self.assertLess(time.monotonic()-start,3)
        with patch.object(mod,"bounded_exec",return_value=b"good\xffinvalid"):
            with self.assertRaisesRegex(mod.EvidenceMissing,"invalid_utf8_source"):
                mod.read("192.168.1.1",("cat","/tmp/sysinfo/board_name"))

    def test_readonly_ssh_config_no_proxy_inheritance(self):
        # The -G mode prints effective configuration and NEVER connects.
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/"config"
            path.write_text("Host 192.168.1.1\n  ProxyJump bastion.example.invalid\n"
                            "  LocalCommand printf SHOULD_NEVER_RUN\n")
            inherited=subprocess.run(["ssh","-G","-F",str(path),"root@192.168.1.1"],
                                     capture_output=True,text=True,timeout=4,check=True)
            self.assertIn("proxyjump bastion.example.invalid",inherited.stdout.lower())
            isolated=subprocess.run(["ssh","-G","-F","/dev/null", "-o","ProxyJump=none",
                                     "-o","ProxyCommand=none", "-o","PermitLocalCommand=no",
                                     "root@192.168.1.1"],capture_output=True,text=True,
                                     timeout=4,check=True)
            self.assertNotIn("bastion.example.invalid",isolated.stdout)
            self.assertFalse(any(line.startswith(("proxyjump ","proxycommand "))
                                 for line in isolated.stdout.lower().splitlines()))
            self.assertIn("permitlocalcommand no",isolated.stdout.lower())

    def test_bounded_ssh_local_process_stderr_hidden_and_timeout(self):
        clean=mod.bounded_exec([sys.executable,"-c",
            "import sys;sys.stderr.write('PRIVATE SECRET\\n');print('safe')"], limit=32, timeout=2)
        self.assertEqual(clean,b"safe\n")
        with self.assertRaisesRegex(mod.EvidenceMissing,"source_read_failed"):
            mod.bounded_exec([sys.executable,"-c","raise SystemExit(7)"],limit=8,timeout=2)
        start=time.monotonic()
        with self.assertRaisesRegex(mod.EvidenceMissing,"ssh_timeout"):
            mod.bounded_exec([sys.executable,"-c","import time;time.sleep(5)"],limit=8,timeout=0.05)
        self.assertLess(time.monotonic()-start,2)

    def test_trust_source_duplicate_key_hashes_are_deduplicated(self):
        fingerprint = "f"*64
        raw = fingerprint+"  /etc/apk/keys/a.pem\n"+fingerprint+"  /etc/apk/keys/b.pem"
        result = mod.trust_snapshot(raw)
        self.assertEqual(result["status"], "observed")
        self.assertEqual(result["sha256"], [fingerprint])
        self.assertNotIn("/etc/apk/keys/a.pem", json.dumps(result))

    def test_wrong_board_or_arch_hard_blocks_before_package_query(self):
        for change, value, reason in (
            ("cat /tmp/sysinfo/board_name", "some-other-router", "board_mismatch"),
            ("cat /etc/apk/arch", "mips_24kc", "architecture_mismatch"),
            ("ubus call system board", '{"board_name":"wrong","release":{"target":"qualcommbe/ipq95xx"}}', "unverified_ubus_board"),
        ):
            with self.subTest(change=change):
                fixture = Fixture()
                fixture.data[change] = value
                with self.assertRaisesRegex(mod.EvidenceMissing, reason):
                    mod.inspect("192.168.1.1", fixture)
                self.assertFalse(any("query" in cmd for _, args, _ in fixture.calls for cmd in args))

    def test_raw_db_count_disagrees_with_filtered_but_valid_json(self):
        fixture = Fixture()
        rows = [row for row in json.loads(INSTALLED) if row["name"] == "kernel"]
        fixture.data["apk --no-cache --network=no --repositories-file /dev/null query --from installed --fields name,version,arch --format json *"] = json.dumps(rows)
        result = mod.inspect("192.168.1.1", fixture)
        self.assertEqual(result["installed_packages"]["status"], "unavailable")
        self.assertEqual(result["installed_packages"]["selected"]["adguardhome"]["status"], "unknown")
        self.assertEqual(result["release_gate"], "IDENTITY_ONLY_INCOMPLETE")

    def test_installed_db_changes_between_proofs_never_proves_absence(self):
        for before, after in (("4 "+"a"*64, "4 "+"b"*64),
                              ("4 "+"a"*64, "3 "+"a"*64),
                              ("4 "+"a"*64, "invalid"),
                              ("4 "+"a"*64, mod.EvidenceMissing("source_read_failed"))):
            with self.subTest(after=str(after)[:12]):
                fixture = Fixture()
                fixture.data["sh -c "+mod.DB_PROOF] = [before, after]
                result = mod.inspect("192.168.1.1", fixture)
                self.assertEqual(result["installed_packages"]["status"], "unavailable")
                self.assertEqual(result["installed_packages"]["selected"]["luci-app-sqm"]["status"], "unknown")

    def test_unsupported_ubus_target_hard_blocks_even_with_exact_board(self):
        for wrong in ("ramips/mt7621", "ath79/generic", "qualcommbe/ipq60xx", "qualcommbe/ipq95xx_extra"):
            with self.subTest(wrong=wrong):
                fixture = Fixture()
                payload = json.loads(BOARD_JSON)
                payload["release"]["target"] = wrong
                fixture.data["ubus call system board"] = json.dumps(payload)
                with self.assertRaisesRegex(mod.EvidenceMissing, "unverified_ubus_board"):
                    mod.inspect("192.168.1.1", fixture)
                self.assertFalse(any("apk" in token for _, args, _ in fixture.calls for token in args))

    def test_invalid_raw_db_proof_never_leaks_source_hashes(self):
        for proof in ("", "0 "+"a"*64, "9000 "+"a"*64,
                      "4 "+"z"*64, "4 "+"a"*64+" sensitive", "4", "4 "+"a"*63):
            with self.subTest(proof=proof[:16]):
                fixture = Fixture()
                fixture.data["sh -c "+mod.DB_PROOF] = proof
                result = mod.inspect("192.168.1.1", fixture)
                self.assertEqual(result["installed_packages"]["status"], "unavailable")
                self.assertEqual(result["release_gate"], "IDENTITY_ONLY_INCOMPLETE")
                if len(proof) >= 32:
                    self.assertNotIn(proof, json.dumps(result))

    def test_missing_rom_cannot_assert_canonical_source(self):
        fixture = Fixture()
        fixture.data["sh -c "+mod.ROM_CHECK] = mod.EvidenceMissing("not_found")
        result = mod.inspect("192.168.1.1", fixture)
        self.assertEqual(result["rom_build"]["status"], "unavailable")
        self.assertEqual(result["release_gate"], "IDENTITY_ONLY_INCOMPLETE")

    def test_missing_or_corrupt_trust_fails_gate(self):
        for text in ("", "abc /etc/apk/keys/key", PUB+"  /etc/sensitive/path", PUB+"  /etc/apk/keys/key\nnot key"):
            with self.subTest(text=text):
                fixture = Fixture()
                fixture.data["find /etc/apk/keys -maxdepth 1 -type f -exec sha256sum {} ;"] = text
                result = mod.inspect("192.168.1.1", fixture)
                self.assertEqual(result["apk_trust_public_key_hashes"]["status"], "unavailable")
                self.assertEqual(result["release_gate"], "IDENTITY_ONLY_INCOMPLETE")

    def test_probe_missing_is_not_zero_or_not_installed(self):
        fixture = Fixture()
        fixture.data["sh -c "+mod.PROBES] = "meminfo=readable\npsi_cpu=unavailable"
        result = mod.inspect("192.168.1.1", fixture)
        self.assertEqual(result["source_access_not_value"]["meminfo"]["status"], "unavailable")
        self.assertEqual(result["source_access_not_value"]["softnet_stat"]["status"], "unavailable")
        self.assertEqual(result["source_access_not_value"]["psi_cpu"]["reason"], "incomplete_source_probe")

    def test_error_output_excludes_ip_and_credentials(self):
        with patch.object(mod, "inspect", side_effect=mod.EvidenceMissing("ssh_unreachable_or_untrusted")):
            buffer = io.StringIO()
            with redirect_stdout(buffer):
                status = mod.main(["--router", "192.168.1.1"])
            self.assertEqual(status, 2)
            text = buffer.getvalue()
            self.assertNotIn("192.168.1.1", text)
            self.assertNotIn("password", text.lower())
            self.assertEqual(json.loads(text)["release_gate"], "BLOCKED")

    def test_ssh_uses_pinned_host_keys_no_password_no_network_actions(self):
        def fake_exec(command, *, limit):
            self.assertEqual(command[0:3],["ssh","-F","/dev/null"])
            for item in ("StrictHostKeyChecking=yes", "PasswordAuthentication=no",
                         "ClearAllForwardings=yes","BatchMode=yes","UpdateHostKeys=no",
                         "ProxyJump=none","ProxyCommand=none", "PermitLocalCommand=no",
                         "GSSAPIAuthentication=no","root@192.168.1.1"):
                self.assertIn(item,command)
            self.assertNotIn("192.168.1.1",command[-1])
            self.assertEqual(limit,mod.MAX_REPLY)
            for forbidden in ("apk add","uci set","rm -","service restart"):
                self.assertNotIn(forbidden,command[-1])
            return b"safe\n"
        with patch.object(mod,"bounded_exec",fake_exec):
            self.assertEqual(mod.read("192.168.1.1", ("cat", "/tmp/sysinfo/board_name")), "safe")


if __name__ == "__main__":
    unittest.main()
