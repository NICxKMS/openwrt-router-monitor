#ifndef NICX_LOG_READER_H
#define NICX_LOG_READER_H
#include "event.h"
#include <libubox/uloop.h>
#define NV_LOG_MASK ((1u<<18)|(1u<<19))
struct nv_log_reader {
    struct uloop_process process;
    struct uloop_fd io;
    struct nv_log_buffer buffer;
    struct nv_log_event partial;
    size_t used;
    uint64_t flush_at,retry_at,ready_deadline;
    char epoch[37];
    bool active,enabled,failed,ready;
    unsigned threshold;
};
/* Called by daemon's own timer; no per-record config process. Consent
 * must be checked by owner before enabling and again before flush. */
void nv_log_reader_init(struct nv_log_reader *r);
bool nv_log_reader_tick(struct nv_log_reader *r,struct nv_spool *q,uint64_t revision,uint64_t now,bool allowed,unsigned threshold,const char *helper,const char *bus);
void nv_log_reader_stop(struct nv_log_reader *r);
#endif
