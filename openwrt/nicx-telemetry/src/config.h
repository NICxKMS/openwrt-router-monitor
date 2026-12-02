#ifndef NICX_CONFIG_H
#define NICX_CONFIG_H
#include "schedule.h"
#include "core.h"

/* Read a bounded committed UCI snapshot only. No delta files or writes.
 * On failure the output is unchanged. */
int nv_load_policies(const char *dir, struct nv_policy out[NV_PERIODIC_COUNT]);
/* Unknown on absent/malformed committed firewall config. No writes. */
bool nv_load_offload(const char *dir,struct nv_offload *out);
#endif
