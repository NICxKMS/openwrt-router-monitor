"""Offline trust pin and bounded tool archive tests (no signing or provider access)."""
import hashlib
import io
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import release_trust as trust


class ReleaseTrustTest(unittest.TestCase):
    def test_existing_firmware_anchor_has_exact_pem_and_der(self):
        trust.require_digest(trust.PUBLIC_KEY, trust.FIRMWARE_PEM_SHA256, 16384)
        trust.require_public_key(trust.PUBLIC_KEY)

    def test_wrong_tool_digest_and_symlink_are_rejected(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work)/"apk"
            path.write_bytes(b"untrusted tool")
            with self.assertRaisesRegex(ValueError,"digest mismatch"):
                trust.official_inputs(path)
            link = Path(work)/"link"
            link.symlink_to(path)
            with self.assertRaisesRegex(ValueError,"Invalid pinned"):
                trust.official_inputs(link)

    def test_pinned_archive_checked_before_parse_and_exact_member_only(self):
        with tempfile.TemporaryDirectory() as work:
            archive = Path(work)/"tool.apk"
            output = Path(work)/"apk.static"
            body = b"synthetic executable bytes"
            with tarfile.open(archive,"w:gz") as tar:
                decoy=tarfile.TarInfo("sbin/other")
                decoy.size=5
                tar.addfile(decoy,io.BytesIO(b"decoy"))
                member=tarfile.TarInfo("sbin/apk.static")
                member.size=len(body)
                tar.addfile(member,io.BytesIO(body))
            digest=hashlib.sha256(archive.read_bytes()).hexdigest()
            with patch.object(trust.tarfile,"open") as read:
                with self.assertRaisesRegex(ValueError,"digest mismatch"):
                    trust.extract_tool(archive,output)
                read.assert_not_called()
            with patch.object(trust,"APK_ARCHIVE_SHA256",digest):
                with self.assertRaisesRegex(ValueError,"executable digest mismatch"):
                    trust.extract_tool(archive,output)
                self.assertFalse(output.exists())
                with patch.object(trust,"APK_BINARY_SHA256",hashlib.sha256(body).hexdigest()):
                    trust.extract_tool(archive,output)
                    self.assertEqual(output.read_bytes(),body)
                    self.assertEqual(output.stat().st_mode & 0o777,0o700)
                    with self.assertRaises(FileExistsError):
                        trust.extract_tool(archive,output)

    def test_duplicate_exact_tool_members_are_rejected_without_output(self):
        with tempfile.TemporaryDirectory() as work:
            archive = Path(work)/"tool.apk"
            output = Path(work)/"apk.static"
            body = b"fixture"
            with tarfile.open(archive, "w:gz") as tar:
                for _ in range(2):
                    member = tarfile.TarInfo("sbin/apk.static")
                    member.size = len(body)
                    tar.addfile(member, io.BytesIO(body))
            with patch.object(trust, "APK_ARCHIVE_SHA256", hashlib.sha256(archive.read_bytes()).hexdigest()), patch.object(trust, "APK_BINARY_SHA256", hashlib.sha256(body).hexdigest()):
                with self.assertRaises(ValueError):
                    trust.extract_tool(archive, output)
            self.assertFalse(output.exists())

    def test_approved_key_is_not_candidate_controlled(self):
        with tempfile.TemporaryDirectory() as work:
            public = Path(work)/"public.pem"
            public.write_bytes(trust.PUBLIC_KEY.read_bytes())
            with patch.object(trust.subprocess,"check_output",return_value=b"other DER") as read:
                with self.assertRaisesRegex(ValueError,"not the approved"):
                    trust.require_public_key(public)
                self.assertEqual(read.call_args.args[0][4], str(public))
