#ifndef NICX_GOVERNOR_H
#define NICX_GOVERNOR_H
#include <stdbool.h>
#include <stdint.h>

/* The shell V2 thresholds are retained until physical measurements
 * justify changing them. One evaluation per fresh memory observation;
 * unknown evidence cannot clear active protection. */
enum nv_pressure_reason { NV_PRESSURE_NONE, NV_PRESSURE_MEMORY, NV_PRESSURE_CPU, NV_PRESSURE_BUFFER };
struct nv_governor {
    bool active,seen;
    unsigned high,healthy;
    enum nv_pressure_reason reason;
    uint64_t last_ms;
};
struct nv_pressure_input {
    uint64_t source_ms;
    bool cpu_known,memory_known,queue_known;
    double cpu;
    uint64_t available,total,queued,limit;
};
bool nv_governor_update(struct nv_governor *g,bool enabled,const struct nv_pressure_input *in);
#endif
