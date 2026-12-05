#ifndef NICX_SERVICES_H
#define NICX_SERVICES_H
#include "core.h"
#include "adguard.h"
#define NV_SERVICE_FLAGS 12u
#define NV_SERVICE_CAKE_AUTORATE 11u
#define NV_AUTORATE_CONFIG_LIMIT 4096u
enum nv_autorate_status {NV_AUTORATE_UNREPORTED,NV_AUTORATE_UNAVAILABLE,NV_AUTORATE_UNSUPPORTED,NV_AUTORATE_OBSERVED};
#define NV_AUTORATE_TAIL_LIMIT 8192u
enum nv_autorate_log_status {NV_AL_UNREPORTED,NV_AL_UNAVAILABLE,NV_AL_NO_RECORD,NV_AL_STALE,NV_AL_OBSERVED};
struct nv_autorate_log {
    enum nv_autorate_log_status status;
    uint32_t age_s,achieved[2],shaper[2],delay_count[2];
    int32_t delta_us[2];
};
struct nv_autorate_changes {enum nv_autorate_log_status status;uint32_t count,age_s,last_rate_kbps;};
void nv_autorate_log_parse(const char *data,size_t len,bool partial_start,uint64_t now_s,struct nv_autorate_log *out,struct nv_autorate_changes *changes);
void nv_autorate_log_capture(struct nv_autorate_log *out,struct nv_autorate_changes *changes);
struct nv_autorate_config {enum nv_autorate_status status;uint32_t rate[2][3];};
bool nv_autorate_parse(const char *data,size_t len,struct nv_autorate_config *out);
void nv_autorate_capture(struct nv_autorate_config *out);
enum nv_service_flag {NV_SERVICE_MISSING,NV_SERVICE_UNKNOWN,NV_SERVICE_STOPPED,NV_SERVICE_RUNNING};
enum nv_firewall_check {NV_NFT_UNAVAILABLE,NV_NFT_PRESENT,NV_NFT_UNKNOWN,NV_NFT_ABSENT};
enum nv_adblock_check {NV_ADBLOCK_UNAVAILABLE,NV_ADBLOCK_SUCCESS,NV_ADBLOCK_STOPPED,NV_ADBLOCK_FAILED,NV_ADBLOCK_TRANSITION};
struct nv_services {
    uint64_t source_ms,completed_ms;
    struct nv_adguard dns;
    struct nv_autorate_config autorate;
    struct nv_autorate_log autorate_log;
    struct nv_autorate_changes autorate_changes;
    enum nv_service_flag flag[NV_SERVICE_FLAGS];
    enum nv_firewall_check firewall;
    enum nv_adblock_check adblock;
    bool query_ok;
};
const char *nv_service_name(unsigned i);
enum nv_adblock_check nv_adblock_state(const char *s);
enum nv_firewall_check nv_nft_table_status(void);
bool nv_capture_services(const char *socket,int initfd,struct nv_services *out);
#endif
