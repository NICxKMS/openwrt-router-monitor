#ifndef NICX_REVISION_H
#define NICX_REVISION_H
#include "schedule.h"
struct nv_revision {
    uint64_t prior, revision;
    bool changed;
    struct nv_policy policy[NV_PERIODIC_COUNT];
};
/* dirfd must refer to a private caller-owned tmpfs directory, with
 * one exclusive writer. Missing state starts at revision 1. Corrupt
 * state or mismatched boot/producer fails closed; callers must recover
 * or explicitly establish a new producer namespace, not overwrite it. */
bool nv_revision_prepare(int dirfd,const char *boot,const char *producer,
    const struct nv_policy p[NV_PERIODIC_COUNT],struct nv_revision *out);
/* Commit only after the old-policy effects are durably recorded in the
 * same RAM journal. Rechecks the prior revision and effective policy.
 * No persistent writes or fsync to flash. */
bool nv_revision_commit(int dirfd,const char *boot,const char *producer,
    const struct nv_policy p[NV_PERIODIC_COUNT],const struct nv_revision *plan);
#endif
