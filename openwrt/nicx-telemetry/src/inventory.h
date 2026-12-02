#ifndef NICX_INVENTORY_H
#define NICX_INVENTORY_H
#include <stdbool.h>
#define NV_KERNEL_FLAGS 10u
#define NV_CAPABILITIES 7u
struct nv_inventory {
    char agent_version[81],model[257],kernel[257],version[257],revision[257],target[257],description[257];
    char source_commit[41],build_id[33],radio_profile[10];
    char flags[NV_KERNEL_FLAGS]; /* zero denotes unknown, never infer 'n'. */
};
enum nv_cap_state { NV_CAP_UNKNOWN,NV_CAP_ACTIVE,NV_CAP_INACTIVE,NV_CAP_EXPOSED,NV_CAP_UNAVAILABLE,NV_CAP_PERMISSION,NV_CAP_NOT_COMPILED,NV_CAP_TEMPORARY };
struct nv_capabilities { enum nv_cap_state state[NV_CAPABILITIES]; };
/* Only fixed, trusted local paths relative to a root descriptor; no shell,
 * network, arbitrary file projection, or persistent writes. */
void nv_inventory_read(int root,struct nv_inventory *out);
void nv_capabilities_read(int root,const struct nv_inventory *inventory,struct nv_capabilities *out);
#endif
