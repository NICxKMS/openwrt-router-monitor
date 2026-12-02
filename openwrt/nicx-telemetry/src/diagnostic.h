#ifndef NICX_DIAGNOSTIC_H
#define NICX_DIAGNOSTIC_H
#include "child.h"
#include "control-wire.h"
#include "hardware.h"
#define NV_DIAG_MASK (1u<<20)
struct nv_diagnostic_ops {
    bool (*authorized)(void *arg);
    bool (*ready)(void *arg);
    void (*busy)(void *arg,bool busy);
    void (*settled)(void *arg,bool ok);
};
struct nv_diagnostic {
    struct nv_child child;
    struct uloop_timeout deadline;
    struct nv_spool *q;
    struct nv_diagnostic_ops ops;
    void *arg;
    const char *helper,*proc,*net,*debug_root;
    struct nv_diagnostic_job job;
    struct nv_job token;
    bool busy,stop,privacy,cancelling;
};
void nv_diagnostic_init(struct nv_diagnostic *d,struct nv_spool *q,const char *helper,const char *proc,const char *net,const char *debug_root,const struct nv_diagnostic_ops *ops,void *arg);
bool nv_diagnostic_ready(const struct nv_diagnostic *d);
/* True includes safe deferral after claim if pressure or consent changed.
 * A failed start must settle its exact reserved sequence. */
bool nv_diagnostic_start(struct nv_diagnostic *d,const struct nv_diagnostic_job *job,uint64_t revision);
bool nv_diagnostic_cancel(struct nv_diagnostic *d,bool privacy);
#endif
