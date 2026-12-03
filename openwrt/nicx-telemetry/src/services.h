#ifndef NICX_SERVICES_H
#define NICX_SERVICES_H
#include "core.h"
#include "adguard.h"
#define NV_SERVICE_FLAGS 11u
enum nv_service_flag {NV_SERVICE_MISSING,NV_SERVICE_UNKNOWN,NV_SERVICE_STOPPED,NV_SERVICE_RUNNING};
enum nv_firewall_check {NV_NFT_UNAVAILABLE,NV_NFT_PRESENT,NV_NFT_UNKNOWN,NV_NFT_ABSENT};
enum nv_adblock_check {NV_ADBLOCK_UNAVAILABLE,NV_ADBLOCK_SUCCESS,NV_ADBLOCK_STOPPED,NV_ADBLOCK_FAILED,NV_ADBLOCK_TRANSITION};
struct nv_services {
    uint64_t source_ms,completed_ms;
    struct nv_adguard dns;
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
