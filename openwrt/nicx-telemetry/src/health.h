#ifndef NICX_HEALTH_H
#define NICX_HEALTH_H
#include "core-wire.h"
#include "runtime.h"
#include "spool.h"

struct nv_reader_health {bool known,uncertain;uint32_t dropped;char epoch[37];};
struct nv_health {
    uint32_t coverage[NV_STREAM_COUNT][NV_LOSS_REASONS];
    uint32_t local_loss,skipped,rejected,uncertain;
    uint64_t queue_kb,queue_oldest_age_ms;
    size_t queue_record_count;
    bool queue_age_known;
    bool session_gap,adaptive;
    struct nv_reader_health reader;
};
/* Combine disjoint scheduler and spool ledgers exactly once. */
bool nv_health_snapshot(const struct nv_runtime *r,const struct nv_spool *q,bool adaptive,uint64_t source_ms,
    struct nv_health *out);
bool nv_wire_health(const struct nv_meta *meta,const struct nv_health *h,const char *session,
    char *out,size_t cap,size_t *len);
#endif
