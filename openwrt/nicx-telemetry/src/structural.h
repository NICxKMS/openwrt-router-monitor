#ifndef NICX_STRUCTURAL_H
#define NICX_STRUCTURAL_H
#include "runtime.h"
#include "spool.h"
#include "process-memory.h"
#include "metadata.h"
#include "inventory.h"
enum nv_struct_kind {NV_STRUCT_CADENCE,NV_STRUCT_TIMEZONE,NV_STRUCT_CAPABILITIES,NV_STRUCT_PACKAGES,NV_STRUCT_SQM,NV_STRUCT_INVENTORY};
bool nv_structural_cadence(struct nv_spool *q,const struct nv_runtime *r,uint64_t now);
bool nv_structural_packages(struct nv_spool *q,const struct nv_memory_reply *m,uint64_t revision);
bool nv_structural_metadata(struct nv_spool *q,const struct nv_metadata *m,uint64_t revision,uint64_t now);
bool nv_structural_inventory(struct nv_spool *q,const struct nv_inventory *i,const struct nv_capabilities *c,uint64_t rev,uint64_t now);
#endif
