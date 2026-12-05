#ifndef NICX_CONFIG_H
#define NICX_CONFIG_H
#include "schedule.h"
#include "core.h"
#include "credential.h"
#include "connectivity.h"

/* Read a bounded committed UCI snapshot only. No delta files or writes.
 * On failure the output is unchanged. */
int nv_load_policies(const char *dir, struct nv_policy out[NV_PERIODIC_COUNT]);
/* Unknown on absent/malformed committed firewall config. No writes. */
bool nv_load_offload(const char *dir,struct nv_offload *out);
struct nv_local_settings {
    bool enabled,protocol_v2,adaptive_sampling;
    uint32_t private_allowed;
    unsigned log_severity,adguard_port;
    char adguard_address[16];
    bool adguard_enabled,autorate_enabled,adguard_details_enabled;
    struct nv_probe_config probes;
    struct nv_uplink_config uplinks;
    char origin[NV_ORIGIN_BYTES],device[37];
};
struct nv_configuration {
    struct nv_local_settings local;
    struct nv_policy policies[NV_PERIODIC_COUNT];
};
/* One committed UCI read for settings + policies; separate lightweight
 * settings read at private send/authorization boundaries. */
bool nv_load_configuration(const char *dir,struct nv_configuration *out);
bool nv_load_settings(const char *dir,struct nv_local_settings *out);
#endif
