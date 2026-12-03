#include "schedule.h"

#define ROW(c,n,s,p,mi,ma,pt,b,pr) {c,#n,s,p,mi,ma,pt,b,NV_##pr}
const struct nv_definition nv_registry[NV_STREAM_COUNT] = {
    ROW(1,cpu,10,60,5,300,12,4096,CORE),
    ROW(2,memory,10,60,5,300,12,1024,CORE),
    ROW(3,traffic,10,60,5,300,12,4096,ACCOUNTING),
    ROW(4,pressure,30,60,15,900,12,8192,CORE),
    ROW(5,temperature,30,60,10,900,12,2048,NORMAL),
    ROW(6,connectivity,30,60,15,900,12,4096,CORE),
    ROW(7,wifi,30,120,30,900,8,12288,NORMAL),
    ROW(8,sqm,15,60,15,900,12,4096,NORMAL),
    ROW(9,cake_tins,60,120,60,900,8,8192,NORMAL),
    ROW(10,process_cpu,30,60,30,1800,8,4096,NORMAL),
    ROW(11,process_memory,120,120,60,1800,4,16384,OPTIONAL),
    ROW(12,conntrack,30,60,15,900,12,2048,NORMAL),
    ROW(13,routing,60,120,60,900,8,4096,NORMAL),
    ROW(14,services,60,120,60,1800,8,4096,NORMAL),
    ROW(15,hardware,300,300,120,3600,4,12288,OPTIONAL),
    ROW(16,filesystem,300,300,60,3600,4,2048,OPTIONAL),
    ROW(17,agent_health,60,120,30,900,8,4096,CORE),
    ROW(18,structural,0,1800,0,0,8,16384,NORMAL),
    ROW(19,logs,0,60,0,0,100,2048,NORMAL),
    ROW(20,critical,0,15,0,0,16,2048,CRITICAL),
    ROW(21,diagnostics,0,0,0,0,2,16384,OPTIONAL)
};
#undef ROW

const struct nv_definition *nv_stream(unsigned code) {
    if (code==0 || code>NV_STREAM_COUNT || nv_registry[code-1].code!=code) return NULL;
    return &nv_registry[code-1];
}
struct nv_policy nv_default(unsigned code) {
    const struct nv_definition *d=nv_stream(code);
    return d && code<=NV_PERIODIC_COUNT ?
        (struct nv_policy){true,NV_INTERVAL,d->publish_s,d->sample_s,0} :
        (struct nv_policy){0};
}
bool nv_validate(unsigned code,const struct nv_policy *p) {
    const struct nv_definition *d=nv_stream(code);
    if (!d || code>NV_PERIODIC_COUNT || !p || p->publish_s<15 || p->publish_s>3600) return false;
    if (p->mode==NV_INTERVAL)
        return p->sample_s>=d->min_s && p->sample_s<=d->max_s && p->points==0;
    if (p->mode==NV_COUNT)
        return p->sample_s==0 && p->points>=1 && p->points<=720 &&
            p->publish_s>=p->points*d->min_s && p->publish_s<=p->points*d->max_s;
    return false;
}
static uint64_t span(const struct nv_policy *p) { return (uint64_t)p->publish_s*1000; }
static uint64_t step(const struct nv_policy *p) { return (uint64_t)p->sample_s*1000; }
/* All arithmetic is bounded by validation: maximum span 3,600,000,
 * max count 720, minimum spacing 5000 ms. No products approach UINT64_MAX. */
static uint64_t ordinal_at(const struct nv_policy *p,uint64_t t) {
    if (p->mode==NV_INTERVAL) return t/step(p);
    uint64_t w=t/span(p), phase=t%span(p);
    uint64_t lo=0,hi=p->points;
    while (lo+1<hi) {
        uint64_t mid=(lo+hi)/2;
        if (mid*span(p)/p->points<=phase) lo=mid; else hi=mid;
    }
    return w*p->points+lo;
}
static uint64_t slot_at(const struct nv_policy *p,uint64_t n) {
    uint64_t value;
    if (p->mode==NV_INTERVAL) {
        if (n>NV_MAX_TIME/step(p)) return NV_NONE;
        return n*step(p);
    }
    uint64_t w=n/p->points;
    if (w>NV_MAX_TIME/span(p)) return NV_NONE;
    value=w*span(p)+(n%p->points)*span(p)/p->points;
    return value<=NV_MAX_TIME?value:NV_NONE;
}
static uint64_t first_at_or_after(const struct nv_policy *p,uint64_t t) {
    return t?ordinal_at(p,t-1)+1:0;
}
bool nv_init(struct nv_schedule *s,unsigned code,const struct nv_policy *p,uint64_t now) {
    if (!s || now>NV_MAX_TIME || !nv_validate(code,p)) return false;
    *s=(struct nv_schedule){.code=code,.policy=*p,
        .next_ordinal=first_at_or_after(p,now),
        .last_publication_window=now/span(p),.last_now=now,.last_attempt=NV_NONE};
    return true;
}
bool nv_update(struct nv_schedule *s,const struct nv_policy *p,uint64_t now) {
    if (!s || now>NV_MAX_TIME || now<s->last_now || !nv_validate(s->code,p)) return false;
    struct nv_schedule next=*s;
    next.policy=*p;
    next.next_ordinal=s->last_attempt==now?ordinal_at(p,now)+1:first_at_or_after(p,now);
    next.last_publication_window=now/span(p);
    next.last_now=now;
    *s=next;
    return true;
}
bool nv_tick(struct nv_schedule *s,uint64_t now,bool busy,struct nv_tick *out) {
    if (!s || !out || now>NV_MAX_TIME || now<s->last_now || !nv_validate(s->code,&s->policy)) return false;
    *out=(struct nv_tick){.collect_at=NV_NONE,.publication_at=NV_NONE};
    s->last_now=now;
    if (!s->policy.enabled) return true;
    uint64_t last=ordinal_at(&s->policy,now);
    uint64_t due=last>=s->next_ordinal?last-s->next_ordinal+1:0;
    if (due) {
        s->next_ordinal=last+1;
        // A busy tick consumes its due slots; nv_closed is the distinct
        // slow-lane operation that leaves the current slot eligible.
        s->last_attempt=now;
        if (!busy) out->collect_at=slot_at(&s->policy,last);
        out->skipped=due-(busy?0:1);
    }
    uint64_t w=now/span(&s->policy);
    out->elapsed_publication_windows=w-s->last_publication_window;
    if (out->elapsed_publication_windows) out->publication_at=w*span(&s->policy);
    s->last_publication_window=w;
    return true;
}
bool nv_closed(struct nv_schedule *s,uint64_t now,uint64_t *skipped) {
    if (!s || !skipped || now>NV_MAX_TIME || now<s->last_now || !nv_validate(s->code,&s->policy)) return false;
    *skipped=0;
    s->last_now=now;
    if (!s->policy.enabled) return true;
    uint64_t last=ordinal_at(&s->policy,now);
    if (last>s->next_ordinal) {
        *skipped=last-s->next_ordinal;
        s->next_ordinal=last;
    }
    return true;
}
uint64_t nv_next_deadline(const struct nv_schedule *s) {
    if (!s || !nv_validate(s->code,&s->policy) || !s->policy.enabled) return NV_NONE;
    uint64_t collect=slot_at(&s->policy,s->next_ordinal);
    uint64_t p=span(&s->policy);
    uint64_t publish=s->last_publication_window>=NV_MAX_TIME/p?NV_NONE:(s->last_publication_window+1)*p;
    return collect<publish?collect:publish;
}


/* At a new daemon session, attempt the current open slot without
 * counting earlier uptime as loss. The planned slot is not source time. */
bool nv_init_open(struct nv_schedule *s,unsigned code,const struct nv_policy *p,uint64_t now) {
    if(!nv_init(s,code,p,now))return false;
    s->next_ordinal=ordinal_at(p,now);
    return true;
}
static bool policy_equal(const struct nv_policy *a,const struct nv_policy *b) {
    return a->enabled==b->enabled&&a->mode==b->mode&&a->sample_s==b->sample_s&&
        a->publish_s==b->publish_s&&a->points==b->points;
}
/* Plan reload without mutating the active set. A caller must journal
 * retired policy losses/publication and the new revision before replacing
 * the schedules. Unchanged policies retain all accounting cursors. */
bool nv_plan_reload(const struct nv_schedule current[NV_PERIODIC_COUNT],
    const struct nv_policy policies[NV_PERIODIC_COUNT],uint64_t now,
    struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_retired retired[NV_PERIODIC_COUNT]) {
    if(!current||!policies||!next||!retired||now>NV_MAX_TIME)return false;
    struct nv_schedule scratch[NV_PERIODIC_COUNT];
    struct nv_retired gaps[NV_PERIODIC_COUNT]={0};
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        const struct nv_schedule *s=&current[i];
        if(s->code!=i+1||now<s->last_now||!nv_validate(s->code,&s->policy)||
           !nv_validate(s->code,&policies[i]))return false;
        scratch[i]=*s;
        gaps[i].publication_at=NV_NONE;
        if(policy_equal(&s->policy,&policies[i]))continue;
        gaps[i].changed=true;
        if(s->policy.enabled){
            // Half-open activation boundary: old slots strictly before
            // now belong to the old policy. Old publication at now is due.
            uint64_t through=first_at_or_after(&s->policy,now);
            if(through>s->next_ordinal)gaps[i].skipped=through-s->next_ordinal;
            uint64_t w=now/span(&s->policy);
            gaps[i].publication_windows=w-s->last_publication_window;
            if(gaps[i].publication_windows)gaps[i].publication_at=w*span(&s->policy);
        }
        if(!nv_update(&scratch[i],&policies[i],now))return false;
    }
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        next[i]=scratch[i];retired[i]=gaps[i];
    }
    return true;
}

bool nv_due(const struct nv_schedule *s,uint64_t now) {
    return s&&now>=s->last_now&&now<=NV_MAX_TIME&&s->policy.enabled&&
        nv_validate(s->code,&s->policy)&&ordinal_at(&s->policy,now)>=s->next_ordinal;
}
bool nv_publish(struct nv_schedule *s,uint64_t now,struct nv_tick *out) {
    if(!s||!out||now<s->last_now||now>NV_MAX_TIME||!nv_validate(s->code,&s->policy))return false;
    s->last_now=now;
    out->elapsed_publication_windows=0;out->publication_at=NV_NONE;
    if(!s->policy.enabled)return true;
    uint64_t w=now/span(&s->policy);
    out->elapsed_publication_windows=w-s->last_publication_window;
    if(out->elapsed_publication_windows)out->publication_at=w*span(&s->policy);
    s->last_publication_window=w;
    return true;
}
bool nv_last_slot_recent(const struct nv_schedule *s,uint64_t now) {
    if(!s||now>NV_MAX_TIME||!nv_validate(s->code,&s->policy)||
       s->last_attempt==NV_NONE||s->last_attempt>now)return false;
    // A changed policy still has a real last attempt; re-evaluate
    // its phase under the current schedule, never invent a new sample.
    uint64_t previous=ordinal_at(&s->policy,s->last_attempt);
    return ordinal_at(&s->policy,now)-previous<2;
}
uint64_t nv_next_future_deadline(const struct nv_schedule *s,uint64_t now) {
    if(!s||now>NV_MAX_TIME||!nv_validate(s->code,&s->policy)||!s->policy.enabled)return NV_NONE;
    uint64_t n=ordinal_at(&s->policy,now)+1;
    if(n<s->next_ordinal)n=s->next_ordinal;
    uint64_t collect=slot_at(&s->policy,n),p=span(&s->policy);
    uint64_t w=now/p;
    uint64_t publication=w>=NV_MAX_TIME/p?NV_NONE:(w+1)*p;
    return collect<publication?collect:publication;
}
