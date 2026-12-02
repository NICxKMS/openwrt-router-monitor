#ifndef NICX_SCOPE_H
#define NICX_SCOPE_H
#include "runtime.h"
#include "spool.h"
#include "credential.h"
/* Agent lock is shared with the legacy service. All new mutable state
 * resides in a private tmpfs native-v2 directory under the given root.
 * An active scope is never replaced automatically on identity changes. */
struct nv_scope {
    int rootfd,lockfd,nsfd,activefd;
    char origin[NV_ORIGIN_BYTES];
    struct nv_runtime runtime;
    struct nv_spool spool;
};
bool nv_scope_open(struct nv_scope *s,int root,const char *origin,const char *device,const char *boot,
    const struct nv_policy policies[NV_PERIODIC_COUNT],uint64_t now);
void nv_scope_close(struct nv_scope *s);
bool nv_scope_allocated(const struct nv_scope *s,uint64_t *bytes);
#endif
