#ifndef NICX_ADGUARD_H
#define NICX_ADGUARD_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
enum nv_adguard_status {NV_AG_DISABLED,NV_AG_INVALID_CONFIG,NV_AG_QUERY_FAILED,NV_AG_INVALID_RESPONSE,NV_AG_OBSERVED,NV_AG_AUTH_REQUIRED};
enum nv_ag_log_state {NV_AG_LOG_UNREPORTED,NV_AG_LOG_UNKNOWN,NV_AG_LOG_ENABLED,NV_AG_LOG_DISABLED};
#define NV_AG_SAMPLE_LIMIT 16u
enum nv_ag_sample_status {NV_AG_SAMPLE_UNREPORTED,NV_AG_SAMPLE_UNAVAILABLE,NV_AG_SAMPLE_OBSERVED};
struct nv_ag_sample {
    enum nv_ag_sample_status status;
    uint32_t records,response[6],cache_known,cache_hits,latency_known;
    double average_ms;
};
struct nv_adguard {enum nv_adguard_status status;uint64_t source_ms,queries,blocked;bool average_valid;double average_ms;uint8_t protection_present;uint64_t protection[3];enum nv_ag_log_state query_log;struct nv_ag_sample sample;};
bool nv_adguard_parse(const char *body,size_t len,struct nv_adguard *out);
bool nv_adguard_capture_extended(bool enabled,bool extended,unsigned port,const char *address,const char *credentials,struct nv_adguard *out);
bool nv_adguard_capture(bool enabled,unsigned port,const char *address,const char *credentials,struct nv_adguard *out);
#endif
