#ifndef NICX_SPOOL_H
#define NICX_SPOOL_H
#include "schedule.h"
#include <sys/types.h>

/* Conservative local queue slice, independent of the full-agent 2 MiB
 * acceptance gate. Physical allocation, pending copies and index
 * replacement headroom are deliberately separate from wire byte cost. */
#define NV_SPOOL_ITEMS 128
#define NV_SPOOL_BYTES (512u*1024u)
#define NV_SPOOL_RESERVE (128u*1024u)
#define NV_BATCH_BYTES 80000u
#define NV_RECEIPT_BYTES 32768u
#define NV_PRIVATE_MASK ((1u<<18)|(1u<<19)|(1u<<20))
#define NV_LOSS_MAX UINT32_C(999999999)
enum nv_loss_reason { NV_SKIPPED,NV_FAILED,NV_EVICTED,NV_PRIVACY,NV_REJECTED,NV_QUARANTINED,NV_LOSS_REASONS };
struct nv_spool_item {
    unsigned code;
    uint64_t seq,revision,source,due;
    uint32_t length,cost,check,allocated;
    bool pinned,isolated;
};

#define NV_STRUCT_KINDS 6u
#define NV_DIGEST_BYTES 32u
struct nv_struct_witness {uint64_t seq,source;unsigned char digest[NV_DIGEST_BYTES];bool accepted;};

struct nv_spool_state {
    size_t count;
    struct nv_spool_item item[NV_SPOOL_ITEMS];
    uint64_t highwater[NV_STREAM_COUNT],reserved[4];
    uint32_t loss[NV_STREAM_COUNT][NV_LOSS_REASONS];
    bool pending;
    char batch[37],last_batch[37];
    uint32_t batch_length,batch_check;
    uint64_t sent_ms;
    uint32_t withdraw_mask,isolation_limit,quarantine_streak;
    bool recover_poison,review_required;
    struct nv_struct_witness structural[NV_STRUCT_KINDS];
};
struct nv_spool {
    int dirfd,lockfd;
    size_t page;
    bool poisoned;
    char device[37],boot[37],producer[37];
    struct nv_spool_state state;
};
enum nv_spool_result { NV_SPOOL_ERROR=-1,NV_SPOOL_FULL=0,NV_SPOOL_STORED=1 };
/* Directory must already be private tmpfs. Exclusive writer; explicit
 * fresh namespace or recovery, never silently recreate missing state.
 * Recovery removes only orphan files that could not have been sent. */
bool nv_spool_open(struct nv_spool *q,int dirfd,const char *device,const char *boot,const char *producer,bool create);
void nv_spool_close(struct nv_spool *q);
/* Periodic sequence reserved by scheduler journal, event sequence by
 * nv_spool_reserve_event. Caller must serialize with shared wire contract.
 * FULL means no item admitted; caller accounts failed attempt once. */
enum nv_spool_result nv_spool_put(struct nv_spool *q,unsigned code,uint64_t seq,uint64_t revision,
    uint64_t source,uint64_t due,const char *json,size_t len);
bool nv_spool_reserve_event(struct nv_spool *q,unsigned code,uint64_t *seq);
/* Stored immutable body survives retries and restart. Never reseal while
 * pending, even on HTTP failure. Returns FULL if no due items/no heartbeat. */
enum nv_spool_result nv_spool_seal(struct nv_spool *q,const char *batch,uint64_t now,bool heartbeat,unsigned limit);
/* Caller owns returned read-only, verified tmpfs descriptor; no path or
 * writable handle crosses the private sender IPC. Close after sendmsg. */
int nv_spool_open_pending(struct nv_spool *q);
bool nv_spool_read_pending(struct nv_spool *q,char *out,size_t cap,size_t *len);
/* Apply only an authenticated server reply on a successful receipt path.
 * Unknown/malformed/partial dispositions leave pending and counters intact. */
bool nv_spool_receipt(struct nv_spool *q,const char *json,size_t len);
/* A verified server noncommit fence is required to clear pending without
 * a receipt. This does not discard any observation or count a loss. */
bool nv_spool_abandoned(struct nv_spool *q,const char *json,size_t len);
/* Exact committed queue allocation (item pages), excluding journal/body. */
size_t nv_spool_allocated(const struct nv_spool *q);
/* Privacy withdrawal is atomic for unpinned observations. A target
 * pinned in an ambiguous body requires receipt or explicit fence. */
bool nv_spool_privacy_purge(struct nv_spool *q,uint32_t mask);
/* Release old-policy tails on a durable publication request. Only
 * metadata changes; immutable pending envelope is never touched. */
bool nv_spool_release_retired(struct nv_spool *q,uint32_t mask,uint64_t revision,uint64_t now);
/* Sticky recovery intent must be recorded before issuing a fence or
 * cancelling a private upload. Only an exact receipt or server fence
 * settles it; no bare HTTP error authorizes deletion. */
bool nv_spool_withdraw(struct nv_spool *q,uint32_t mask);
uint32_t nv_spool_pinned_mask(const struct nv_spool *q);
bool nv_spool_request_recovery(struct nv_spool *q,bool poison,uint32_t withdraw);
enum nv_fence_result { NV_FENCE_INVALID,NV_FENCE_SETTLED,NV_FENCE_REVIEW };
enum nv_fence_result nv_spool_resolve_fence(struct nv_spool *q,const char *json,size_t len);
bool nv_spool_audit(struct nv_spool *q);
/* Same journal transaction ties structural content to an exact queued
 * identity. Only a stored/duplicate receipt converts it to accepted. */
bool nv_spool_structural_needed(const struct nv_spool *q,unsigned kind,const unsigned char digest[NV_DIGEST_BYTES],uint64_t now);
enum nv_spool_result nv_spool_put_structural(struct nv_spool *q,unsigned kind,const unsigned char digest[NV_DIGEST_BYTES],
    uint64_t seq,uint64_t revision,uint64_t source,const char *json,size_t len);
/* Settle one explicitly failed event reservation, exactly once. */
bool nv_spool_fail_event(struct nv_spool *q,unsigned code,uint64_t seq,enum nv_loss_reason reason);
#endif
