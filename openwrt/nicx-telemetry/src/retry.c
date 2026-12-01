#include "retry.h"
#include "clock.h"
static uint64_t due(uint64_t now,uint32_t sec){
    uint64_t add=(uint64_t)sec*1000;
    return now>=NV_WIRE_TIME_MAX||add>NV_WIRE_TIME_MAX-now?NV_WIRE_TIME_MAX:now+add;
}
void nv_retry_reset(struct nv_retry *r,uint64_t now,bool success){
    if(r)*r=(struct nv_retry){.base=5,.due_ms=due(now,success?5:0)};
}
void nv_retry_failure(struct nv_retry *r,uint64_t now,enum nv_retry_kind kind,uint32_t retry_after,uint32_t random){
    if(!r)return;
    uint32_t base=r->base>=5&&r->base<=NV_HTTP_RETRY_MAX?r->base:5;
    if(kind==NV_RETRY_QUOTA&&base<60)base=60;
    if(kind==NV_RETRY_AUTH||kind==NV_RETRY_PERMANENT)base=NV_HTTP_RETRY_MAX;
    uint32_t delay=base+random%(base/4+1);
    if(delay>NV_HTTP_RETRY_MAX)delay=NV_HTTP_RETRY_MAX;
    if(retry_after>NV_HTTP_RETRY_MAX)retry_after=NV_HTTP_RETRY_MAX;
    if(delay<retry_after)delay=retry_after;
    r->due_ms=due(now,delay);
    r->base=base>NV_HTTP_RETRY_MAX/2?NV_HTTP_RETRY_MAX:base*2;
    if(kind==NV_RETRY_AUTH)r->paused=true;
}
