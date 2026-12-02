#ifndef NICX_CLOCK_H
#define NICX_CLOCK_H
#include <stdbool.h>
#include <stdint.h>
#define NV_CLOCK_PROOF_BYTES 128
#define NV_WIRE_TIME_MAX UINT64_C(10000000000000)
struct nv_clock {
    char epoch[37];
    uint64_t source_ms;
    uint64_t sync_ms;
    uint64_t wall_s;
    char observed_at[21];
};
bool nv_uuid(const char *s);
bool nv_boot_ms(uint64_t *out);
/* Pure validation against two bounded snapshots and captured times.
 * Caller may omit the output timestamp entirely when this returns false. */
bool nv_clock_evaluate(const char *first,const char *second,const char *boot,
    uint64_t source_ms,uint64_t before_ms,uint64_t after_ms,uint64_t wall_s,
    struct nv_clock *out);
/* Read the boot-bound NTP proof around a realtime capture. */
bool nv_clock_at(const char *path,const char *boot,uint64_t source_ms,struct nv_clock *out);
bool nv_random_uuid(char out[37]);
#endif
