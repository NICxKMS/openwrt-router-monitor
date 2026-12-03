#include "dispatch.h"
#include <string.h>

static bool fast(unsigned code) {
    return code==1||code==2||code==3||code==5;
}
static uint64_t earlier(uint64_t a,uint64_t b){return a<b?a:b;}

static bool withheld(const struct nv_schedule *s,uint64_t now,bool pressure,bool emergency){
    return nv_stream(s->code)->priority==NV_OPTIONAL&&(emergency||(pressure&&nv_last_slot_recent(s,now)));
}
static bool dispatch(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,uint32_t active,bool slow_busy,bool pressure,bool emergency,
    struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out) {
    if(!current||!next||!out||now>NV_MAX_TIME)return false;
    struct nv_schedule work[NV_PERIODIC_COUNT];
    memcpy(work,current,sizeof work);
    struct nv_dispatch d={.next_at=NV_NONE};
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_schedule *s=&work[i];
        struct nv_tick *t=&d.stream[i];
        if(s->code!=i+1||!nv_validate(s->code,&s->policy)||now<s->last_now)return false;
        *t=(struct nv_tick){.collect_at=NV_NONE,.publication_at=NV_NONE};
        if(fast(s->code)){
            if(active&(UINT32_C(1)<<i)){
                if(!nv_closed(s,now,&t->skipped)||!nv_publish(s,now,t))return false;
            }else if(!nv_tick(s,now,false,t))return false;
            continue;
        }
        // Closed-slot accounting precedes selection. Do not consume
        // an open slow slot merely because another child is active.
        if(!nv_closed(s,now,&t->skipped)||!nv_publish(s,now,t))return false;
        if(slow_busy||!s->policy.enabled||!nv_due(s,now))continue;
        if(withheld(s,now,pressure,emergency))continue;
        // Never attempted first, then oldest actual attempt; stable
        // numeric IDs break ties without dependence on label order.
        if(!d.slow_code){d.slow_code=s->code;continue;}
        const struct nv_schedule *chosen=&work[d.slow_code-1];
        if(s->last_attempt==NV_NONE||
           (chosen->last_attempt!=NV_NONE&&s->last_attempt<chosen->last_attempt)){
            if(chosen->last_attempt!=NV_NONE)d.slow_code=s->code;
        }
    }
    if(d.slow_code){
        unsigned i=d.slow_code-1;
        struct nv_tick t;
        if(!nv_tick(&work[i],now,false,&t))return false;
        d.stream[i].collect_at=t.collect_at;
        d.stream[i].skipped+=t.skipped;
        // Publication already advanced by nv_publish().
        if(t.collect_at==NV_NONE)return false;
    }
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_schedule *s=&work[i];
        if(!s->policy.enabled)continue;
        // Completion of a slow child must trigger a separate dispatch.
        // While busy, sleep until the next slot/window instead of spinning
        // on the retained open slot. With no child, an eligible open
        // slot is immediate only when no job is already being launched.
        bool blocked=(active&(UINT32_C(1)<<i))||(!fast(s->code)&&(slow_busy||d.slow_code||
            withheld(s,now,pressure,emergency)));
        uint64_t when=blocked?nv_next_future_deadline(s,now):nv_next_deadline(s);
        d.next_at=earlier(d.next_at,when);
    }
    memcpy(next,work,sizeof work);
    *out=d;
    return true;
}

bool nv_plan_dispatch(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,bool slow_busy,bool pressure,struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out){
    return dispatch(current,now,0,slow_busy,pressure,false,next,out);
}
bool nv_plan_dispatch_active(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,uint32_t active,bool pressure,struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out){
    return nv_plan_dispatch_external(current,now,active,false,pressure,next,out);
}
bool nv_plan_dispatch_external(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,uint32_t active,bool slow_busy,bool pressure,struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out){
    return nv_plan_dispatch_guard(current,now,active,slow_busy,pressure,false,next,out);
}
bool nv_plan_dispatch_guard(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,uint32_t active,bool slow_busy,bool pressure,bool emergency,struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out){
    const uint32_t fast_mask=(1u<<0)|(1u<<1)|(1u<<2)|(1u<<4);
    if(active&~((1u<<NV_PERIODIC_COUNT)-1))return false;
    return dispatch(current,now,active,slow_busy||(active&~fast_mask)!=0,pressure,emergency,next,out);
}
