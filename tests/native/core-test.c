#include "core.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#define PARSE(f,s,...) f(s,sizeof(s)-1,__VA_ARGS__)
static void cpu(void){
    const char a[]="cpu 9007199254740993 3 100 200 50 5 6 0 20 1\ncpu0 9007199254740993 3 100 200 50 5 6 0 20 1\nctxt 18446744073709551615\nintr 9007199254740999 0 1\n";
    const char b[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\nctxt 18446744073709551615\n";
    const char topology[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu1 1 2 3 4 5 6 7 8 0 0\n";
    struct nv_cpu_snapshot old,now;struct nv_cpu_measurement m;
    assert(PARSE(nv_cpu_parse,a,10000,&old));
    assert(old.scheduler_present[0]&&old.scheduler[0]==UINT64_MAX);
    assert(PARSE(nv_cpu_parse,b,20000,&now));
    assert(nv_cpu_measure(NULL,&old,&m)&&!m.interval_valid&&!m.aggregate.valid);
    assert(nv_cpu_measure(&old,&now,&m)&&m.interval_valid&&m.aggregate.valid);
    assert(m.start_ms==10000&&m.end_ms==20000&&m.observed_cores==1&&m.reported_cores==1);
    assert(fabs(m.aggregate.busy-50.0)<1e-10); // busy 25 / total 50
    assert(fabs(m.aggregate.modes[0]-12.0)<1e-10&&fabs(m.aggregate.modes[8]-8.0)<1e-10);
    assert(PARSE(nv_cpu_parse,topology,20000,&now));
    assert(nv_cpu_measure(&old,&now,&m)&&!m.aggregate.valid&&m.cores[0].value.valid&&!m.cores[1].value.valid);
    assert(PARSE(nv_cpu_parse,b,10000,&now));
    assert(nv_cpu_measure(&old,&now,&m)&&!m.interval_valid&&!m.aggregate.valid);
    now.source_ms=20000;now.rows[0].ticks[4]=49;
    assert(nv_cpu_measure(&old,&now,&m)&&!m.aggregate.valid);
    now.rows[0].ticks[4]=55;now.rows[0].ticks[8]=31;
    assert(nv_cpu_measure(&old,&now,&m)&&!m.aggregate.valid);
    const char bad[]="cpu 1 2 3 4 5 6 7 8 9 18446744073709551616\n";
    assert(!PARSE(nv_cpu_parse,bad,1,&now));
    const char dup[]="cpu 1 2 3 4 5 6 7 8 9 10\ncpu 1 2 3 4 5 6 7 8 9 10\n";
    assert(!PARSE(nv_cpu_parse,dup,1,&now));
    const char partial[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\nctxt invalid\nintr 100 0 1\nintr 101 0 2\nintr 102 0 3\nsoftirq 18446744073709551616\nprocs_running 0\nprocs_blocked 2\n";
    assert(PARSE(nv_cpu_parse,partial,20000,&now));
    assert(!now.scheduler_present[0]&&!now.scheduler_present[1]&&!now.scheduler_present[2]);
    assert(now.scheduler_present[3]&&now.scheduler[3]==0&&now.scheduler_present[4]&&now.scheduler[4]==2);
    assert(nv_cpu_measure(&old,&now,&m)&&m.aggregate.valid&&m.cores[0].value.valid);
    assert(fabs(m.aggregate.busy-50.0)<1e-10);
    // Malformed/duplicate cpuN rows quarantine that identity, but do not
    // poison a separately valid aggregate row or surviving sibling cores.
    const char lost_core[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu1 malformed 2 3 4 5 6 7 8 9 10\n";
    assert(PARSE(nv_cpu_parse,lost_core,20000,&now)&&now.incomplete&&now.count==2);
    // Matching row count is not proof of full topology: aggregate withheld.
    assert(nv_cpu_measure(&old,&now,&m)&&m.interval_valid&&!m.aggregate.valid);
    assert(m.reported_cores==1&&m.cores[0].id==0&&m.cores[0].value.valid);
    const char duplicate_core[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu1 1 2 3 4 5 6 7 8 9 10\ncpu1 malformed 2 3 4 5 6 7 8 9 10\ncpu1 1 2 3 4 5 6 7 8 9 10\n";
    assert(PARSE(nv_cpu_parse,duplicate_core,20000,&now)&&now.incomplete&&now.count==2);
    assert(nv_cpu_measure(&old,&now,&m)&&!m.aggregate.valid&&m.cores[0].value.valid);
    const char old_pair[]="cpu 9007199254740993 3 100 200 50 5 6 0 20 1\ncpu0 9007199254740993 3 100 200 50 5 6 0 20 1\ncpu1 9007199254740993 3 100 200 50 5 6 0 20 1\n";
    const char sibling[]="cpu 9007199254741003 4 110 220 55 6 8 1 24 1\ncpu0 malformed 2 3 4 5 6 7 8 9 10\ncpu1 9007199254741003 4 110 220 55 6 8 1 24 1\n";
    struct nv_cpu_snapshot pair;
    assert(PARSE(nv_cpu_parse,old_pair,10000,&pair));
    assert(PARSE(nv_cpu_parse,sibling,20000,&now)&&now.incomplete&&now.count==2);
    assert(nv_cpu_measure(&pair,&now,&m)&&m.interval_valid&&!m.aggregate.valid);
    assert(m.reported_cores==1&&m.cores[0].id==1&&m.cores[0].value.valid);
    const char bad_aggregate[]="cpu malformed 2 3 4 5 6 7 8 9 10\ncpu0 1 2 3 4 5 6 7 8 9 10\n";
    assert(!PARSE(nv_cpu_parse,bad_aggregate,20000,&now));
    const char orphan[]="cpu0 1 2 3 4 5 6 7 8 9 10\n";
    assert(!PARSE(nv_cpu_parse,orphan,20000,&now));
    // After a corrupted sample, a single later complete source still lacks
    // a trustworthy total interval; the following complete interval recovers.
    const char damaged[]="cpu 20 0 0 20 0 0 0 0 0 0\ncpu0 10 0 0 10 0 0 0 0 0 0\ncpu1 broken 0 0 10 0 0 0 0 0 0\n";
    const char repaired[]="cpu 40 0 0 40 0 0 0 0 0 0\ncpu0 20 0 0 20 0 0 0 0 0 0\ncpu1 20 0 0 20 0 0 0 0 0 0\n";
    const char recovered[]="cpu 50 0 0 50 0 0 0 0 0 0\ncpu0 25 0 0 25 0 0 0 0 0 0\ncpu1 25 0 0 25 0 0 0 0 0 0\n";
    struct nv_cpu_snapshot first,second,third;
    assert(PARSE(nv_cpu_parse,damaged,20000,&first)&&first.incomplete);
    assert(PARSE(nv_cpu_parse,repaired,30000,&second)&&!second.incomplete);
    assert(PARSE(nv_cpu_parse,recovered,40000,&third)&&!third.incomplete);
    assert(nv_cpu_measure(&first,&second,&m)&&m.interval_valid&&!m.aggregate.valid);
    assert(m.reported_cores==2&&m.cores[0].value.valid&&!m.cores[1].value.valid);
    assert(nv_cpu_measure(&second,&third,&m)&&m.aggregate.valid&&fabs(m.aggregate.busy-50.0)<1e-10);

}
static void memory(void){
    const char good[]="MemTotal: 444272 kB\nMemAvailable: 144192 kB\nMemFree: 0 kB\nSlab: 46240 kB\nHugePages_Total: 0\n";
    struct nv_memory m;
    assert(PARSE(nv_memory_parse,good,&m)&&m.present[NV_MEM_TOTAL]&&m.value[NV_MEM_TOTAL]==444272);
    assert(m.present[NV_MEM_FREE]&&!m.value[NV_MEM_FREE]&&!m.present[NV_MEM_CACHED]);
    const char contradiction[]="MemTotal: 100 kB\nMemAvailable: 101 kB\n";
    assert(PARSE(nv_memory_parse,contradiction,&m)&&m.present[NV_MEM_TOTAL]&&!m.present[NV_MEM_AVAILABLE]);
    const char missing[]="MemAvailable: 100 kB\n";
    assert(PARSE(nv_memory_parse,missing,&m)&&!m.present[NV_MEM_TOTAL]&&!m.present[NV_MEM_AVAILABLE]);
    const char bad[]="MemTotal: 100 MB\n";
    assert(!PARSE(nv_memory_parse,bad,&m));
    const char dup[]="MemTotal: 100 kB\nMemTotal: 200 kB\n";
    assert(!PARSE(nv_memory_parse,dup,&m));
    const char partial[]="MemTotal: 100 kB\nMemAvailable: 20 kB\nCached: 5 MB\nMemFree: 0 kB\nSlab: 8 kB\nSReclaimable: 1 kB\nSReclaimable: 2 kB\nSReclaimable: 3 kB\nSUnreclaim: 18446744073709551616 kB\n";
    assert(PARSE(nv_memory_parse,partial,&m));
    assert(m.present[NV_MEM_TOTAL]&&m.value[NV_MEM_TOTAL]==100);
    assert(m.present[NV_MEM_AVAILABLE]&&m.value[NV_MEM_AVAILABLE]==20);
    assert(m.present[NV_MEM_FREE]&&m.value[NV_MEM_FREE]==0);
    assert(m.present[NV_MEM_SLAB]&&m.value[NV_MEM_SLAB]==8);
    assert(!m.present[NV_MEM_CACHED]&&!m.present[NV_MEM_RECLAIMABLE]&&!m.present[NV_MEM_UNRECLAIMABLE]);
    const char partial_total[]="MemTotal: 100 MB\nMemAvailable: 20 kB\nCached: 0 kB\n";
    assert(PARSE(nv_memory_parse,partial_total,&m));
    assert(!m.present[NV_MEM_TOTAL]&&!m.present[NV_MEM_AVAILABLE]);
    assert(m.present[NV_MEM_CACHED]&&m.value[NV_MEM_CACHED]==0);
    double v;
    assert(PARSE(nv_temperature_parse,"-100000\n",&v)&&v==-100);
    assert(PARSE(nv_temperature_parse,"200000\n",&v)&&v==200);
    assert(!PARSE(nv_temperature_parse,"200001\n",&v));
    assert(!PARSE(nv_temperature_parse,"10\n20\n",&v));
    assert(PARSE(nv_load1_parse,"0.37 1.00 2.00 1/50 1\n",&v)&&fabs(v-0.37)<1e-10);
    assert(!PARSE(nv_load1_parse,"nan 0 0\n",&v));
}
static void traffic(void){
    uint64_t exact;
    assert(PARSE(nv_decimal_u64,"18446744073709551615",&exact)&&exact==UINT64_MAX);
    assert(!PARSE(nv_decimal_u64,"18446744073709551616",&exact));
    assert(!PARSE(nv_decimal_u64,"01",&exact));
    assert(!PARSE(nv_decimal_u64,"-1",&exact));
    struct nv_links a={.source_ms=10000,.count=2,.discovery_complete=true,
      .rows={{.role=NV_WAN,.name="eth0",.ifindex=1,.rx=UINT64_C(9007199254740993),.tx=100,.carrier_known=true,.carrier_changes=1},
      {.role=NV_USBWAN,.name="usb0",.ifindex=2,.rx=1,.tx=10}}};
    struct nv_links b=a;b.source_ms=20000;b.rows[0].rx+=7;b.rows[0].tx+=5;b.rows[1].rx+=11;b.rows[1].tx+=1;
    struct nv_traffic t;
    assert(nv_traffic_measure(NULL,&a,&t)&&!t.combined_valid&&!t.interval_valid);
    assert(nv_traffic_measure(&a,&b,&t)&&t.combined_valid&&t.interval_valid&&t.rx==18&&t.tx==6);
    assert(t.rows[0].rx==7&&t.rows[1].rx==11&&t.start_ms==10000);
    b.count=1;assert(nv_traffic_measure(&a,&b,&t)&&!t.combined_valid&&t.rows[0].valid&&t.interval_valid);
    b.count=2;b.rows[1].ifindex=3;assert(nv_traffic_measure(&a,&b,&t)&&!t.combined_valid&&t.rows[0].valid&&!t.rows[1].valid);
    b.rows[1].ifindex=2;b.discovery_complete=false;
    assert(nv_traffic_measure(&a,&b,&t)&&!t.combined_valid&&t.rows[0].valid&&t.rows[1].valid);
    b.discovery_complete=true;b.rows[0].carrier_changes++;
    assert(nv_traffic_measure(&a,&b,&t)&&!t.combined_valid&&!t.rows[0].valid&&t.rows[1].valid);
    b.rows[0].carrier_changes--;b.rows[0].rx=1;
    assert(nv_traffic_measure(&a,&b,&t)&&!t.combined_valid&&!t.rows[0].valid);
    b=a;b.source_ms=3610001;
    assert(nv_traffic_measure(&a,&b,&t)&&!t.interval_valid);
    b=a;b.source_ms=20000;b.rows[1].ifindex=1;
    assert(!nv_traffic_measure(&a,&b,&t));
    // Valid individual 64-bit intervals can overflow the combined sum.
    a.rows[0].rx=0;a.rows[1].rx=0;b=a;b.source_ms=20000;b.rows[0].rx=UINT64_MAX;b.rows[1].rx=1;
    assert(nv_traffic_measure(&a,&b,&t)&&!t.combined_valid&&t.rows[0].valid&&t.rows[0].rx==UINT64_MAX&&t.rows[1].valid);
}
int main(void){cpu();memory();traffic();puts("PASS native CPU/guest/topology, memory/null, temperature, exact traffic/reset/overflow parsers");return 0;}
