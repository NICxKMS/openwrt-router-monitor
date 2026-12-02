#ifndef NICX_CHILD_H
#define NICX_CHILD_H
#include "runtime.h"
#include <libubox/uloop.h>

/* Exec-only, fixed-size private collector reply. No untrusted shell or
 * inherited daemon descriptors/environment. The helper may only launch a fixed-argv, bounded local reader with its own parent-death fence and reap deadline (WireGuard). No arbitrary descendants. */
#define NV_CHILD_BYTES 81920u
struct nv_child;
typedef void (*nv_child_done)(void *arg,const struct nv_job *job,bool ok,const void *data,size_t len);
struct nv_child {
    struct uloop_process process;
    struct uloop_fd io;
    bool active,cancelled,eof,bad;
    unsigned char *data;
    size_t expected,used;
    struct nv_job job;
    nv_child_done done;
    void *arg;
};
void nv_child_init(struct nv_child *c);
/* Absolute trusted executable and fixed internally constructed argv. */
bool nv_child_start(struct nv_child *c,const char *exe,char *const argv[],
    const struct nv_job *job,size_t expected,nv_child_done done,void *arg);
bool nv_child_cancel(struct nv_child *c,const struct nv_job *job);
/* Owner must keep the runtime locked until callbacks report reaping. */
bool nv_child_busy(const struct nv_child *c);
#endif
