#ifndef NICX_DISPATCH_H
#define NICX_DISPATCH_H
#include "schedule.h"

struct nv_dispatch {
    struct nv_tick stream[NV_PERIODIC_COUNT];
    unsigned slow_code;  /* zero means no new slow collector */
    uint64_t next_at;    /* absolute boot time; NV_NONE if no deadline */
};
/* Plan a complete scheduling decision without mutating the caller's
 * active set. The sole writer must record attempts/loss before applying
 * next. A busy slow lane retains current open slots, accounts closed
 * slots, and never queues another child. Independent publications
 * are still due while the slow collector is busy. */
bool nv_plan_dispatch(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,bool slow_busy,bool pressure,
    struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out);
bool nv_plan_dispatch_active(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,uint32_t active,bool pressure,
    struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out);
/* A separately supervised diagnostic holds the same slow lane. */
bool nv_plan_dispatch_external(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,uint32_t active,bool slow_busy,bool pressure,
    struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out);
bool nv_plan_dispatch_guard(const struct nv_schedule current[NV_PERIODIC_COUNT],
    uint64_t now,uint32_t active,bool slow_busy,bool pressure,bool emergency,
    struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_dispatch *out);
#endif
