#!/usr/bin/env python3
"""Host-only summary of actual-device CSV. Never generates invented measurements."""
import argparse
import csv
import io
import json
from pathlib import Path
import statistics


def optional_ints(rows, key):
    values = []
    for row in rows:
        if row.get('agent_identity')=='unknown' and key in ('agent_ticks','agent_rss_kb','agent_pss_kb'):
            continue
        value = row.get(key)
        if value is None or value == '':
            continue
        parsed = int(value)
        if parsed < 0:
            raise ValueError(f'negative {key}')
        values.append(parsed)
    return values


def analyze(path):
    text=Path(path).read_text()
    rows=list(csv.DictReader(io.StringIO('\n'.join(line for line in text.splitlines() if not line.startswith('#')))))
    if len(rows)<2:
        raise ValueError('at least two real observation rows are required')
    first,last=rows[0],rows[-1]
    elapsed=float(last['uptime_s'])-float(first['uptime_s'])
    total=int(last['cpu_total_ticks'])-int(first['cpu_total_ticks'])
    idle=int(last['cpu_idle_ticks'])-int(first['cpu_idle_ticks'])
    # Verify every adjacent interval, not just endpoints: a reboot or
    # counter discontinuity can otherwise be hidden by a longer run.
    for a,b in zip(rows,rows[1:]):
        dt=float(b['uptime_s'])-float(a['uptime_s'])
        dc=int(b['cpu_total_ticks'])-int(a['cpu_total_ticks'])
        di=int(b['cpu_idle_ticks'])-int(a['cpu_idle_ticks'])
        if dt<=0 or dc<=0 or not 0<=di<=dc:
            raise ValueError('invalid intermediate time/counter window')
    if elapsed<=0 or total<=0 or not 0<=idle<=total:
        raise ValueError('invalid time/counter window: boot/reset or corrupt CSV')
    rss=optional_ints(rows,'agent_rss_kb')
    pss=optional_ints(rows,'agent_pss_kb')
    identities=[r.get('agent_identity') for r in rows]
    ticks=optional_ints(rows,'agent_ticks')
    requested={r.get('selected_protocol') or None for r in rows}
    observed={r.get('observed_protocol') or None for r in rows}
    if len(requested)!=1 or not requested.issubset({None,'v1','v2','native'}):
        raise ValueError('mixed/invalid selected protocol')
    protocol=next(iter(requested))
    matched=protocol is None or observed=={protocol}
    tree_pct=None
    if (matched and identities[0] not in (None,'none','unknown') and len(set(identities))==1
        and len(ticks)==len(rows) and all(b>=a for a,b in zip(ticks,ticks[1:])) and ticks[-1]-ticks[0]<=total):
        tree_pct=100*(ticks[-1]-ticks[0])/total
    if protocol is not None:
        eligible=[r for r in rows if r.get('observed_protocol')==protocol and r.get('agent_identity') not in (None,'none','unknown')]
        rss=optional_ints(eligible,'agent_rss_kb');pss=optional_ints(eligible,'agent_pss_kb')
    result={'source':str(path),'observations':len(rows),'elapsed_s':elapsed,'system_busy_pct':100*(total-idle)/total,
            'mem_available_kb_median':statistics.median(int(r['mem_available_kb']) for r in rows),
            'agent_rss_kb_max':max(rss,default=None),'agent_rss_observations':len(rss),
            'agent_pss_kb_max':max(pss,default=None),'agent_pss_observations':len(pss),
            'agent_tree_cpu_pct_estimate':tree_pct,
            'queue_disk_kb_max':max(optional_ints(rows,'queue_disk_kb'),default=None),
            'queue_disk_observations':len(optional_ints(rows,'queue_disk_kb')),
            'selected_protocol':protocol,'observed_protocols':sorted(x for x in observed if x is not None),
            'selected_state_disk_kb_max':max(optional_ints(rows,'selected_state_disk_kb'),default=None),
            'total_state_disk_kb_max':max(optional_ints(rows,'total_state_disk_kb'),default=None),
            'agent_protocol_matches_entire_window':matched if protocol is not None else None,
            'uplinks':{}}
    for role in ('wan','usbwan'):
        device=first[role+'_device']
        if not device or any(row[role+'_device']!=device for row in rows):
            continue
        try:
            counters=[(int(row[role+'_rx_bytes']),int(row[role+'_tx_bytes'])) for row in rows]
        except (ValueError,TypeError):
            continue
        if any(rx<0 or tx<0 for rx,tx in counters) or any(
            next_rx<rx or next_tx<tx for (rx,tx),(next_rx,next_tx) in zip(counters,counters[1:])
        ):
            continue
        rx=counters[-1][0]-counters[0][0];tx=counters[-1][1]-counters[0][1]
        result['uplinks'][role]={'device':device,'rx_bytes_delta':rx,'tx_bytes_delta':tx,'includes_other_traffic':True}
    return result

def compare(baseline, telemetry):
    native = 'native' in (baseline['selected_protocol'], telemetry['selected_protocol'])
    comparable = not native or (
        baseline['selected_protocol'] == telemetry['selected_protocol'] == 'native'
        and baseline['observed_protocols'] == ['none']
        and telemetry['agent_protocol_matches_entire_window']
        and telemetry['agent_tree_cpu_pct_estimate'] is not None
    )
    return {'baseline':baseline,'telemetry':telemetry,
            'system_busy_delta_percentage_points':telemetry['system_busy_pct']-baseline['system_busy_pct'] if comparable else None,
            'mem_available_median_delta_kb':telemetry['mem_available_kb_median']-baseline['mem_available_kb_median'] if comparable else None,
            'native_windows_comparable':comparable if native else None,
            'caveat':'Compare matched routing/Wi-Fi workloads and thermal state. Observer overhead is included. System CPU difference is not automatically caused by telemetry. No forwarding throughput or latency benchmark is implied. Native deltas require a stopped baseline and a continuously identified running daemon.'}


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('baseline');parser.add_argument('telemetry');args=parser.parse_args()
    print(json.dumps(compare(analyze(args.baseline),analyze(args.telemetry)),indent=2))
