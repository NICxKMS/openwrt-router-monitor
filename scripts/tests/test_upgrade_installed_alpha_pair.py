"""No-network, no-router negative/positive contract for owner-only sameboot pair updater."""
import hashlib
import importlib.util
import io
from pathlib import Path
import os
import subprocess
import struct
import sys
import tarfile
import tempfile
import unittest
from unittest import mock
import zlib

SCRIPT = Path(__file__).resolve().parents[1] / "upgrade-installed-alpha-pair.py"
sys.path.insert(0, str(SCRIPT.parent))
spec = importlib.util.spec_from_file_location("installed_alpha_runtime", SCRIPT)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

def operations(old=runner.OLD_VERSION, new=runner.NEW_VERSION, action="Upgrading"):
    return "\n".join(
        f"({i}/2) {action} {name} ({old} -> {new})"
        for i, name in enumerate(runner.NAMES, 1)
    )

DEVICE = b"11111111-1111-4111-8111-111111111111"
BOOT = b"22222222-2222-4222-8222-222222222222"
PRODUCER = b"33333333-3333-4333-8333-333333333333"

def spool_payloads(count):
    return {
        f"i{1 + i % 21:02}-{i + 1:016}": ("sample-%d" % i).encode()
        for i in range(count)
    }

def spool_state(count=37, pending=0, batch_len=0, wrong_magic=False, wrong_device=False,
                wrong_boot=False, wrong_producer=False):
    body = bytearray(12064)
    body[:8] = b"NICXSPL\x02" if wrong_magic else b"NICXSPL\x03"
    body[8:44] = BOOT if wrong_device else DEVICE
    body[44:80] = b"x"*36 if wrong_boot else BOOT
    body[80:116] = b"0"*36 if wrong_producer else PRODUCER
    struct.pack_into("<QQQ", body, 188, count, pending, batch_len)
    for i, payload in enumerate(list(spool_payloads(count).values())[:128]):
        struct.pack_into("<10Q", body, 12064 - 4 - 128 * 80 + i * 80,
                         1 + i % 21, i + 1, 1, 1, 1, len(payload),
                         len(payload), zlib.crc32(payload), 4096, 0)
    struct.pack_into("<I", body, 12060, zlib.crc32(body[:12060]))
    return bytes(body)

def tar_state(path, *, count=37, pending=0, corrupt=False, link=False, add_config=True,
              wrong_magic=False, wrong_device=False, wrong_boot=False, wrong_producer=False,
              missing_payload=False, corrupt_payload=False, extra_payload=False, bad_lock=False):
    data = spool_state(count, pending, 0, wrong_magic, wrong_device, wrong_boot, wrong_producer)
    if corrupt:
        data = data[:-1] + bytes([data[-1] ^ 1])
    with tarfile.open(path, "w") as tar:
        if add_config:
            cfg = b"config nicx-telemetry 'main'\n option enabled '0'\n option device_id '"+DEVICE+b"'\n"
            item = tarfile.TarInfo("etc/config/nicx-telemetry")
            item.mode = 0o600
            item.size = len(cfg)
            tar.addfile(item, io.BytesIO(cfg))
        root = runner.SPOOL_REL + "/"
        index = tarfile.TarInfo(root + "spool-state")
        index.mode = 0o600
        if link:
            index.type = tarfile.SYMTYPE
            index.linkname = "/etc/shadow"
        else:
            index.size = len(data)
        tar.addfile(index, None if link else io.BytesIO(data))
        lock_data = b"x" if bad_lock else b""
        lock = tarfile.TarInfo(root + "spool.lock")
        lock.mode = 0o600
        lock.size = len(lock_data)
        tar.addfile(lock, io.BytesIO(lock_data))
        for n, (name, payload) in enumerate(spool_payloads(count).items()):
            if missing_payload and n == 0:
                continue
            if corrupt_payload and n == 0:
                payload = b"X" * len(payload)
            item = tarfile.TarInfo(root + name)
            item.mode = 0o600
            item.size = len(payload)
            tar.addfile(item, io.BytesIO(payload))
        if extra_payload:
            item = tarfile.TarInfo(root + "i02-0000000000000123")
            item.mode = 0o600
            item.size = 3
            tar.addfile(item, io.BytesIO(b"bad"))

class UpgradePlan(unittest.TestCase):
    def test_exact_two_signed_upgrades_and_final_newline(self):
        for reverse in (False, True):
            names = list(runner.NAMES)
            if reverse:
                names.reverse()
            text = "\n".join(
                f"({i}/2) Upgrading {name} ({runner.OLD_VERSION} -> {runner.NEW_VERSION})"
                for i, name in enumerate(names, 1))
            self.assertIsNone(runner.exact_pair_plan(text,runner.OLD_VERSION,runner.NEW_VERSION,"Upgrading"))
            self.assertIsNone(runner.exact_pair_plan(text+"\n",runner.OLD_VERSION,runner.NEW_VERSION,"Upgrading"))

    def test_real_apk3_final_summary_is_not_a_third_operation(self):
        summary = "OK: 71.5 MiB in 224 packages"
        for action, old, new in (("Upgrading", runner.OLD_VERSION, runner.NEW_VERSION),
                                 ("Downgrading", runner.NEW_VERSION, runner.OLD_VERSION)):
            valid = operations(old, new, action)
            runner.exact_pair_plan(valid + "\n" + summary, old, new, action)
            runner.exact_pair_plan(valid + "\n" + summary + "\n", old, new, action)
            for bad in ("OK: no packages", "OK: 71.5 MiB in 0 packages",
                        "OK: 71.5 MiB in 224 packages\x1b[0m",
                        "Warning: unknown package", "OK: 71.5 MiB in 224 packages\nextra"):
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    runner.exact_pair_plan(valid + "\n" + bad, old, new, action)

    def test_matching_signed_rollback_only(self):
        text = operations(runner.NEW_VERSION,runner.OLD_VERSION,action="Downgrading")
        self.assertIsNone(runner.exact_pair_plan(text,runner.NEW_VERSION,runner.OLD_VERSION,"Downgrading"))
        with self.assertRaises(ValueError):
            runner.exact_pair_plan(text,runner.OLD_VERSION,runner.NEW_VERSION,"Upgrading")

    def test_refuse_unicode_controls_and_noncanonical_newline(self):
        valid = operations()
        lines = valid.split("\n")
        for sep in ("\r","\r\n","\v","\f","\u2028","\u2029","\x85","\x1c","\x1d","\x1e","\t","\x00"):
            with self.subTest(sep=repr(sep)),self.assertRaises(ValueError):
                runner.exact_pair_plan(sep.join(lines),runner.OLD_VERSION,runner.NEW_VERSION,"Upgrading")

    def test_refuse_renamed_extra_missing_mixed_or_duplicate(self):
        valid=operations()
        bad=[
            valid+"\n\n", "\n"+valid,
            valid.replace("Upgrading", "Installing", 1),
            valid.replace("(2/2)", "(3/3)"),
            valid.replace("luci-app-nicx-telemetry", "nicx-telemetry"),
            valid.replace("nicx-telemetry", "other-monitor", 1),
            valid.replace(runner.OLD_VERSION, "2.0.0_alpha1-r1", 1),
            valid.replace(runner.NEW_VERSION, "2.1.0_alpha2-r1", 1),
            valid + "\n(3/3) Installing root-kit (1.0)",
            valid.replace("Upgrading", "Upgrading\x1b[0m", 1),
            "X" * 4097
        ]
        for item in bad:
            with self.subTest(bad=repr(item[:85])),self.assertRaises(ValueError):
                runner.exact_pair_plan(item,runner.OLD_VERSION,runner.NEW_VERSION,"Upgrading")

    def test_apk_command_never_adds_trust_bypass(self):
        stage="/tmp/nicx-alpha-upgrade.A1bC"
        for mode,version in (("target",runner.NEW_VERSION),("rollback",runner.OLD_VERSION)):
            pair=tuple(f"{stage}/{mode}/{n}-{version}.apk" for n in runner.NAMES)
            for simulation in (False,True):
                cmd=runner.strict_apk_router_command(pair,mode=mode,simulate=simulation)
                self.assertNotIn("--allow-untrusted",cmd)
                self.assertIn("--network=no",cmd)
                self.assertIn("--repositories-file",cmd)
                self.assertEqual(cmd[-2:],list(pair))
                self.assertEqual("--simulate" in cmd, simulation)
            for invalid in [("/tmp/other/evil.apk",pair[1]),
                            (pair[0],pair[0],pair[1]),
                            (pair[0],"/tmp/nicx-alpha-upgrade.A1bC/../../etc/shadow"),
                            (pair[0],pair[0]),
                            (pair[1],pair[0]),
                            (pair[0],pair[1].replace(version,"wrong-version"))]:
                with self.subTest(mode=mode,paths=invalid),self.assertRaises(ValueError):
                    runner.strict_apk_router_command(invalid,mode=mode)
            with self.assertRaises(ValueError):
                runner.strict_apk_router_command(pair,mode="rollback" if mode=="target" else "target")

class RouterSymlinkPreflight(unittest.TestCase):
    def test_busybox_safe_symlink_gate_fails_closed_for_links_and_find_errors(self):
        # Extract the verbatim command from the actual preflight rather than
        # testing a second independently authored implementation.
        source = SCRIPT.read_text()
        self.assertNotIn("-print -quit", source)
        marker = 'links=$(find /etc/nicx-telemetry /tmp/nicx-telemetry -type l -print 2>/dev/null) || exit 1'
        self.assertEqual(source.count(marker),1)
        snippet = marker + '\ntest -z "$links"'
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp)
            cred=base/"credentials"; spool=base/"spool"
            cred.mkdir();spool.mkdir()
            def check():
                sample=snippet.replace('/etc/nicx-telemetry',str(cred)).replace('/tmp/nicx-telemetry',str(spool))
                return subprocess.run(['/bin/sh','-c',sample],capture_output=True,timeout=5)
            self.assertEqual(check().returncode,0)
            (spool/'evil').symlink_to('/etc/shadow')
            self.assertNotEqual(check().returncode,0)
            (spool/'evil').unlink()
            spool.rmdir()
            # find failing with no stdout must NOT become a false safe result.
            self.assertNotEqual(check().returncode,0)

class SourceGateArguments(unittest.TestCase):
    def test_github_run_id_is_a_canonical_string_passed_to_ci_gate(self):
        from types import SimpleNamespace
        argv = ["upgrade-installed-alpha-pair.py", "--router", "root@192.0.2.1",
                "--new-artifacts", "/nonexistent", "--old-rollback-artifacts", "/nonexistent",
                "--source-commit", "a" * 40, "--ci-run", "47776279460",
                "--apk-bin", "/nonexistent"]
        gate = SimpleNamespace(qualify=mock.Mock(side_effect=ValueError("gate refuses synthetic run")))
        with mock.patch.object(sys, "argv", argv), \
             mock.patch.object(runner, "load", return_value=gate) as loading, \
             mock.patch.object(runner, "official_inputs", side_effect=AssertionError("must not inspect signer")):
            with self.assertRaisesRegex(ValueError, "gate refuses synthetic run"):
                runner.main()
        loading.assert_called_once_with("alpha_integration_gate", "check-alpha-integration.py")
        gate.qualify.assert_called_once_with("a" * 40, "47776279460", runner.TARGET_TAG)

    def test_noncanonical_ci_id_fails_before_any_external_call(self):
        for bad in ("0", "00", "01", "-1", "1.0", "+1", " 4", "4 ", "1" * 21):
            argv = ["upgrade-installed-alpha-pair.py", "--router", "root@192.0.2.1",
                    "--new-artifacts", "/nonexistent", "--old-rollback-artifacts", "/nonexistent",
                    "--source-commit", "a" * 40, "--ci-run", bad,
                    "--apk-bin", "/nonexistent"]
            with self.subTest(id=bad),mock.patch.object(sys, "argv", argv), \
                 mock.patch.object(runner, "load", side_effect=AssertionError("no external actions")):
                with self.assertRaises(ValueError): runner.main()

class BackupState(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.archive=Path(self.temp.name)/"private.tar"

    def test_valid_frozen_queue_must_preserve_nonzero_records(self):
        tar_state(self.archive,count=37)
        os.chmod(self.archive,0o600)
        count,digest,manifest=runner.check_spool_backup(self.archive)
        self.assertEqual(count,37)
        self.assertEqual(digest,hashlib.sha256(spool_state()).hexdigest())
        self.assertRegex(manifest,r"^[a-f0-9]{64}$")

    def test_reject_pending_crc_corruption_symlink_and_missing_config(self):
        for change in (dict(pending=1),dict(corrupt=True),dict(link=True),dict(add_config=False),
                       dict(count=129),dict(wrong_magic=True),dict(wrong_device=True),
                       dict(wrong_boot=True),dict(wrong_producer=True),
                       dict(missing_payload=True),dict(corrupt_payload=True),
                       dict(extra_payload=True),dict(bad_lock=True)):
            with self.subTest(change=change):
                tar_state(self.archive,**change)
                os.chmod(self.archive,0o600)
                with self.assertRaises(ValueError):runner.check_spool_backup(self.archive)

    def test_shell_fingerprint_matches_archive_all_payloads_and_detects_mutation(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            # Same positive row count as the authorized physical JIDU witness:
            # 35 retained payload files, but synthetic identities and contents.
            contents = {"spool-state": spool_state(35), "spool.lock": b"",
                        **spool_payloads(35)}
            tar_state(self.archive, count=35)
            os.chmod(self.archive, 0o600)
            _, _, expected = runner.check_spool_backup(self.archive)
            for name, body in contents.items():
                (folder / name).write_bytes(body)
                (folder / name).chmod(0o600)

            def local_remote(_remote, _ssh, argv, **kwargs):
                assert argv[:2] == ["sh", "-c"]
                script = argv[2].replace(runner.SPOOL_DIR, str(folder))
                # Remote runs as root; isolated host unit harness uses this
                # unprivileged test process while retaining exact mode checks.
                script = script.replace("'0:700'", f"'{os.getuid()}:700'")
                script = script.replace("'0:600:1'", f"'{os.getuid()}:600:1'")
                out = subprocess.run(["/bin/sh", "-c", script], capture_output=True,
                                     text=True, check=True)
                return out.stdout.strip()

            with mock.patch.object(runner, "shell_remote", local_remote):
                self.assertEqual(runner.current_spool_fingerprint(None, None), expected)
                # Index SHA is unchanged; mutation of one retained item MUST
                # change the entire private queue fingerprint.
                first = next(iter(spool_payloads(35)))
                (folder / first).write_bytes(b"tampered")
                self.assertNotEqual(runner.current_spool_fingerprint(None, None), expected)
                (folder / first).write_bytes(spool_payloads(35)[first])
                (folder / "unknown").write_bytes(b"extra")
                with self.assertRaises(subprocess.CalledProcessError):
                    runner.current_spool_fingerprint(None, None)
                (folder / "unknown").unlink()
                (folder / first).chmod(0o644)
                with self.assertRaises(subprocess.CalledProcessError):
                    runner.current_spool_fingerprint(None, None)
                (folder / first).chmod(0o600)
                (folder / ".hidden").write_bytes(b"hidden")
                with self.assertRaises(subprocess.CalledProcessError):
                    runner.current_spool_fingerprint(None, None)

    def test_private_archive_must_not_be_world_readable(self):
        tar_state(self.archive)
        os.chmod(self.archive,0o644)
        with self.assertRaises(ValueError):runner.check_spool_backup(self.archive)

class ArtifactTrust(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name)
        self.source="f"*40
        (self.folder/"SOURCE_COMMIT").write_text(self.source+"\n")
        (self.folder/"SIGNING_KEY_SHA256").write_text(runner.FIRMWARE_DER_SHA256+"\n")
        sums=[]
        for n in runner.NAMES:
            name=f"{n}-{runner.NEW_VERSION}.apk"
            (self.folder/name).write_bytes(("binary-verified-"+n).encode())
            sums.append(hashlib.sha256((self.folder/name).read_bytes()).hexdigest()+"  "+name)
        (self.folder/"SHA256SUMS").write_text("\n".join(sums)+"\n")

    def test_bundle_source_digest_and_signer_must_match(self):
        with mock.patch.object(runner,"verify_apk_pair") as verifier:
            result,_=runner.signed_pair(self.folder,runner.NEW_VERSION,self.source,
                             Path("/unused/apk"),Path("/unused/firmware.pub"),runner.FIRMWARE_DER_SHA256)
            self.assertEqual(set(result),{f"{n}-{runner.NEW_VERSION}.apk" for n in runner.NAMES})
            verifier.assert_called_once()
        (self.folder/"SIGNING_KEY_SHA256").write_text("0"*64+"\n")
        with self.assertRaises(ValueError):runner.signed_pair(self.folder,runner.NEW_VERSION,
                 self.source,Path("/unused/apk"),Path("/unused/key"),runner.FIRMWARE_DER_SHA256)

    def test_missing_extra_or_tampered_apk_rejected_before_verification(self):
        with mock.patch.object(runner,"verify_apk_pair") as verifier:
            for change in ("source","extra","tamper"):
                original=(self.folder/"SOURCE_COMMIT").read_text()
                sums=(self.folder/"SHA256SUMS").read_text()
                apk=self.folder/f"{runner.NAMES[0]}-{runner.NEW_VERSION}.apk"
                content=apk.read_bytes()
                if change=="source":(self.folder/"SOURCE_COMMIT").write_text("a"*40+"\n")
                if change=="extra":(self.folder/"SHA256SUMS").write_text(sums+"0"*64+"  other.apk\n")
                if change=="tamper":apk.write_bytes(b"changed binary")
                with self.subTest(case=change),self.assertRaises(ValueError):
                    runner.signed_pair(self.folder,runner.NEW_VERSION,self.source,
                        Path("/unused/apk"),Path("/unused/key"),runner.FIRMWARE_DER_SHA256)
                (self.folder/"SOURCE_COMMIT").write_text(original)
                (self.folder/"SHA256SUMS").write_text(sums)
                apk.write_bytes(content)
            verifier.assert_not_called()

if __name__ == "__main__":
    unittest.main()
