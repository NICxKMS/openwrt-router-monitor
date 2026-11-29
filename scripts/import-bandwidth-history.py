#!/usr/bin/env python3
"""Import day-precision history after an earlier cutover, with a verified frozen overlap CSV."""
import argparse
import csv
import datetime as dt
import decimal
import hashlib
import io
import os
from pathlib import Path
import subprocess
import uuid

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cutover",required=True)
    p.add_argument("--recovered-ledger-csv",type=Path,required=True)
    p.add_argument("--recovered-ledger-sha256",required=True,help="Expected digest from the verified backup manifest")
    p.add_argument("--apply",action="store_true")
    p.add_argument("--backup-confirmed",action="store_true")
    a=p.parse_args()
    if a.apply and not a.backup_confirmed:
        p.error("--apply requires --backup-confirmed")
    if not os.environ.get("PGSERVICE") and not os.environ.get("PGHOST"):
        p.error("Explicit PGSERVICE or PGHOST is required")
    try:
        cutoff=dt.datetime.fromisoformat(a.cutover.replace("Z","+00:00"))
        if cutoff.utcoffset()!=dt.timedelta(0) or cutoff>dt.datetime.now(dt.timezone.utc):
            raise ValueError("cutover must be a past UTC timestamp")
        fields=["device_id","day","interface_name","role","recovered_rx_bytes","recovered_tx_bytes"]
        values=[]
        content=a.recovered_ledger_csv.read_bytes()
        if hashlib.sha256(content).hexdigest()!=a.recovered_ledger_sha256.lower():
            raise ValueError("Recovered ledger SHA-256 mismatch")
        with io.StringIO(content.decode("utf-8"),newline="") as f:
            rows=csv.DictReader(f)
            if rows.fieldnames!=fields:
                raise ValueError("invalid CSV header")
            for r in rows:
                device=str(uuid.UUID(r["device_id"]))
                day=dt.date.fromisoformat(r["day"]).isoformat()
                name=r["interface_name"]
                role=r["role"]
                if not name or len(name)>128 or role not in ("wan","usbwan") or "\x00" in name:
                    raise ValueError("invalid recovered interface")
                def amount(v):
                    if v=="":return "NULL"
                    n=decimal.Decimal(v)
                    if not n.is_finite() or n<0 or n!=n.to_integral_value():raise ValueError("invalid byte count")
                    return str(int(n))
                quote=lambda v:"'"+v.replace("'","''")+"'"
                values.append("("+",".join([quote(device),quote(day),quote(name),quote(role),amount(r["recovered_rx_bytes"]),amount(r["recovered_tx_bytes"])])+")")
    except (ValueError,KeyError,decimal.InvalidOperation,OSError) as e:
        p.error(str(e))
    sql="BEGIN;\nSET LOCAL lock_timeout='5s';SET LOCAL statement_timeout='60s';SET LOCAL standard_conforming_strings=on;\n"
    sql+="LOCK TABLE public.bandwidth_daily,public.bandwidth_history_days IN SHARE ROW EXCLUSIVE MODE;\n"
    sql+="CREATE TEMP TABLE migration_cutover ON COMMIT DROP AS SELECT '"+cutoff.isoformat()+"'::timestamptz AS cutoff;\n"
    sql+="CREATE TEMP TABLE recovered_daily_at_cutover(device_id uuid,day date,interface_name text,role text,recovered_rx_bytes numeric,recovered_tx_bytes numeric,PRIMARY KEY(device_id,day,interface_name,role)) ON COMMIT DROP;\n"
    if values:sql+="INSERT INTO recovered_daily_at_cutover VALUES "+",".join(values)+";\n"
    sql+=(Path(__file__).resolve().parent/"import-bandwidth-history.sql").read_text()
    sql+="\n"+("COMMIT;" if a.apply else "ROLLBACK;")+"\n"
    subprocess.run(["psql","-X","-w","-v","ON_ERROR_STOP=1","-f","-"],input=sql,text=True,check=True)
    print("Import committed." if a.apply else "Preview rolled back.")

if __name__=="__main__":main()
