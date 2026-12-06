#!/usr/bin/env python3
"""Isolated fixed-path inventory and structural wire fixture."""
import gzip
from pathlib import Path
import subprocess
import sys
import tempfile
with tempfile.TemporaryDirectory(prefix='nicx-inventory-',dir='/dev/shm') as d:
    root=Path(d)
    def put(path,data):
        p=root/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data)
    put('usr/lib/nicx-telemetry/version',b'2.0.0-fixture\n')
    put('tmp/sysinfo/model',b'JIDU 6111\n')
    put('proc/sys/kernel/osrelease',b'6.18.65\n')
    put('etc/openwrt_release',b"DISTRIB_RELEASE='SNAPSHOT'\nDISTRIB_REVISION='r1'\nDISTRIB_REVISION='r2'\nDISTRIB_TARGET='qualcommax/be'\nDISTRIB_DESCRIPTION='password private'\n")
    put('rom/etc/jidu6111-build',b'source_commit=0123456789abcdef0123456789abcdef01234567\nbuild_id=not-a-build-id\n')
    put('sys/firmware/devicetree/base/soc@0/wifi@c000000/status',b'okay\0')
    flags=gzip.compress(b'CONFIG_PROC_PAGE_MONITOR=y\nCONFIG_PSI=y\nCONFIG_CPU_FREQ_STAT=y\nCONFIG_TASKSTATS=y\nCONFIG_SCHEDSTATS=y\nCONFIG_IRQ_TIME_ACCOUNTING=y\n# CONFIG_MEMCG is not set\nCONFIG_SLUB_DEBUG=y\nCONFIG_SLUB_DEBUG=n\nCONFIG_MEM_ALLOC_PROFILING=y\nCONFIG_TASK_DELAY_ACCT=y\nCONFIG_UNKNOWN=hidden\n')
    put('proc/config.gz',flags)
    put('proc/config.positive.gz',gzip.compress(b'CONFIG_PROC_PAGE_MONITOR=y\nCONFIG_PSI=y\nCONFIG_SLUB_DEBUG=y\nCONFIG_CPU_FREQ_STAT=y\nCONFIG_TASKSTATS=y\nCONFIG_SCHEDSTATS=y\nCONFIG_IRQ_TIME_ACCOUNTING=y\nCONFIG_MEM_ALLOC_PROFILING=y\nCONFIG_NET_FLOW_LIMIT=y\n'))
    put('rom/etc/jidu6111-build.positive',b'source_commit=0123456789abcdef0123456789abcdef01234567\nbuild_id=0123456789abcdef0123456789abcdef\n')

    put('proc/config.bad.gz',flags[:-6])
    put('proc/config.large.gz',gzip.compress(b'CONFIG_PSI=y\n'+b'x'*524288))
    put('proc/self/smaps_rollup',b'Pss: 42 kB\n')
    put('proc/pressure/cpu',b'some avg10=0.10 avg60=0.20 avg300=0.30 total=45\n')
    put('proc/slabinfo',b'slabinfo\n')
    put('proc/sys/vm/mem_profiling',b'0\n')
    put('proc/sys/kernel/task_delayacct',b'1\n')
    (root/'spool').mkdir(mode=0o700)
    (root/'spool-positive').mkdir(mode=0o700)
    subprocess.run([*sys.argv[1:],d],check=True,timeout=20)
