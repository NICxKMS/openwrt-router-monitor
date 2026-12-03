#ifndef NICX_CORE_WIRE_H
#define NICX_CORE_WIRE_H
#include "core.h"
#include "clock.h"
#include "pressure.h"
#include "process-cpu.h"
#include "process-memory.h"
#include "routing.h"
#include "services.h"
#include "connectivity.h"
#include "hardware.h"
#include "qdisc.h"
#include "wifi.h"
#include <stddef.h>

/* Metadata supplied by the sole spool writer. Sequence/revision are
 * immutable after serialization. Null clock means unsynchronized.
 * The caller owns the bounded output buffer; on failure no item is valid. */
struct nv_meta { uint64_t seq,revision,source_ms;const struct nv_clock *clock; };
bool nv_wire_cpu(const struct nv_meta *meta,const struct nv_cpu_snapshot *snapshot,
    const struct nv_cpu_measurement *measurement,bool load_valid,double load,
    char *out,size_t capacity,size_t *len);
bool nv_wire_memory(const struct nv_meta *meta,const struct nv_memory *memory,
    char *out,size_t capacity,size_t *len);
bool nv_wire_temperature(const struct nv_meta *meta,bool valid,double temp,
    char *out,size_t capacity,size_t *len);
bool nv_wire_traffic(const struct nv_meta *meta,const struct nv_links *links,
    const struct nv_traffic *measurement,const struct nv_clock *start_clock,
    char *out,size_t capacity,size_t *len);

bool nv_wire_conntrack(const struct nv_meta *meta,const struct nv_conntrack *c,
    char *out,size_t capacity,size_t *len);
bool nv_wire_filesystems(const struct nv_meta *meta,const struct nv_filesystems *v,
    char *out,size_t capacity,size_t *len);
bool nv_wire_pressure(const struct nv_meta *meta,const struct nv_pressure *p,const struct nv_pressure *old,char *out,size_t cap,size_t *len);
bool nv_wire_tasks(const struct nv_meta *meta,const struct nv_tasks *now,const struct nv_tasks *old,char *out,size_t cap,size_t *len);
bool nv_wire_task_memory_cgroups(const struct nv_meta *meta,const struct nv_memory_reply *reply,const struct nv_cgroups *old,char *out,size_t cap,size_t *len);
bool nv_wire_task_memory(const struct nv_meta *meta,const struct nv_memory_reply *reply,char *out,size_t cap,size_t *len);
bool nv_wire_routing(const struct nv_meta *meta,const struct nv_routing *r,char *out,size_t cap,size_t *len);
bool nv_wire_services(const struct nv_meta *meta,const struct nv_services *s,char *out,size_t cap,size_t *len);
bool nv_wire_connectivity(const struct nv_meta *meta,const struct nv_connectivity *c,char *out,size_t cap,size_t *len);
bool nv_wire_hardware(const struct nv_meta *meta,const struct nv_hardware *h,const struct nv_hardware *old,char *out,size_t cap,size_t *len);
bool nv_wire_qdiscs(unsigned code,const struct nv_meta *meta,const struct nv_qdiscs *q,char *out,size_t cap,size_t *len);
bool nv_wire_wifi(const struct nv_meta *meta,const struct nv_wifi *w,const struct nv_wifi *old,char *out,size_t cap,size_t *len);
#endif
