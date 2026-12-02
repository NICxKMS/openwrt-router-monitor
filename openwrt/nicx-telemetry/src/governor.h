#ifndef NICX_GOVERNOR_H
#define NICX_GOVERNOR_H
#include <stdbool.h>
#include <stdint.h>

/* The shell V2 thresholds are retained until physical measurements
 * justify changing them. One evaluation per fresh memory observation;
 * unknown evidence cannot clear active protection. */
enum nv_pressure_reason { NV_PRESSURE_NONE, NV_PRESSURE_MEMORY, NV_PRESSURE_CPU, NV_PRESSURE_BUFFER, NV_PRESSURE_PSI };
struct nv_governor {
    bool active,seen,emergency,psi_seen;
    unsigned high,healthy;
    enum nv_pressure_reason reason;
    uint64_t last_ms;
};
struct nv_pressure_input {
    uint64_t source_ms;
    bool cpu_known,memory_known,queue_known,psi_known;
    double cpu,psi_full_avg10;
    uint64_t available,total,queued,limit;
};
const char *nv_pressure_reason_name(enum nv_pressure_reason reason);
bool nv_governor_update(struct nv_governor *g,bool enabled,const struct nv_pressure_input *in);
#endif
