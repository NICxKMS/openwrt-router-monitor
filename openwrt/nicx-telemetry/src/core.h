#ifndef NICX_CORE_H
#define NICX_CORE_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define NV_CPU_MAX 65
#define NV_CPU_REPORT_MAX 16
#define NV_CPU_MODES 10
#define NV_CPU_SCHEDULER 6
#define NV_MEM_FIELDS 7
#define NV_UPLINK_MAX 4
#define NV_LINK_MAX (NV_UPLINK_MAX+1)
#define NV_SCOPE_ID_BYTES 40
#define NV_LOGICAL_IFACE_BYTES 65
#define NV_SOURCE_TIME_MAX UINT64_C(10000000000000)
#define NV_JSON_INT_MAX UINT64_C(9007199254740991)

struct nv_cpu_row { int32_t id; uint64_t ticks[NV_CPU_MODES]; };
struct nv_cpu_snapshot {
    uint64_t source_ms;
    size_t count;
    struct nv_cpu_row rows[NV_CPU_MAX];
    uint64_t scheduler[NV_CPU_SCHEDULER];
    bool scheduler_present[NV_CPU_SCHEDULER];
    bool incomplete; /* an invalid/ambiguous core row prevents aggregate comparison */
};
struct nv_cpu_delta {
    bool valid;
    double busy, modes[NV_CPU_MODES];
};
struct nv_cpu_measurement {
    bool interval_valid;
    uint64_t start_ms,end_ms;
    struct nv_cpu_delta aggregate;
    size_t observed_cores,reported_cores;
    struct { int32_t id; struct nv_cpu_delta value; } cores[NV_CPU_REPORT_MAX];
};
/* Parse bounded text; no allocation, no locale-dependent numeric parsing.
 * Source time is assigned by the actual reader after completing the read. */
bool nv_cpu_parse(const char *text,size_t len,uint64_t source_ms,struct nv_cpu_snapshot *out);
bool nv_cpu_measure(const struct nv_cpu_snapshot *previous,const struct nv_cpu_snapshot *current,
    struct nv_cpu_measurement *out);

enum nv_mem_field { NV_MEM_TOTAL,NV_MEM_AVAILABLE,NV_MEM_FREE,NV_MEM_CACHED,
    NV_MEM_SLAB,NV_MEM_RECLAIMABLE,NV_MEM_UNRECLAIMABLE };
struct nv_memory {
    uint64_t value[NV_MEM_FIELDS];
    bool present[NV_MEM_FIELDS];
};
bool nv_memory_parse(const char *text,size_t len,struct nv_memory *out);
bool nv_temperature_parse(const char *text,size_t len,double *celsius);
bool nv_load1_parse(const char *text,size_t len,double *load);
bool nv_decimal_u64(const char *text,size_t len,uint64_t *out);

/* Discovery supplies stable role/name/index/iflink/carrier identity and
 * one source timestamp for the entire sweep. Unknown optional identity
 * components are explicit. Partial discovery never makes a total exact. */
enum nv_role { NV_WAN,NV_USBWAN,NV_LAN,NV_UPLINK0,NV_UPLINK1,NV_UPLINK2,NV_UPLINK3 };
struct nv_uplink_scope {char interface[NV_LOGICAL_IFACE_BYTES],id[NV_SCOPE_ID_BYTES];};
struct nv_uplink_config {bool enabled;size_t count;struct nv_uplink_scope scopes[NV_UPLINK_MAX];};
bool nv_uplink_config_valid(const struct nv_uplink_config *c);
bool nv_uplink_config_equal(const struct nv_uplink_config *a,const struct nv_uplink_config *b);
bool nv_link_role_valid(const struct nv_uplink_config *c,enum nv_role role);
struct nv_link {
    enum nv_role role;
    char name[16];
    uint32_t ifindex,iflink;
    uint64_t carrier_changes,rx,tx;
    bool iflink_known,carrier_known;
};
struct nv_links {
    uint64_t source_ms;
    size_t count;
    bool discovery_complete;
    struct nv_uplink_config uplinks;
    struct nv_link rows[NV_LINK_MAX];
};
struct nv_link_delta { bool valid;uint64_t rx,tx; };
struct nv_traffic {
    bool sample_interval_valid,interval_valid,combined_valid,rx_valid,tx_valid;
    uint64_t start_ms,end_ms,rx,tx;
    size_t count;
    struct nv_link_delta rows[NV_LINK_MAX];
};
/* Invalid or ambiguous snapshots fail closed. Valid surviving uplink
 * deltas remain available even when another role was reset/disappeared.
 * Counter resets, identity changes and gaps over one hour invalidate
 * the corresponding interval; subtraction and summation are exact. */
bool nv_traffic_measure(const struct nv_links *previous,const struct nv_links *current,
    struct nv_traffic *out);

/* Fixed core resource families. Unknown is distinct from a valid zero. */
enum nv_flag { NV_UNKNOWN, NV_OFF, NV_ON };
struct nv_offload {enum nv_flag software,hardware;};
struct nv_conntrack {
    bool count_valid,max_valid;
    uint64_t count,max;
    struct nv_offload offload;
};
struct nv_volume {
    bool valid;
    uint64_t total_kb,used_kb,available_kb;
};
struct nv_filesystems {struct nv_volume overlay,tmp;};
/* POSIX statvfs fields, no paths/identifiers in wire detail. */
bool nv_volume_from_blocks(uint64_t blocks,uint64_t free_blocks,uint64_t available,
    uint64_t fragment_size,struct nv_volume *out);
#endif
