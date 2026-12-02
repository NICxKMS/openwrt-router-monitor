#ifndef NICX_RUNTIME_H
#define NICX_RUNTIME_H
#include "dispatch.h"

#define NV_COVERAGE_MAX UINT32_C(999999999)
#define NV_PERIODIC_MASK ((UINT32_C(1)<<NV_PERIODIC_COUNT)-1)
struct nv_job {
    unsigned code;
    uint64_t seq, revision, slot;
};
struct nv_runtime_row {
    struct nv_policy policy;
    uint64_t seq, active_revision, active_slot;
    uint64_t publication, sealed;
    uint32_t skipped, failed;
};
struct nv_runtime_state {
    uint64_t revision, watermark;
    bool session_gap;
    uint32_t uncertain;
    struct nv_runtime_row row[NV_PERIODIC_COUNT];
};
struct nv_runtime {
    int dirfd, lockfd;
    char boot[37], producer[37];
    struct nv_runtime_state state;
    struct nv_schedule schedule[NV_PERIODIC_COUNT];
};
struct nv_work {
    struct nv_dispatch dispatch;
    struct nv_job jobs[NV_PERIODIC_COUNT]; /* code zero = none */
};
/* Private tmpfs only; acquire exclusive writer lock. create=true
 * requires a new producer namespace with no previous spool or state.
 * Recovery (create=false) requires an existing valid snapshot, even
 * when a policy candidate is supplied. NULL policies retain saved config.
 * Caller must establish boot/producer identity before opening. */
bool nv_runtime_open(struct nv_runtime *r,int dirfd,const char *boot,const char *producer,
    const struct nv_policy policies[NV_PERIODIC_COUNT],uint64_t now,bool create);
void nv_runtime_close(struct nv_runtime *r);
bool nv_runtime_dispatch(struct nv_runtime *r,uint64_t now,bool pressure,struct nv_work *out);
bool nv_runtime_dispatch_guard(struct nv_runtime *r,uint64_t now,bool slow_busy,bool pressure,bool emergency,struct nv_work *out);
bool nv_runtime_dispatch_external(struct nv_runtime *r,uint64_t now,bool slow_busy,bool pressure,struct nv_work *out);
bool nv_runtime_reload(struct nv_runtime *r,const struct nv_policy policies[NV_PERIODIC_COUNT],uint64_t now);
/* Completion is allowed only for the reserved token. Mark success ONLY
 * after the immutable observation is published to the spool. A death
 * between spool publish and completion is unknown, not a counted loss. */
bool nv_runtime_complete(struct nv_runtime *r,const struct nv_job *job,bool published);
/* A seal acknowledges its captured publication generation, not a server
 * receipt; newer pending requests must survive older seal completion. */
bool nv_runtime_sealed(struct nv_runtime *r,unsigned code,uint64_t generation);
uint32_t nv_runtime_active(const struct nv_runtime *r);
uint32_t nv_runtime_pending(const struct nv_runtime *r);
#endif
