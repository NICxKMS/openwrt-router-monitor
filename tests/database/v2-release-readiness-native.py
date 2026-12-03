#!/usr/bin/env python3
"""Exact release witness regressions on a fresh socket-only PG17 fixture.

Uses only synthetic devices and the selected seven SQL files. No deployed
database, provider, router or credential operation is accessed.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("base", Path(__file__).with_name("v2-postgres-races.py"))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

sys.path.insert(0, str(ROOT / "scripts"))
gate_spec = importlib.util.spec_from_file_location("gate", ROOT / "scripts/release-environment.py")
gate = importlib.util.module_from_spec(gate_spec)
gate_spec.loader.exec_module(gate)


def catalog_rows(fixture):
    query = (ROOT / "scripts/v2-catalog.sql").read_text()
    return json.loads(fixture.sql("begin read only; set local search_path=pg_catalog; " + query + " rollback;", role=False))


def check_catalog(fixture):
    reference = json.loads((ROOT / "scripts/v2-catalog-reference.json").read_text())
    query = (ROOT / "scripts/v2-catalog.sql").read_bytes()
    rows = catalog_rows(fixture)
    assert rows and len({(r["kind"], r["key"]) for r in rows}) == len(rows)
    assert int(fixture.sql("show server_version_num", role=False)) // 10000 == reference["postgres_major"] == 17
    assert hashlib.sha256(query).hexdigest() == reference["catalog_query_sha256"]
    assert hashlib.sha256(gate.canonical_bytes(rows)).hexdigest() == reference["catalog_sha256"]
    assert rows == sorted(rows, key=lambda row: (row["kind"].encode(), row["key"].encode()))
    types = {r['key']: r['value'] for r in rows if r['kind'] == 'type'}
    for name in ('bucket_value','scoped_bucket_value','scoped_boundary_value'):
        assert types[name]['kind'] == 'c' and types[name]['attributes'] and 'acl' in types[name]
    assert all('persistence' in r['value'] for r in rows if r['kind']=='relation')
    # All ACL witnesses carry grantee, grantor, privilege, grantability.
    assert all(isinstance(item, list) and len(item) == 4
               and all(isinstance(field, str) for field in item[:3])
               and type(item[3]) is bool
               for r in rows for item in r['value'].get('acl', []))
    assert any(item[1]=='$owner' for r in rows for item in r['value'].get('acl',[]))
    # Read-only witness must distinguish actual composite definition and type ACL drift.
    for change in ("alter type monitor_v2.bucket_value add attribute review_fixture integer", "grant usage on type monitor_v2.bucket_value to public"):
        changed=json.loads(fixture.sql("begin; " + change + "; set local search_path=pg_catalog; " + query.decode() + " rollback;",role=False))
        assert hashlib.sha256(gate.canonical_bytes(changed)).hexdigest()!=reference['catalog_sha256'], change
    assert catalog_rows(fixture)==rows
    print("PASS exact deterministic PG17 catalog", len(rows), flush=True)


def check_cutover(fixture):
    q = (ROOT / "scripts/v2-first-cutover.sql").read_text().strip().rstrip(";")
    owner, device, archive = (base.uid() for _ in range(3))
    identity = dict(device_id=device, owner_id=owner, archive_id=archive,
                    frozen_at="2026-12-02T08:03:49.998633Z", manifest_bytes=123, manifest_sha256="a"*64)
    d, o, a = map(base.literal, (device, owner, archive))
    when = base.literal(identity["frozen_at"])
    def witness(expected):
        params = gate.first_cutover_parameters(expected)
        values = ",".join(base.literal(v) if isinstance(v, str) else str(v) for v in params)
        sql = ("begin read only; prepare cutover_fixture(uuid,uuid,uuid,timestamptz,integer,text) as "
               "select row_to_json(x) from (" + q + ") x; execute cutover_fixture(" + values + "); rollback;")
        return [json.loads(fixture.sql(sql, role=False))]
    def rejected(fn):
        try:
            fn()
        except ValueError:
            return
        raise AssertionError("wrong first-cutover witness accepted")
    fixture.sql(f"insert into auth.users values({o});insert into monitor_v2.devices values({d},{o},'fixture');"
                f"insert into monitor_v2.credentials(device_id,token_hash,revoked) values({d},repeat('b',64),true);"
                f"insert into monitor_v2.legacy_archives values({d},{a},{o},{d},{when},123,repeat('a',64));", role=False)
    staged = witness(identity)
    gate.check_first_cutover_witness(staged, "staged_revoked", identity)
    swapped = {**identity, "archive_id":base.uid()}
    rejected(lambda: gate.check_first_cutover_witness(staged, "staged_revoked", swapped))
    rejected(lambda: gate.check_first_cutover_witness(witness(swapped), "staged_revoked", swapped))
    rejected(lambda: gate.check_first_cutover_witness(staged, "bound_before_registration", identity))
    result = json.loads(fixture.sql(f"select monitor_v2.change_credential_cas({o},{d},1,repeat('c',64))"))
    assert result == {"ok":True,"revision":"2"}
    bound = witness(identity)
    gate.check_first_cutover_witness(bound, "bound_before_registration", identity)
    rejected(lambda: gate.check_first_cutover_witness(bound, "staged_revoked", identity))
    fixture.sql(f"delete from monitor_v2.devices where id={d};delete from auth.users where id={o}", role=False)
    print("PASS actual SQL staged/bound identity and swapped-witness refusal", flush=True)


def check_readiness(fixture):
    q = (ROOT / "scripts/v2-readiness.sql").read_text().strip().rstrip(";")
    fixture.setUp()
    device = base.literal(fixture.device)
    expected_a = dict(device_id=fixture.device, version="2.0.0-r1", source_commit="a"*40, build_id="b"*32)
    expected_b = {**expected_a, "source_commit":"c"*40, "build_id":"d"*32}
    def read(entries):
        args = base.literal(json.dumps(entries))
        sql = ("begin read only; prepare readiness_fixture(jsonb) as "
               "select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (" + q +
               ") x; execute readiness_fixture(" + args + "); rollback;")
        return json.loads(fixture.sql(sql, role=False))
    def check(label, entry, ready, core=None):
        rows = read([entry])
        assert len(rows) == 1 and rows[0]["expected"] is True, (label, rows)
        assert rows[0]["candidate_ready"] is ready, (label, rows)
        if core is not None:
            assert rows[0]["fresh_stored_core"] is core, (label, rows)
        print("PASS", label, flush=True)
    def stored(item):
        batch = fixture.batch()
        batch["items"] = [item]
        receipt = json.loads(fixture.sql(fixture.ingest(batch)))
        assert receipt["items"][0]["status"] == "stored", receipt
    def inventory(identity, seq, source):
        payload = dict(agent_version=identity["version"], source_commit=identity["source_commit"],
                       build_id=identity["build_id"], model="fixture", kernel="fixture", version="fixture",
                       revision="fixture", target="fixture", description="fixture")
        stored(dict(stream="structural", seq=seq, source_ms=source, interval_start_ms=None,
                    policy_revision=1, observed_at=None, status="valid", detail=dict(kind="inventory",payload=payload)))
    def core(seq, source):
        stored(dict(stream="cpu",seq=seq,source_ms=source,interval_start_ms=source-1000,
                    policy_revision=1,observed_at=None,status="valid",values=dict(cpu_pct=42,load1=None)))
    check("registration alone is not readiness", expected_a, False, False)
    inventory(expected_a, 1, 10000)
    core(1, 40000)
    check("exact old installed build qualifies only for its own identity", expected_a, True, True)
    check("old build fails new expected identity", expected_b, False, True)
    inventory(expected_b, 2, 30000)
    check("new inventory cannot reuse earlier receipt even with later source_ms", expected_b, False, False)
    core(2, 25000)
    check("late pre-inventory observation cannot qualify", expected_b, False, False)
    core(3, 45000)
    check("new build current inventory and stored measurement qualify", expected_b, True, True)
    rows = read([])
    assert len(rows)==1 and rows[0]["expected"] is False and rows[0]["candidate_ready"] is False
    # Keep the actual producer, receipt and other fields fixed. Only change
    # the effective timestamp to isolate the freshness predicate.
    obs = (f"where producer_key=(select active_producer_key from monitor_v2.device_live where device_id={device}) "
           "and stream_id=1 and seq=3")
    fixture.sql("update monitor_v2.observations set effective_at=statement_timestamp()-interval '11 minutes' "+obs,role=False)
    check("recent receipt cannot qualify stale measured core", expected_b, False, False)
    fixture.sql("update monitor_v2.observations set effective_at=statement_timestamp()+interval '6 minutes' "+obs,role=False)
    check("future measurement outside tolerance rejected", expected_b, False, False)
    fixture.sql("update monitor_v2.observations set effective_at=statement_timestamp() "+obs,role=False)
    check("same receipt and producer with fresh measurement qualify", expected_b, True, True)
    fixture.producer=base.uid()
    fixture.confirm(fixture.prepare())
    check("new producer cannot reuse previous generation inventory/core", expected_b, False, False)
    inventory(expected_b, 1, 50000)
    core(1, 55000)
    check("new producer with its own expected build evidence qualifies", expected_b, True, True)


def main():
    fixture = base.PostgreSQLRaces()
    try:
        fixture.setUpClass()
        check_catalog(fixture)
        check_cutover(fixture)
        check_readiness(fixture)
    finally:
        fixture.doClassCleanups()


if __name__ == "__main__":
    main()
