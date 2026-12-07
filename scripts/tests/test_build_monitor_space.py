"""Fail-closed package SDK disk guard, mocked I/O only.

Never runs make, apk, signs, downloads, installs, or deletes files.
"""
from pathlib import Path
import importlib.util
import subprocess
import unittest
from unittest.mock import Mock, patch

ROOT=Path(__file__).resolve().parents[2]
SCRIPT=ROOT/"scripts/build-monitor-apks.sh"
HELPER=ROOT/"scripts/check-build-space.py"
GIB=1024**3
KIB=1024


class DiskGuardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.shell=SCRIPT.read_text()
        spec=importlib.util.spec_from_file_location("disk_guard",HELPER)
        cls.guard=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.guard)

    def test_guard_is_before_any_output_creation_or_native_build(self):
        shell=self.shell
        engine=(ROOT/"scripts/build-monitor-apks.py").read_text()
        self.assertIn('exec python3 -B "$repo/scripts/build-monitor-apks.py" "$@"',shell)
        self.assertIn('details=preflight(*argv)',engine)
        self.assertLess(engine.index('details=preflight(*argv)'),
                        engine.index('with tempfile.TemporaryDirectory(prefix=".nicx-monitor-pair-"'))
        self.assertIn('ROOT/"scripts/check-build-space.py"',engine)
        self.assertGreaterEqual(engine.count('scripts/check-build-space.py'),2)
        self.assertIn('KEEP_SUPERSEDED="1"',engine)
        self.assertIn('KEEP_FAILED="1"',engine)
        self.assertIn('--exact-base',engine)
        self.assertNotIn('make -r -C',shell+engine)
        self.assertNotIn('for step in clean compile',shell+engine)

    def test_df_parser_accepts_normal_kib_and_rejects_malformed(self):
        good="Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdd 112177828 80000000 30000000 73% /\n"
        self.assertEqual(self.guard.parse_df_available_kib(good),30000000)
        for bad in ("", "Filesystem\n", good+"unexpected\n",
                    good.replace("30000000","-1"),
                    good.replace("30000000","one"),
                    good.replace("73%","oops"),
                    good.replace("112177828","10")):
            with self.subTest(bad=bad),self.assertRaises(self.guard.SpaceGuardError):
                self.guard.parse_df_available_kib(bad)

    def test_warm_firmware_live_floor_plus_apk_scratch_reserve(self):
        threshold=self.guard.REQUIRED_FREE_KIB
        self.assertEqual(self.guard.FLOOR_KIB,1536*1024)
        self.assertEqual(self.guard.BUILD_RESERVE_KIB,512*1024)
        self.assertEqual(threshold,2*GIB//KIB)
        for free,passes in ((threshold-1,False),(threshold,True),(threshold+1,True),
                            (1536*1024+1,False)):
            with self.subTest(free=free):
                if passes:
                    self.guard.check_available_kib(free,"sdk")
                else:
                    with self.assertRaisesRegex(self.guard.SpaceGuardError,"2 GiB"):
                        self.guard.check_available_kib(free,"sdk")

    def test_df_command_fails_closed_on_failure_or_unavailable(self):
        good="Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdd 32000000 1000000 30000000 4% /\n"
        with patch.object(self.guard.subprocess,"run",return_value=subprocess.CompletedProcess([],0,good,"")) as run:
            self.assertEqual(self.guard.df_available_kib(Path("/tmp")),30000000)
            args,_=run.call_args
            self.assertEqual(args[0][:2],["df","-Pk"])
        for error in (FileNotFoundError("df"),subprocess.TimeoutExpired("df",5),
                      subprocess.CalledProcessError(1,"df")):
            with self.subTest(error=type(error).__name__),patch.object(self.guard.subprocess,"run",side_effect=error):
                with self.assertRaises(self.guard.SpaceGuardError):
                    self.guard.df_available_kib(Path("/tmp"))

    def test_inode_parser_and_minimum_reject_missing_or_exhausted(self):
        good="Filesystem Inodes IUsed IFree IUse% Mounted on\n/dev/sdd 7143424 2214777 4928647 32% /\n"
        self.assertEqual(self.guard.parse_df_available_inodes(good),4928647)
        self.guard.check_available_inodes(8192,"sdk")
        for count in (8191,-1,None,True):
            with self.subTest(free=count),self.assertRaises(self.guard.SpaceGuardError):
                self.guard.check_available_inodes(count,"sdk")
        for bad in ("",good+"second\n",good.replace("4928647","-1"),
                    good.replace("4928647","nan"),good.replace("7143424","1"),
                    good.replace("32%","bad"),good.replace("IFree","Total")):
            with self.subTest(bad=bad),self.assertRaises(self.guard.SpaceGuardError):
                self.guard.parse_df_available_inodes(bad)

    def test_inode_probe_fails_closed_without_mutating_filesystem(self):
        for err in (FileNotFoundError("df"),subprocess.TimeoutExpired("df",5),
                    subprocess.CalledProcessError(1,"df")):
            with self.subTest(err=type(err).__name__),patch.object(self.guard.subprocess,"run",side_effect=err):
                with self.assertRaises(self.guard.SpaceGuardError):
                    self.guard.df_available_inodes(Path("/tmp"))

    def test_per_filesystem_dedup_and_split_sdk_output_tmpdir(self):
        # No filesystem read or df command: all disk usage/device fields stubbed.
        with patch.object(self.guard,"nearest_existing",side_effect=lambda p:Path(str(p))) as nearest, \
             patch.object(self.guard.os,"stat",side_effect=lambda path:Mock(st_dev=1 if str(path) in ("/sdk","/sdk/out") else 2)), \
             patch.object(self.guard,"df_available_kib",side_effect=[self.guard.REQUIRED_FREE_KIB,
                    self.guard.REQUIRED_FREE_KIB-1]) as df, \
             patch.object(self.guard,"df_available_inodes",return_value=self.guard.REQUIRED_FREE_INODES) as inodes:
            with self.assertRaisesRegex(self.guard.SpaceGuardError,"temporary"):
                self.guard.validate_paths([("sdk","/sdk"),("output","/sdk/out"),("temporary","/tmp")])
            self.assertEqual(df.call_count,2)
            self.assertEqual(inodes.call_count,1)
            self.assertEqual(nearest.call_count,3)

    def test_nearest_existing_path_is_noncreating_and_missing_fs_fails(self):
        with patch.object(self.guard.Path,"exists",return_value=False):
            with self.assertRaises(self.guard.SpaceGuardError):
                self.guard.nearest_existing("/nonexistent/build")
        self.assertNotIn("shutil.rmtree",HELPER.read_text())
        self.assertNotIn("os.unlink",HELPER.read_text())
        self.assertNotIn("mkdir(",HELPER.read_text())


if __name__=="__main__":
    unittest.main()
