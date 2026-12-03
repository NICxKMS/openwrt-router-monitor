#ifndef NV_METADATA_H
#define NV_METADATA_H
#include "core.h"
#define NV_SQM_QUEUES 12
enum nv_sqm_status { NV_SQM_UNAVAILABLE, NV_SQM_QUERY_FAILED, NV_SQM_OBSERVED };
struct nv_sqm_queue {
    char section[65],interface[16],qdisc[33],script[65];
    int enabled; /* -1 unknown, 0 off, 1 on */
    int64_t ingress_kbps,egress_kbps; /* -1 unknown */
};
struct nv_metadata {
    char zone[129]; /* empty when not observed */
    enum nv_sqm_status sqm_status;
    unsigned total,count;
    struct nv_sqm_queue queues[NV_SQM_QUEUES];
};
bool nv_load_metadata(const char *dir,struct nv_metadata *out);
#endif
