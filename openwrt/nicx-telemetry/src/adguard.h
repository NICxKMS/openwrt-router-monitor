#ifndef NICX_ADGUARD_H
#define NICX_ADGUARD_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
enum nv_adguard_status {NV_AG_DISABLED,NV_AG_INVALID_CONFIG,NV_AG_QUERY_FAILED,NV_AG_INVALID_RESPONSE,NV_AG_OBSERVED,NV_AG_AUTH_REQUIRED};
struct nv_adguard {enum nv_adguard_status status;uint64_t source_ms,queries,blocked;bool average_valid;double average_ms;};
bool nv_adguard_parse(const char *body,size_t len,struct nv_adguard *out);
bool nv_adguard_capture(bool enabled,unsigned port,const char *address,const char *credentials,struct nv_adguard *out);
#endif
