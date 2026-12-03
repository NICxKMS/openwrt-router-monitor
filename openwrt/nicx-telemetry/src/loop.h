#ifndef NICX_LOOP_H
#define NICX_LOOP_H
#include "runtime.h"
#include <libubox/uloop.h>

enum nv_start_result { NV_START_ASYNC, NV_START_PUBLISHED, NV_START_FAILED, NV_START_FATAL };
struct nv_loop;
struct nv_loop_ops {
    /* Return PUBLISHED only after observation publication, not capture.
     * ASYNC requires exactly one later completion for this token. */
    enum nv_start_result (*start)(void *arg,const struct nv_job *job);
    /* Start bounded cancellation. Completion must arrive after cleanup;
     * failure to reap within grace stops the loop, preserving uncertainty. */
    bool (*cancel)(void *arg,const struct nv_job *job);
    /* Seal requests are durable generations. May leave pending on
     * backpressure; do not spin. Called before new captures at a boundary. */
    bool (*publish)(void *arg,uint32_t pending);
    /* Sample local safety before reserving any new work. */
    bool (*prepare)(void *arg,uint64_t now);
    bool (*pressure)(void *arg);
    bool (*emergency)(void *arg);
    bool (*slow_busy)(void *arg);
};
struct nv_inflight {struct nv_job job;uint64_t deadline,started;bool cancelling;};
struct nv_attempt_health {uint64_t finished_ms,lag_ms,duration_ms;bool known,published;};
struct nv_loop {
    struct uloop_fd timer;
    struct nv_runtime *runtime;
    struct nv_loop_ops ops;
    void *arg;
    struct nv_inflight active[NV_PERIODIC_COUNT];
    struct nv_attempt_health attempt[NV_PERIODIC_COUNT];
    uint64_t next_at;
    uint32_t timeout_ms,grace_ms;
    bool running,failed,in_tick,kicked;
};
/* uloop_init() is owned by the caller. One loop per runtime. */
bool nv_loop_init(struct nv_loop *l,struct nv_runtime *r,const struct nv_loop_ops *ops,
    void *arg,uint32_t timeout_ms,uint32_t grace_ms);
void nv_loop_destroy(struct nv_loop *l);
bool nv_loop_shed_optional(struct nv_loop *l,uint64_t now);
bool nv_loop_kick(struct nv_loop *l);
/* Validate a reaped token before publishing its result. Late cancellation
 * stops the loop while leaving its durable active reservation intact. */
bool nv_loop_can_complete(struct nv_loop *l,const struct nv_job *job);
bool nv_loop_complete(struct nv_loop *l,const struct nv_job *job,bool published);
bool nv_loop_reload(struct nv_loop *l,const struct nv_policy p[NV_PERIODIC_COUNT]);
void nv_loop_stop(struct nv_loop *l);
#endif
