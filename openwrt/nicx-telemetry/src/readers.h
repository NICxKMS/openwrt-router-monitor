#ifndef NICX_READERS_H
#define NICX_READERS_H
#include "core.h"
#define NV_PROC_SCRATCH_MAX (128u*1024u)

/* Read a fixed basename from a trusted proc/sysfs directory descriptor.
 * No following final symlinks, no FIFO blocking, no truncated result.
 * Caller owns the bounded scratch buffer. */
bool nv_read_at(int dirfd,const char *name,char *buffer,size_t capacity,size_t *used);
struct nv_cpu_capture {
    uint64_t source_ms;
    bool stat_valid,load_valid;
    struct nv_cpu_snapshot stat;
    double load1;
};
bool nv_capture_cpu(int procfd,char *scratch,size_t capacity,struct nv_cpu_capture *out);
bool nv_capture_memory(int procfd,char *scratch,size_t capacity,uint64_t *source_ms,struct nv_memory *out,bool *valid);
bool nv_capture_temperature(int zonefd,uint64_t *source_ms,double *value,bool *valid);

struct nv_link_selection { enum nv_role role;char name[16]; };
/* Role discovery is supplied by the asynchronous ubus layer. All selected
 * interfaces use the same sweep time. Identity is read before/after
 * counters; a changed interface cannot inherit an earlier baseline. */
bool nv_capture_links(int netfd,const struct nv_link_selection *selected,size_t count,
    bool discovery_complete,struct nv_links *out);
bool nv_capture_scoped_links(int netfd,const struct nv_link_selection *selected,size_t count,
    bool discovery_complete,const struct nv_uplink_config *config,struct nv_links *out);

/* A missing/unreadable proc file or mount is unavailable, not zero.
 * Callers supply fixed read-only directory descriptors. */
bool nv_capture_conntrack(int netfilterfd,struct nv_offload offload,
    uint64_t *source_ms,struct nv_conntrack *out);
bool nv_capture_filesystems(int overlayfd,int tmpfd,uint64_t *source_ms,
    struct nv_filesystems *out);
#endif
