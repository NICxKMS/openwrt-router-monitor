#ifndef NICX_QDISC_H
#define NICX_QDISC_H
#include "pressure.h"
#define NV_QDISC_MAX 12u
#define NV_CAKE_QUEUES 4u
#define NV_CAKE_TINS 8u
enum nv_qdisc_kind {NV_QDISC_CAKE,NV_QDISC_FQ_CODEL};
enum nv_attachment {NV_ATTACH_UNKNOWN,NV_ATTACH_ROOT,NV_ATTACH_PARENT};
enum nv_rate_mode {NV_RATE_UNKNOWN,NV_RATE_LIMITED,NV_RATE_UNLIMITED,NV_RATE_AUTORATE};
enum nv_qdisc_state {NV_QDISC_UNAVAILABLE,NV_QDISC_FAILED,NV_QDISC_OBSERVED,NV_QDISC_OVERSIZE};
enum nv_qfield {NV_Q_BYTES,NV_Q_PACKETS,NV_Q_DROPS,NV_Q_OVERLIMITS,NV_Q_REQUEUES,NV_Q_BACKLOG_BYTES,NV_Q_BACKLOG_PACKETS,NV_Q_ECN,NV_Q_BANDWIDTH,NV_Q_CAPACITY,NV_Q_AVG,NV_Q_PEAK,NV_Q_FIELDS};
enum nv_tfield {NV_T_PACKETS,NV_T_BYTES,NV_T_DROPS,NV_T_ECN,NV_T_AVG,NV_T_PEAK,NV_T_FIELDS};
struct nv_tin {struct nv_value value[NV_T_FIELDS];};
struct nv_qdisc_row {
    char name[16];
    uint32_t handle,parent;
    enum nv_qdisc_kind kind;
    enum nv_attachment attachment;
    enum nv_rate_mode rate;
    struct nv_value value[NV_Q_FIELDS];
    unsigned tin_count;
    struct nv_tin tin[NV_CAKE_TINS];
};
struct nv_qdiscs {
    uint64_t source_ms;
    enum nv_qdisc_state status;
    unsigned count,tin_count,tin_total;
    bool incomplete;
    struct nv_qdisc_row row[NV_QDISC_MAX],tin[NV_CAKE_QUEUES];
};
enum nv_qparse {NV_QPARSE_IGNORE,NV_QPARSE_ROW,NV_QPARSE_INVALID,NV_QPARSE_OMITTED};
enum nv_qparse nv_qdisc_parse(const void *attrs,size_t len,const char *name,uint32_t handle,uint32_t parent,struct nv_qdisc_row *out);
bool nv_qdisc_collect_row(struct nv_qdiscs *out,const struct nv_qdisc_row *row);
bool nv_capture_qdiscs(struct nv_qdiscs *out);
#endif
