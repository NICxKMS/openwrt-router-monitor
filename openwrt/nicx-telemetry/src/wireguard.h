#ifndef NICX_WIREGUARD_H
#define NICX_WIREGUARD_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
enum nv_wg_status { NV_WG_UNAVAILABLE,NV_WG_FAILED,NV_WG_OBSERVED };
struct nv_wg {
    enum nv_wg_status status;
    unsigned peers,ever,recent;
    bool time_valid;
    uint64_t youngest;
};
/* Input is only wg show IFACE latest-handshakes, never dump or endpoints. */
bool nv_wg_parse(const char *data,size_t len,uint64_t now,struct nv_wg *out);
void nv_wg_capture(const char *device,const char *proof,const char *boot,struct nv_wg *out);
#endif
