import importlib.util
import sys
import tempfile
import os
from unittest.mock import patch
import unittest
from pathlib import Path
from scripts.release_version import ReleaseVersion

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
spec = importlib.util.spec_from_file_location("release_environment", Path(__file__).resolve().parents[1] / "release-environment.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class ReleaseEnvironmentTest(unittest.TestCase):
    def test_all_release_entrypoints_blocked_before_hosted_access(self):
        for tag in ("v1.1.5", "v1.1.5-beta.1", "v2.0.0", "v2.0.0-beta.1"):
            with self.subTest(tag=tag), patch.dict(os.environ, {"RELEASE_TAG": tag}, clear=True), \
                    patch.object(gate.subprocess, "run") as process, patch("urllib.request.build_opener") as opener:
                reason = "Release environment blocked" if tag == "v2.0.0-beta.1" else "Official release blocked"
                with self.assertRaisesRegex(ValueError, reason):
                    gate.main()
                process.assert_not_called()
                opener.assert_not_called()

    def readiness(self):
        expected = {"device_id":"00000000-0000-4000-8000-000000000001",
                    "version":"2.0.1_beta1-r1","source_commit":"a"*40,"build_id":"b"*32}
        row = {**expected, "expected":True, "device_exists":True, "credential_exists":True,
               "credential_active":True, "active_producer_key":"123", "recent_active_receipt":True,
               "fresh_stored_core":True, "candidate_ready":True, "clock_quality":1}
        return expected, row

    def test_ordinary_update_exact_compatible_identity(self):
        expected, row = self.readiness()
        for tag in ("v2.0.0-alpha.1", "v2.0.0-beta.1"):
            gate.check_agents(ReleaseVersion.parse(tag), [expected], [row])
        stable = {**expected, "version": "2.0.1-r1"}
        stable_row = {**row, **stable}
        gate.check_agents(ReleaseVersion.parse("v2.0.0"), [stable], [stable_row])
        for tag, inventory, witness in (
            ("v2.0.0", expected, row),
            ("v2.0.0-beta.1", stable, stable_row),
        ):
            with self.assertRaisesRegex(ValueError, "compatible installed identity"):
                gate.check_agents(ReleaseVersion.parse(tag), [inventory], [witness])

    def test_reject_empty_missing_unexpected_duplicate_and_stale_witnesses(self):
        release = ReleaseVersion.parse("v2.0.0-beta.1")
        expected, row = self.readiness()
        other = {**row, "device_id":"00000000-0000-4000-8000-000000000002"}
        for expected_rows, actual_rows in (([], []), ([expected], []), ([expected], [other]),
             ([expected], [row, other]), ([expected, expected], [row, row])):
            with self.subTest(expected=expected_rows, actual=actual_rows), self.assertRaises(ValueError):
                gate.check_agents(release, expected_rows, actual_rows)
        for field, bad in (("expected", False), ("credential_active", False), ("credential_exists", False),
            ("device_exists", False), ("recent_active_receipt", False), ("fresh_stored_core", False),
            ("candidate_ready", 1), ("active_producer_key", "0"), ("active_producer_key", None),
            ("active_producer_key", "9223372036854775808"), ("source_commit", "c"*40),
            ("build_id", "c"*32), ("version", "2.0.2-r1"), ("version", "1.0.0-r1")):
            with self.subTest(field=field), self.assertRaises(ValueError):
                gate.check_agents(release, [expected], [{**row, field:bad}])

    def test_query_preserves_current_producer_and_stored_receipt_contract(self):
        query = (gate.ROOT / "scripts/v2-readiness.sql").read_text()
        for marker in ("$1::jsonb", "monitor_v2.credentials where not revoked",
                       "sl.producer_key=p.id", "i.boot_id=p.boot_id",
                       "o.receipt_key=r.id and o.producer_key=p.id",
                       "o.status in (1,2)", "w.receipt_id is not null",
                       "r.id>=sl.commit_revision", "o.source_ms>=sl.source_ms"):
            self.assertIn(marker, query)
        self.assertNotIn("public.devices", query)

    def test_catalog_witness_rejects_source_ledger_and_catalog_drift(self):
        import hashlib
        import json
        from scripts.schema_identity import canonical_bytes
        rows = [{"kind":"schema","key":"monitor_v2","value":{"acl":[]}}]
        files = [{"path":"v2/schema/compact-runtime.sql","sha256":"a"*64}]
        query = b"fixture read-only catalog query"
        reference = {"postgres_major":17,"schema_sha256":"b"*64,
                     "catalog_sha256":hashlib.sha256(canonical_bytes(rows)).hexdigest(),
                     "catalog_query_sha256":hashlib.sha256(query).hexdigest()}
        with patch.object(gate,"catalog_reference",return_value=({"schema_sha256":"b"*64,"files":files},reference)) as catalog:
            gate.check_catalog_witness("c"*40, rows, 17, files)
            catalog.assert_called_with("c"*40,gate.ROOT)
            for actual, major, ledger in (([],17,files),(rows,18,files),(rows,17,[]),
                (rows+rows,17,files),([{"kind":"schema","key":"monitor_v2","value":{"acl":["changed"]}}],17,files)):
                with self.assertRaises(ValueError):
                    gate.check_catalog_witness("c"*40,actual,major,ledger)
            catalog.side_effect=ValueError("catalog source drift")
            with self.assertRaisesRegex(ValueError,"catalog source drift"):
                gate.check_catalog_witness("c"*40,rows,17,files)

    def test_first_cutover_requires_exact_identity_and_distinct_fresh_phases(self):
        identity = {"device_id":"00000000-0000-4000-8000-000000000001",
                    "owner_id":"00000000-0000-4000-8000-000000000002",
                    "archive_id":"00000000-0000-4000-8000-000000000003",
                    "frozen_at":"2026-12-03T10:00:00.123456Z","manifest_bytes":123,"manifest_sha256":"a"*64}
        self.assertEqual(gate.first_cutover_parameters(identity),tuple(identity.values()))
        for field, bad in (("owner_id","bad"),("frozen_at","2026-02-30T10:00:00Z"),
                           ("frozen_at","2026-12-03T10:00:00"),("manifest_bytes",True),
                           ("manifest_bytes",262145),("manifest_sha256","bad")):
            with self.subTest(field=field), self.assertRaises(ValueError):
                gate.first_cutover_parameters({**identity,field:bad})
        staged = dict(**identity,identity_matches=True,archive_matches=True,exact_single_device=True,
                      no_prior_v2_state=True,staged_revoked=True,newly_bound=False,
                      staged_ready=True,bound_before_registration=False)
        bound = {**staged,"staged_revoked":False,"newly_bound":True,
                 "staged_ready":False,"bound_before_registration":True}
        gate.check_first_cutover_witness([staged],"staged_revoked",identity)
        gate.check_first_cutover_witness([bound],"bound_before_registration",identity)
        for field in identity:
            swapped = {**identity, field: (124 if field == "manifest_bytes" else "b"*64 if field == "manifest_sha256" else "2026-12-03T10:00:01Z" if field == "frozen_at" else "00000000-0000-4000-8000-000000000099")}
            with self.subTest(field=field), self.assertRaisesRegex(ValueError,"import identity mismatch"):
                gate.check_first_cutover_witness([staged],"staged_revoked",swapped)
        gate.check_first_cutover_witness([{**staged,"frozen_at":"2026-12-03 10:00:00.123456+00"}],"staged_revoked",identity)
        for rows, phase in (([],"staged_revoked"),([staged,staged],"staged_revoked"),
            ([bound],"staged_revoked"),([staged],"bound_before_registration"),
            ([{**bound,"no_prior_v2_state":False}],"bound_before_registration"),
            ([{**staged,"identity_matches":1}],"staged_revoked"),([staged],"ordinary")):
            with self.assertRaises(ValueError):
                gate.check_first_cutover_witness(rows,phase,identity)

    def test_phase_composition_requires_catalog_and_never_substitutes_inventory(self):
        release = ReleaseVersion.parse("v2.0.0-beta.1")
        expected, row = self.readiness()
        identity = {"device_id":expected["device_id"],
                    "owner_id":"00000000-0000-4000-8000-000000000002",
                    "archive_id":"00000000-0000-4000-8000-000000000003",
                    "frozen_at":"2026-12-03T10:00:00Z",
                    "manifest_bytes":123,"manifest_sha256":"a"*64}
        staged = dict(**identity,identity_matches=True,archive_matches=True,exact_single_device=True,
                      no_prior_v2_state=True,staged_revoked=True,newly_bound=False,
                      staged_ready=True,bound_before_registration=False)
        bound = {**staged,"staged_revoked":False,"newly_bound":True,
                 "staged_ready":False,"bound_before_registration":True}
        base = {"catalog_rows":[{"fixture":True}], "postgres_major":17,
                "applied_files":[{"fixture":True}]}
        def verify(phase, **kwargs):
            gate.check_readiness_witness(release, "c"*40, phase=phase, **base, **kwargs)
        with patch.object(gate, "check_catalog_witness") as catalog:
            for phase, rows in (("staged_revoked",[staged]),("bound_before_registration",[bound])):
                verify(phase,import_identity=identity,cutover_rows=rows)
            verify("ordinary",expected=[expected],agent_rows=[row])
            verify("post_install",import_identity=identity,expected=[expected],agent_rows=[row])
            self.assertEqual(catalog.call_count,4)
            self.assertEqual(catalog.call_args.args,("c"*40,base["catalog_rows"],17,base["applied_files"]))
            for phase, params in (
                ("ordinary",{"expected":[expected],"agent_rows":[row],"cutover_rows":[staged]}),
                ("staged_revoked",{"import_identity":identity,"cutover_rows":[staged],"expected":[expected]}),
                ("bound_before_registration",{"import_identity":identity,"cutover_rows":[staged]}),
                ("post_install",{"import_identity":{**identity,"device_id":identity["owner_id"]},
                                 "expected":[expected],"agent_rows":[row]}),
                ("post_install",{"import_identity":identity,"expected":[expected],"agent_rows":[]}),
                ("publication",{}),
            ):
                with self.subTest(phase=phase,params=params), self.assertRaises(ValueError):
                    verify(phase,**params)
            catalog.side_effect = ValueError("catalog drift")
            with self.assertRaisesRegex(ValueError,"catalog drift"):
                verify("ordinary",expected=[expected],agent_rows=[row])

    def test_cross_project_and_unsafe_connection_rejected(self):
        project = "abcdefghijklmnopqrst"
        prefix = f"postgresql://postgres.{project}:password@aws-0-example.pooler.supabase.com:5432/postgres"
        with tempfile.TemporaryDirectory() as directory:
            ca = Path(directory) / "root.crt"
            with patch.dict(os.environ, {"SUPABASE_DB_URL": prefix, "SUPABASE_SECRET_KEY": "fixture", "PGPASSWORD": "ambient"}):
                env = gate.database_env(prefix.replace(":password@", ":pa%3Ass%5Cword@"), project, ca)
            self.assertEqual(env["PGSSLMODE"], "verify-full")
            self.assertNotIn("PGPASSWORD", env)
            self.assertNotIn("SUPABASE_DB_URL", env)
            self.assertNotIn("SUPABASE_SECRET_KEY", env)
            passfile = Path(env["PGPASSFILE"])
            self.assertEqual(passfile.stat().st_mode & 0o777, 0o600)
            self.assertTrue(passfile.read_text().endswith("pa" + chr(92) + ":ss" + chr(92)*2 + "word" + chr(10)))
            for uri in (prefix + "?sslmode=disable", prefix.replace(project,"zyxwvutsrqponmlkjihg"), prefix.replace(":5432",":6543"), prefix.replace("password","bad%0Apass")):
                with self.assertRaises(ValueError):
                    gate.database_env(uri, project, ca)
