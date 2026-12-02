#ifndef NICX_PRESSURE_H
#define NICX_PRESSURE_H
#include "core.h"

#define NV_VM_COUNT 22
#define NV_PSI_COUNT 5
#define NV_PRESSURE_GAUGES 5
#define NV_ZRAM_MAX 4
#define NV_ZRAM_FIELDS 13
#define NV_SOFTNET_MAX 16
#define NV_SOFTNET_COUNTERS 7
struct nv_value { bool present; uint64_t value; };
struct nv_psi { struct nv_value total; bool avg_present[3]; double avg[3]; };
struct nv_zram { char name[11]; struct nv_value field[NV_ZRAM_FIELDS]; };
struct nv_softnet_row {
    uint32_t cpu, gauge[3];
    struct nv_value counter[NV_SOFTNET_COUNTERS];
};
struct nv_pressure {
    uint64_t source_ms;
    struct nv_value vm[NV_VM_COUNT], gauge[NV_PRESSURE_GAUGES];
    struct nv_psi psi[NV_PSI_COUNT];
    struct nv_zram zram[NV_ZRAM_MAX];
    size_t zram_count, core_count;
    struct nv_softnet_row core[NV_SOFTNET_MAX];
    uint32_t invalid_rows,omitted_rows;
    bool softnet_read;
};
extern const char *const nv_vm_names[NV_VM_COUNT];
extern const char *const nv_psi_resource[NV_PSI_COUNT];
extern const char *const nv_psi_scope[NV_PSI_COUNT];
/* Each parser replaces only its own source family. Invalid fields do
 * not create zero measurements. Input is bounded, not NUL terminated. */
bool nv_pressure_vm(const char *text,size_t len,struct nv_pressure *out);
bool nv_pressure_mem(const char *text,size_t len,struct nv_pressure *out);
bool nv_pressure_psi(unsigned resource,const char *text,size_t len,struct nv_pressure *out);
bool nv_pressure_zram(const char *name,const char *mm,size_t mm_len,
    const char *io,size_t io_len,struct nv_pressure *out);
bool nv_pressure_softnet(const char *text,size_t len,struct nv_pressure *out);
bool nv_pressure_softirq(const char *text,size_t len,struct nv_pressure *out);
const struct nv_softnet_row *nv_pressure_find(const struct nv_pressure *p,uint32_t cpu);
struct nv_value nv_pressure_delta(struct nv_value old,struct nv_value now,bool wrap32);
/* Read-only capture. Descriptors refer to /proc, /proc/pressure,
 * /proc/net and /sys/block, or equivalent isolated fixture roots. */
bool nv_capture_pressure(int proc,int psi,int net,int block,char *scratch,size_t cap,
    struct nv_pressure *out);
#endif
