#ifndef NICX_RETRY_H
#define NICX_RETRY_H
#include "http-protocol.h"
enum nv_retry_kind { NV_RETRY_TRANSIENT,NV_RETRY_QUOTA,NV_RETRY_PERMANENT,NV_RETRY_AUTH };
struct nv_retry {uint32_t base;uint64_t due_ms;bool paused;};
void nv_retry_reset(struct nv_retry *r,uint64_t now,bool success);
void nv_retry_failure(struct nv_retry *r,uint64_t now,enum nv_retry_kind kind,uint32_t retry_after,uint32_t random);
#endif
