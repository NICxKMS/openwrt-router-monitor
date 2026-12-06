"""Check staged LuCI static modes independently of checkout umask."""
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = ROOT / "openwrt/luci-app-nicx-telemetry"
STATIC = (
    "htdocs/luci-static/resources/nicx-telemetry.css",
    "htdocs/luci-static/resources/view/nicx-telemetry.js",
    "root/usr/share/luci/menu.d/luci-app-nicx-telemetry.json",
    "root/usr/share/rpcd/acl.d/luci-app-nicx-telemetry.json",
)


@unittest.skipUnless(shutil.which("make"), "requires host make")
class LuciPackageModes(unittest.TestCase):
    def test_prepare_hook_normalizes_only_staged_static_files(self):
        with tempfile.TemporaryDirectory(prefix="nicx-luci-modes-") as tmp:
            root = Path(tmp)
            source = root / "source"
            staged = root / "stage"
            for relative in STATIC:
                for destination in (source, staged):
                    target = destination / relative
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes((PACKAGE / relative).read_bytes())
                    target.chmod(0o600)
            unrelated = staged / "unrelated"
            unrelated.write_text("unchanged")
            unrelated.chmod(0o600)
            # Exercise the real recipe's named prepare hook with a minimal
            # stand-in for LuCI's existing post-copy hook invocation.
            (root / "rules.mk").touch()
            include = root / "feeds/luci/luci.mk"
            include.parent.mkdir(parents=True)
            include.write_text(
                "LUCI_NAME:=luci-app-nicx-telemetry\n"
                ".PHONY: prepare\n"
                "prepare:\n\t$(call Build/Prepare/$(LUCI_NAME))\n"
            )
            subprocess.run(
                ["make", "-r", "-f", str(PACKAGE / "Makefile"),
                 "TOPDIR=" + str(root), "PKG_BUILD_DIR=" + str(staged), "prepare"],
                cwd=source, check=True, capture_output=True, timeout=15,
            )
            for relative in STATIC:
                self.assertEqual(stat.S_IMODE((staged / relative).stat().st_mode), 0o644)
                self.assertEqual(stat.S_IMODE((source / relative).stat().st_mode), 0o600)
                self.assertEqual((staged / relative).read_bytes(), (source / relative).read_bytes())
            self.assertEqual(stat.S_IMODE(unrelated.stat().st_mode), 0o600)
            self.assertEqual(unrelated.read_text(), "unchanged")
