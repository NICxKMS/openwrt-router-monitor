#include "pressure.h"
#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

#define PARSE(fn,text,...) fn(text,sizeof(text)-1,__VA_ARGS__)
static void emit(struct nv_pressure *p,const struct nv_pressure *old,size_t cap){
    struct nv_meta meta={1,1,p->source_ms,NULL};
    char out[8193];size_t len;
    assert(nv_wire_pressure(&meta,p,old,out,cap,&len)&&len==strlen(out));
    puts(out);
}
int main(void){
    struct nv_pressure a={.source_ms=10000},b={.source_ms=20000};
    assert(PARSE(nv_pressure_vm,"pgfault 9007199254740980\npgmajfault 8\npswpin 20\npswpout 0\noom_kill 1\npgscan_direct 5\npgscan_direct 6\nignored 55\n",&a));
    assert(a.vm[1].present&&a.vm[1].value==9007199254740980ULL&&!a.vm[7].present);
    assert(PARSE(nv_pressure_vm,"pgfault 9007199254740990\npgmajfault 11\npswpin 1\npswpout 0\noom_kill 1\n",&b));
    assert(PARSE(nv_pressure_mem,"Slab: 200 kB\nSReclaimable: 80 kB\nSUnreclaim: 120 kB\nSwapTotal: 1000 kB\nSwapFree: 900 kB\n",&a));
    assert(PARSE(nv_pressure_mem,"Slab: 200 kB\nSReclaimable: 70 kB\nSUnreclaim: 130 kB\nSwapTotal: 1000 kB\nSwapFree: 0 kB\n",&b));
    const char psi1[]="some avg10=1.20 avg60=0.50 avg300=0.30 total=1000000\nfull avg10=0.12 avg60=0.10 avg300=0.01 total=500000\n";
    const char psi2[]="some avg10=2.20 avg60=1.50 avg300=0.30 total=2000000\nfull avg10=0.12 avg60=0.10 avg300=0.01 total=900000\n";
    assert(nv_pressure_psi(0,psi1,sizeof psi1-1,&a)&&nv_pressure_psi(0,psi2,sizeof psi2-1,&b));
    assert(nv_pressure_psi(1,psi1,sizeof psi1-1,&a)&&nv_pressure_psi(1,psi2,sizeof psi2-1,&b));
    assert(!b.psi[3].total.present);
    const char mm[]="200000 100000 150000 0 200000 5 1 2 3\n",io[]="0 1 2 3\n";
    assert(nv_pressure_zram("zram0",mm,sizeof mm-1,io,sizeof io-1,&b));
    assert(!nv_pressure_zram("zram0",mm,sizeof mm-1,NULL,0,&b));
    assert(!nv_pressure_zram("../zram",mm,sizeof mm-1,NULL,0,&b));
    const char s1[]="fffffff0 0000000a 0000000a 0 0 0 0 0 0 00000010 00000002 00000004 00000002 00000001 00000003\n"
                    "00000064 0000000a 0000000a 0 0 0 0 0 0 00000010 00000002 00000004 00000000 00000001 00000003\n";
    const char s2[]="00000070 00000009 0000000b 0 0 0 0 0 0 00000012 00000002 00000004 00000000 00000001 00000003\n"
                    "00000005 0000000c 0000000c 0 0 0 0 0 0 00000011 00000002 00000005 00000002 00000001 00000004\n"
                    "bad row\n";
    assert(nv_pressure_softnet(s1,sizeof s1-1,&a)&&nv_pressure_softnet(s2,sizeof s2-1,&b));
    assert(a.core_count==2&&b.core_count==2&&b.invalid_rows==1);
    assert(PARSE(nv_pressure_softirq," CPU2 CPU0\nNET_RX: 4294967290 500\nNET_TX: 100 200\n",&a));
    assert(PARSE(nv_pressure_softirq," CPU0 CPU2\nNET_RX: 501 3\nNET_TX: 198 101\n",&b));
    assert(nv_pressure_find(&b,2)->counter[5].value==3);
    emit(&b,&a,sizeof(char[8193]));
    emit(&b,NULL,8193);
    // Force budget fallback while preserving PSI and slab.
    emit(&b,&a,1800);
    // Force the final combined-budget fallback, preserving source-shaped
    // PSI/slab while removing softnet detail rather than inventing zero.
    bool omit=false;
    char smallwire[8193];size_t smalllen;
    struct nv_meta budget_meta={.seq=6,.revision=1,.source_ms=b.source_ms};
    for(size_t cap=450;cap<=1800;cap++){
        if(nv_wire_pressure(&budget_meta,&b,&a,smallwire,cap,&smalllen)&&
           strstr(smallwire,"softnet_omitted")){
            assert(smalllen==strlen(smallwire));puts(smallwire);omit=true;break;
        }
    }
    assert(omit);
    struct nv_pressure unavailable={.source_ms=20000};
    emit(&unavailable,NULL,8193);
    // Stale softnet baseline: memory still has its own time window.
    a.source_ms=0;b.source_ms=1800001;emit(&b,&a,8193);
    // A readable softnet_stat may contain only unusable CPU rows. This is
    // NOT zero network traffic and does not mean the kernel source vanished:
    // independent invalid-row coverage survives an unavailable envelope.
    struct nv_pressure all_bad={.source_ms=20000};
    const char malformed[]="bad cpu source row\n";
    assert(nv_pressure_softnet(malformed,sizeof malformed-1,&all_bad));
    assert(all_bad.softnet_read&&all_bad.core_count==0&&all_bad.invalid_rows==1&&all_bad.omitted_rows==0);
    emit(&all_bad,NULL,8193);
    // A mixed valid+malformed softnet source retains independently valid
    // per-CPU gauges; one rejected sibling is not a complete loss.
    struct nv_pressure partial_bad={.source_ms=20000};
    const char mixed[]="00000064 0000000a 0000000a 0 0 0 0 0 0 00000010 00000002 00000004 00000000 00000001 00000003\nbad row\n";
    assert(nv_pressure_softnet(mixed,sizeof mixed-1,&partial_bad));
    assert(partial_bad.softnet_read&&partial_bad.core_count==1&&partial_bad.invalid_rows==1&&partial_bad.core[0].counter[0].value==100);
    emit(&partial_bad,NULL,8193);
    // A real zero is independently observed, not an unavailable reading.
    struct nv_pressure zero_gauge={.source_ms=20000};
    zero_gauge.gauge[0]=(struct nv_value){true,0};
    emit(&zero_gauge,NULL,8193);
    // A VM-only counter is a valid memory observation even when every
    // slab/swap gauge and PSI source is unavailable.
    struct nv_pressure vm_only={.source_ms=20000};
    vm_only.vm[1]=(struct nv_value){true,0};
    emit(&vm_only,NULL,8193);
    return 0;
}
