#ifndef NICX_DRIVER_H
#define NICX_DRIVER_H
#include "loop.h"
#include "child.h"
#include "health.h"
#include "readers.h"
#include "governor.h"
#include "connectivity.h"
#include "hardware.h"
#include "wifi.h"
#include "process-memory.h"

#define NV_CORE_MASK ((1u<<NV_PERIODIC_COUNT)-1u)
/* Borrowed fixed read-only descriptors and trusted local configuration.
 * helper is a native executable; no remote-controlled executable/argv. */
struct nv_driver_sources {
    int proc,zone,netfilter,overlay,tmp;
    const char *clock_proof,*helper,*ubus_socket,*net_class,*proc_path,*credentials;
    struct nv_offload offload;
    bool adaptive_sampling,adguard_enabled,autorate_enabled,adguard_details_enabled;
    unsigned adguard_port;
    char adguard_address[16];
    struct nv_probe_config probes;
    struct nv_uplink_config uplinks;
    bool (*pressure_enter)(void *arg);
    void *pressure_arg;
};
struct nv_driver {
    struct nv_runtime *r;
    struct nv_spool *q;
    struct nv_loop loop;
    struct nv_child traffic_child,slow_child;
    struct nv_driver_sources src;
    struct nv_cpu_snapshot cpu;
    struct nv_links traffic;
    struct nv_clock traffic_clock;
    struct nv_pressure pressure;
    struct nv_tasks tasks;
    struct nv_hardware hardware;
    struct nv_wifi wifi;
    struct nv_cgroups cgroups;
    bool have_cgroups;
    bool external_slow_busy;
    bool have_wifi;
    bool have_hardware;
    bool have_tasks;
    bool have_cpu,have_traffic,have_clock,have_pressure;
    struct nv_governor governor;
    struct nv_cpu_snapshot guard_cpu;
    bool guard_cpu_valid;
    struct nv_reader_health reader;
    char session[37];
    uint32_t traffic_publish,slow_publish;
    char wire[16385];
};
/* Refuse unsupported enabled streams instead of silently dropping them.
 * This core driver is not yet the complete production daemon. */
bool nv_driver_policies_supported(const struct nv_policy p[NV_PERIODIC_COUNT]);
bool nv_driver_init(struct nv_driver *d,struct nv_runtime *r,struct nv_spool *q,
    const struct nv_driver_sources *sources);
bool nv_driver_guard(struct nv_driver *d,uint64_t now);
bool nv_driver_reload(struct nv_driver *d,const struct nv_policy p[NV_PERIODIC_COUNT],struct nv_offload offload);
bool nv_driver_set_uplinks(struct nv_driver *d,const struct nv_uplink_config *config);
/* Caller can invoke for heartbeat/send pacing; leaves an existing body
 * unchanged. Does not send network requests. */
bool nv_driver_seal(struct nv_driver *d,bool heartbeat,unsigned limit);
bool nv_driver_destroy(struct nv_driver *d);
#endif
