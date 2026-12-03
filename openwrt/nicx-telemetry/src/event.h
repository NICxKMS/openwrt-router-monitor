#ifndef NICX_EVENT_H
#define NICX_EVENT_H
#include "spool.h"
#define NV_LOG_GROUPS 12u
#define NV_LOG_MESSAGE 1024u
#define NV_LOG_SERVICE 64u
#define NV_LOG_FILTERED_RECORD 8u
#define NV_LOG_READY_RECORD 9u
/* Fixed private child-to-parent record. Only sanitized ASCII, never raw logs. */
struct nv_log_event {
    uint32_t id,severity;
    char service[NV_LOG_SERVICE+1],message[NV_LOG_MESSAGE+1];
};
enum nv_log_parse { NV_LOG_INVALID,NV_LOG_FILTERED,NV_LOG_SAFE };
enum nv_log_parse nv_log_parse_event(uint32_t id,unsigned priority,bool kernel,const char *message,size_t len,struct nv_log_event *out);
bool nv_log_event_valid(const struct nv_log_event *e);
struct nv_log_group {
    struct nv_log_event event;
    uint32_t count;
    uint64_t source;
};
struct nv_log_buffer {
    struct nv_log_group rows[NV_LOG_GROUPS];
    unsigned count,seen,low_seen;
    uint32_t dropped;
    bool uncertain,have_id;
    uint32_t last_id;
};
bool nv_log_observe_id(struct nv_log_buffer *b,uint32_t id);
void nv_log_add(struct nv_log_buffer *b,const struct nv_log_event *e,uint64_t now,unsigned threshold);
void nv_log_discard(struct nv_log_buffer *b);
bool nv_log_flush(struct nv_log_buffer *b,struct nv_spool *q,uint64_t revision,uint64_t now);
#endif
