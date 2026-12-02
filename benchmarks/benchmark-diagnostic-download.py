#!/usr/bin/env python3
"""Estimate uncompressed UTF-8 JSON response sizes for list-only and expanded diagnostics."""
import argparse
import json
from pathlib import Path

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('sample',type=Path)
args=parser.parse_args()
sample=json.loads(args.sample.read_text(encoding="utf-8"))
payload={'request_id':'11111111-1111-4111-8111-111111111111','kind':'fixture','snapshot':sample['detail']}
rows=[dict(id=f'00000000-0000-4000-8000-{i:012}',device_id='11111111-1111-4111-8111-111111111111',boot_id='22222222-2222-4222-8222-222222222222',created_at='2026-11-30T12:00:00Z',object_path=None,payload=payload) for i in range(21)]
metadata=[dict({k:v for k,v in row.items() if k!='payload'},kind=payload['kind'],request_id=payload['request_id']) for row in rows]
size=lambda value:len(json.dumps(value,separators=(',',':'),ensure_ascii=False).encode('utf-8'))
print(json.dumps({'full_list_bytes':size(rows),'metadata_list_bytes':size(metadata),'metadata_plus_one_detail_bytes':size(metadata)+size([{'id':rows[0]['id'],'payload':payload}]),'detail_payload_bytes':size(payload)}))
