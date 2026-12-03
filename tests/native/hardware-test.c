#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static struct nv_hardware old,h;
static void emit(const struct nv_hardware *p,size_t cap){
    char out[16385];size_t n;
    struct nv_meta m={.seq=1,.revision=1,.source_ms=h.source_ms};
    assert(nv_wire_hardware(&m,&h,p,out,cap,&n));assert(fwrite(out,1,n,stdout)==n&&putchar('\n')!=EOF);
}
int main(void){
    const char irq1[]=" CPU0 CPU3\n 97: 9007199254740993 100 GIC ce1\n 101: 2 3 GIC DP_EXT_IRQ_0\n 102: 0 0 GIC unrelated\n 103: invalid 0 GIC edma0\n";
    const char irq2[]=" CPU3 CPU0\n 97: 105 9007199254741003 GIC ce1\n 101: 2 5 GIC DP_EXT_IRQ_0\n 102: 0 0 GIC unrelated\n";
    assert(nv_irq_parse(irq1,sizeof irq1-1,&old.irq)&&old.irq.count==2&&old.irq.invalid==1);
    assert(nv_irq_parse(irq2,sizeof irq2-1,&h.irq)&&h.irq.count==2&&h.irq.ids[0]==3);
    assert(!nv_irq_action("ce1+private")&&!nv_irq_action("ath11k-secret:192.0.2.1"));
    const char shared[]=" CPU0 CPU1\n 97: 1 2 GIC other, ath11k_pci\n";
    struct nv_irq_capture shared_irq;assert(nv_irq_parse(shared,sizeof shared-1,&shared_irq)&&!shared_irq.count);
    const char invalid[]=" CPU0 CPU0\n 97: 0 0 GIC ce1\n";
    struct nv_irq_capture tmp;
    assert(!nv_irq_parse(invalid,sizeof invalid-1,&tmp));
    const char conntrack[]="entries insert_failed drop invalid\n00000000 ffffffff 00000001 00000002\n00000000 ffffffff 00000003 00000004\n";
    assert(nv_ct_events_parse(conntrack,sizeof conntrack-1,&h.ct)&&h.ct.complete&&h.ct.rows==2);
    assert(h.ct.count[0].value==8589934590ULL&&h.ct.count[1].value==4);
    const char soft[]=" CPU0 CPU3\nNET_RX: 9007199254740993 1\nNET_TX: 0 1\n";
    assert(nv_softirq_parse(soft,sizeof soft-1,h.softirq));
    assert(h.softirq[3].value==9007199254740994ULL);
    old.source_ms=1000;h.source_ms=2000;h.steering_ok=true;h.steering_seen=2;h.steering_count=1;
    h.steering[0]=(struct nv_steer_row){.name="eth0",.queue="rx-0",.mask="f"};
    memcpy(h.irq.row[0].affinity,"0-3",4);memcpy(h.irq.row[0].effective,"0",2);
    h.freq_count=1;h.freq[0].id=0;h.freq[0].value[0]=(struct nv_value){true,1800000};
    emit(NULL,16385);emit(&old,16385);emit(&old,800);
    const char incomplete[]="entries drop\n00000000 00000001\n00000000 broken\n";
    assert(nv_ct_events_parse(incomplete,sizeof incomplete-1,&h.ct)&&!h.ct.complete&&!h.ct.count[1].present);
    memset(&h,0,sizeof h);h.source_ms=3000;emit(&old,16385);
    assert(!nv_steer_mask("f<script>",129,false));
    return 0;
}
