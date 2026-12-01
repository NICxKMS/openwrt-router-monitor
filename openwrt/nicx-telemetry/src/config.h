#ifndef NICX_CONFIG_H
#define NICX_CONFIG_H
#include "schedule.h"

/* Read a bounded committed UCI snapshot only. No delta files or writes.
 * On failure the output is unchanged. */
int nv_load_policies(const char *dir, struct nv_policy out[NV_PERIODIC_COUNT]);
#endif
