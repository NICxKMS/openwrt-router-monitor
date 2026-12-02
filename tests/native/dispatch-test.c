#include "dispatch.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

int main(void) {
    struct nv_schedule s[NV_PERIODIC_COUNT],next[NV_PERIODIC_COUNT];
    struct nv_dispatch d;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_policy p=nv_default(i+1);
        assert(nv_init_open(&s[i],i+1,&p,5500));
    }
    assert(nv_plan_dispatch(s,5500,false,false,next,&d));
    assert(d.slow_code==4&&d.stream[0].collect_at==0&&d.stream[2].collect_at==0);
    assert(d.stream[3].collect_at==0&&d.stream[5].collect_at==NV_NONE);
    assert(d.next_at==10000);
    memcpy(s,next,sizeof s);
    // Busy slow collector: never attempt another, and don't consume its
    // open slot. Fast accounting and publication remain independent.
    assert(nv_plan_dispatch_external(s,61000,0,true,false,next,&d));
    assert(d.slow_code==0&&d.stream[2].collect_at==60000&&d.stream[2].skipped==5);
    assert(d.stream[5].collect_at==NV_NONE&&d.stream[5].skipped==2);
    assert(d.stream[5].publication_at==60000&&d.stream[5].elapsed_publication_windows==1);
    assert(d.next_at>61000);
    memcpy(s,next,sizeof s);
    // Child completion at the same actual instant permits one oldest
    // unattempted family to run without a burst of overdue slots.
    assert(nv_plan_dispatch(s,61000,false,false,next,&d));
    assert(d.slow_code==6&&d.stream[5].collect_at==60000&&d.stream[5].skipped==0);
    assert(d.stream[5].publication_at==NV_NONE);
    memcpy(s,next,sizeof s);
    unsigned seen=0;
    for(unsigned i=0;i<11;i++){
        assert(nv_plan_dispatch(s,61000,false,false,next,&d));
        if(d.slow_code){assert(d.slow_code!=4&&d.slow_code!=6);++seen;}
        memcpy(s,next,sizeof s);
    }
    // Pressure was not active; all initially eligible slow families
    // received at most one attempt each.
    assert(seen==11);
    // Optional streams can defer one planned slot under pressure while
    // keeping its eventual skipped accounting. Only process memory on.
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_policy p=nv_default(i+1);p.enabled=i==10;
        assert(nv_init_open(&s[i],i+1,&p,0));
    }
    assert(nv_plan_dispatch(s,0,false,true,next,&d)&&d.slow_code==11);
    memcpy(s,next,sizeof s);
    assert(nv_plan_dispatch(s,120000,false,true,next,&d)&&d.slow_code==0&&d.next_at==240000);
    memcpy(s,next,sizeof s);
    assert(nv_plan_dispatch(s,240000,false,true,next,&d)&&d.slow_code==11&&d.stream[10].skipped==1);
    memcpy(s,next,sizeof s);
    struct nv_schedule before[NV_PERIODIC_COUNT];struct nv_dispatch prior=d;
    memcpy(before,next,sizeof before);
    assert(!nv_plan_dispatch(s,239999,false,false,next,&d));
    assert(!memcmp(before,next,sizeof before)&&!memcmp(&prior,&d,sizeof d));
    // Emergency leaves core/accounting work eligible and accounts
    // withheld optional slots only after they actually close.
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_policy p=nv_default(i+1);p.enabled=i==0||i==2||i==3||i==10;
        assert(nv_init_open(&s[i],i+1,&p,0));
    }
    assert(nv_plan_dispatch_guard(s,0,0,false,true,true,next,&d));
    assert(d.slow_code==4&&d.stream[0].collect_at==0&&d.stream[2].collect_at==0&&d.stream[10].collect_at==NV_NONE);
    memcpy(s,next,sizeof s);
    assert(nv_plan_dispatch_guard(s,120000,0,false,true,true,next,&d));
    assert(d.slow_code==4&&d.stream[10].skipped==1&&d.stream[10].collect_at==NV_NONE&&d.stream[2].collect_at==120000);
    memcpy(s,next,sizeof s);
    assert(nv_plan_dispatch_guard(s,120000,0,false,false,false,next,&d));
    assert(d.slow_code==11&&d.stream[10].collect_at==120000&&!d.stream[10].skipped);
    puts("PASS fast/slow fairness, busy/pressure retention, independent publication and no-spin deadlines");
    return 0;
}
