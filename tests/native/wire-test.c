#include "core-wire.h"
#include "schedule.h"
#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

static void emit(const char *s,size_t n){assert(n==strlen(s));puts(s);}
static const char boot[]="12345678-1234-4123-8123-123456789abc";
static const char proof[]="12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 10000 1800000000\n";
int main(void){
    char out[4097];size_t len;
    const char a[]="cpu 9007199254740993 3 100 200 50 5 6 0 20 1\ncpu0 9007199254740993 3 100 200 50 5 6 0 20 1\nctxt 18446744073709551615\n";
    const char b[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\nctxt 18446744073709551615\n";
    struct nv_cpu_snapshot old,now;
    struct nv_cpu_measurement m;
    struct nv_clock first,last;
    assert(nv_clock_evaluate(proof,proof,boot,10000,10000,10000,1800000000,&first));
    assert(nv_clock_evaluate(proof,proof,boot,20000,20000,20000,1800000010,&last));
    assert(nv_cpu_parse(a,sizeof a-1,10000,&old)&&nv_cpu_parse(b,sizeof b-1,20000,&now));
    assert(nv_cpu_measure(&old,&now,&m));
    struct nv_meta meta={1,1,20000,&last};
    assert(nv_wire_cpu(&meta,&now,&m,true,0.37,out,sizeof out,&len));emit(out,len);
    assert(nv_cpu_measure(NULL,&now,&m));meta.seq++;
    assert(nv_wire_cpu(&meta,&now,&m,true,0.37,out,sizeof out,&len));emit(out,len);
    // Detail budget fallback retains primary typed measurements.
    assert(nv_cpu_measure(&old,&now,&m));meta.seq++;
    assert(nv_wire_cpu(&meta,&now,&m,true,0.37,out,350,&len));emit(out,len);
    struct nv_memory mem;
    const char memory[]="MemTotal: 444272 kB\nMemAvailable: 144192 kB\nMemFree: 0 kB\n";
    assert(nv_memory_parse(memory,sizeof memory-1,&mem));meta.seq++;
    assert(nv_wire_memory(&meta,&mem,out,sizeof out,&len));emit(out,len);
    meta.seq++;mem.present[NV_MEM_AVAILABLE]=false;
    assert(nv_wire_memory(&meta,&mem,out,sizeof out,&len));emit(out,len);
    meta.seq++;assert(nv_wire_temperature(&meta,true,-4.125,out,sizeof out,&len));emit(out,len);
    meta.seq++;assert(nv_wire_temperature(&meta,false,0,out,sizeof out,&len));emit(out,len);
    struct nv_links before={.source_ms=10000,.count=2,.discovery_complete=true,
      .rows={{.role=NV_WAN,.name="eth0",.ifindex=1,.rx=0,.tx=100},
      {.role=NV_USBWAN,.name="usb0",.ifindex=2,.rx=1,.tx=10}}};
    struct nv_links after=before;after.source_ms=20000;after.rows[0].rx=9007199254740993ULL;after.rows[0].tx+=5;after.rows[1].rx+=11;after.rows[1].tx+=1;
    struct nv_traffic traffic;
    assert(nv_traffic_measure(&before,&after,&traffic));meta.seq++;
    assert(nv_wire_traffic(&meta,&after,&traffic,&first,out,sizeof out,&len));emit(out,len);
    meta.seq++;after.count=1;
    assert(nv_traffic_measure(&before,&after,&traffic));
    assert(nv_wire_traffic(&meta,&after,&traffic,&first,out,sizeof out,&len));emit(out,len);
    meta.seq++;meta.clock=NULL;
    assert(nv_wire_traffic(&meta,&after,&traffic,&first,out,sizeof out,&len));emit(out,len);
    meta.seq++;assert(nv_traffic_measure(NULL,&after,&traffic));
    assert(nv_wire_traffic(&meta,&after,&traffic,NULL,out,sizeof out,&len));emit(out,len);
    meta.seq++;assert(nv_traffic_measure(&before,&after,&traffic));
    traffic.combined_valid=true;traffic.rx=1;traffic.tx=1;
    assert(!nv_wire_traffic(&meta,&after,&traffic,NULL,out,sizeof out,&len));
    // LAN-only traffic retains measured optional detail but no billing interval.
    before.count=1;before.rows[0].role=NV_LAN;
    after=before;after.source_ms=20000;after.rows[0].rx=5;after.rows[0].tx+=8;
    meta.seq++;
    assert(nv_traffic_measure(&before,&after,&traffic)&&traffic.sample_interval_valid&&!traffic.interval_valid);
    assert(nv_wire_traffic(&meta,&after,&traffic,NULL,out,sizeof out,&len));emit(out,len);
    // Address-like interface names never leave the device, while the
    // role's exact byte counters remain available for billing.
    before.rows[0].role=NV_WAN;memcpy(before.rows[0].name,"x.1.2.3.4",10);
    after=before;after.source_ms=20000;after.rows[0].rx=5;after.rows[0].tx+=8;
    meta.seq++;
    assert(nv_traffic_measure(&before,&after,&traffic)&&traffic.combined_valid);
    assert(nv_wire_traffic(&meta,&after,&traffic,NULL,out,sizeof out,&len));emit(out,len);
    assert(!strstr(out,"x.1.2.3.4"));
    // Token-shaped optional interface names are omitted, not the counters.
    strcpy(before.rows[0].name,"eyJx.a.b");strcpy(after.rows[0].name,"eyJx.a.b");
    meta.seq++;assert(nv_traffic_measure(&before,&after,&traffic));
    assert(nv_wire_traffic(&meta,&after,&traffic,NULL,out,sizeof out,&len));emit(out,len);
    assert(!strstr(out,"eyJx.a.b"));
    strcpy(before.rows[0].name,"wan-eyJx.a.b");strcpy(after.rows[0].name,"wan-eyJx.a.b");
    meta.seq++;assert(nv_traffic_measure(&before,&after,&traffic));
    assert(nv_wire_traffic(&meta,&after,&traffic,NULL,out,sizeof out,&len));emit(out,len);
    assert(!strstr(out,"wan-eyJx.a.b"));
    strcpy(before.rows[0].name,"eth0");strcpy(after.rows[0].name,"eth0");
    meta.seq++;assert(nv_traffic_measure(&before,&after,&traffic));
    assert(nv_wire_traffic(&meta,&after,&traffic,NULL,out,sizeof out,&len));emit(out,len);

    struct nv_conntrack ct={.count_valid=true,.max_valid=true,.count=0,.max=65536,.offload={NV_ON,NV_UNKNOWN}};
    meta.seq++;assert(nv_wire_conntrack(&meta,&ct,out,sizeof out,&len));emit(out,len);
    ct.max_valid=false;meta.seq++;assert(nv_wire_conntrack(&meta,&ct,out,sizeof out,&len));emit(out,len);
    ct.count_valid=false;meta.seq++;assert(nv_wire_conntrack(&meta,&ct,out,sizeof out,&len));emit(out,len);
    struct nv_filesystems fs={0};
    assert(nv_volume_from_blocks(100,30,20,4096,&fs.overlay));
    assert(nv_volume_from_blocks(50,50,50,1024,&fs.tmp));
    meta.seq++;assert(nv_wire_filesystems(&meta,&fs,out,sizeof out,&len));emit(out,len);
    fs.overlay.valid=false;meta.seq++;assert(nv_wire_filesystems(&meta,&fs,out,sizeof out,&len));emit(out,len);
    fs.tmp.valid=false;meta.seq++;assert(nv_wire_filesystems(&meta,&fs,out,sizeof out,&len));emit(out,len);
    // Source-shaped malformed optional field, duplicate field and genuine
    // zero must survive the actual parser-to-wire path distinctly.
    const char partial_mem[]="MemTotal: 100 kB\nMemAvailable: 20 kB\nMemFree: 0 kB\nCached: 4 MB\nSlab: 8 kB\nSReclaimable: 1 kB\nSReclaimable: 2 kB\n";
    assert(nv_memory_parse(partial_mem,sizeof partial_mem-1,&mem));meta.seq++;
    assert(nv_wire_memory(&meta,&mem,out,sizeof out,&len));emit(out,len);
    const char partial_total[]="MemTotal: 100 MB\nMemAvailable: 20 kB\nCached: 0 kB\n";
    assert(nv_memory_parse(partial_total,sizeof partial_total-1,&mem));meta.seq++;
    assert(nv_wire_memory(&meta,&mem,out,sizeof out,&len));emit(out,len);
    const char partial_cpu[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\nctxt invalid\nintr 100 0 1\nintr 101 0 2\nprocs_running 0\nprocs_blocked 2\n";
    assert(nv_cpu_parse(partial_cpu,sizeof partial_cpu-1,20000,&now));
    assert(nv_cpu_measure(&old,&now,&m));meta.seq++;
    assert(nv_wire_cpu(&meta,&now,&m,true,0.37,out,sizeof out,&len));emit(out,len);
    // All optional scheduler counters are independently evidenced after
    // malformed/duplicate source tests. No counter is defaulted to zero.
    const char full_sched[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\nctxt 18446744073709551615\nintr 9007199254740999 0 1\nsoftirq 0\nprocs_running 0\nprocs_blocked 2\nprocesses 7\n";
    assert(nv_cpu_parse(full_sched,sizeof full_sched-1,20000,&now));
    assert(nv_cpu_measure(&old,&now,&m));meta.seq++;
    assert(nv_wire_cpu(&meta,&now,&m,true,0.37,out,sizeof out,&len));emit(out,len);
    // Positive independent reclaimable/unreclaimable fields: not inferred
    // from total or slab, and an observed zero is still a reading.
    const char reclaimable_mem[]="MemTotal: 100 kB\nMemAvailable: 20 kB\nMemFree: 0 kB\nCached: 6 kB\nSlab: 8 kB\nSReclaimable: 4 kB\nSUnreclaim: 0 kB\n";
    assert(nv_memory_parse(reclaimable_mem,sizeof reclaimable_mem-1,&mem));meta.seq++;
    assert(nv_wire_memory(&meta,&mem,out,sizeof out,&len));emit(out,len);
    // Read-only firewall offload settings are independent: the hardware
    // setting may be on, off or unknown regardless of the count gauge.
    struct nv_conntrack offload={.count_valid=true,.max_valid=true,.count=0,.max=65536,.offload={NV_ON,NV_OFF}};
    meta.seq++;assert(nv_wire_conntrack(&meta,&offload,out,sizeof out,&len));emit(out,len);
    offload.offload.hardware=NV_ON;
    meta.seq++;assert(nv_wire_conntrack(&meta,&offload,out,sizeof out,&len));emit(out,len);
    const char partial_core[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu1 malformed 2 3 4 5 6 7 8 9 10\n";
    assert(nv_cpu_parse(partial_core,sizeof partial_core-1,20000,&now)&&now.incomplete);
    assert(nv_cpu_measure(&old,&now,&m)&&!m.aggregate.valid&&m.cores[0].value.valid);
    meta.seq++;assert(nv_wire_cpu(&meta,&now,&m,true,0.37,out,sizeof out,&len));emit(out,len);
    // Preserve primary gauges while the optional memory breakdown does
    // not fit: a normal full result is NOT evidence that a small result
    // contains every measurement.
    bool memory_budget=false;
    for(size_t cap=140;cap<=350;cap++){
        if(nv_wire_memory(&meta,&mem,out,cap,&len)&&strstr(out,"detail_omitted")){
            meta.seq++;memory_budget=true;emit(out,len);break;
        }
    }
    assert(memory_budget);
    // Ordinary WAN traffic likewise preserves the exact primary counters
    // when source-shaped interface breakdown hits the byte budget.
    struct nv_links src_before={.source_ms=10000,.count=1,.discovery_complete=true,
      .rows={{.role=NV_WAN,.name="eth0",.ifindex=1,.rx=1,.tx=2}}};
    struct nv_links src_after=src_before;src_after.source_ms=20000;
    src_after.rows[0].rx=11;src_after.rows[0].tx=22;
    struct nv_traffic budget_traffic;
    assert(nv_traffic_measure(&src_before,&src_after,&budget_traffic)&&budget_traffic.combined_valid);
    bool traffic_budget=false;
    for(size_t cap=160;cap<=600;cap++){
        if(nv_wire_traffic(&meta,&src_after,&budget_traffic,NULL,out,cap,&len)&&strstr(out,"detail_omitted")){
            meta.seq++;traffic_budget=true;emit(out,len);break;
        }
    }
    assert(traffic_budget);
    assert(!nv_wire_temperature(&meta,true,42,out,10,&len));
    return 0;
}
