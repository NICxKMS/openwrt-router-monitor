#ifndef NICX_QUALCOMM_H
#define NICX_QUALCOMM_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#define NV_DIAG_SNAPSHOT_BYTES 12000u
#define NV_DIAG_SOURCE_BYTES 16384u
enum nv_diag_kind {NV_DIAG_SYSTEM=1,NV_DIAG_PPE,NV_DIAG_EDMA,NV_DIAG_PACKAGES};
struct nv_diag_reply {
    uint64_t source_ms;
    uint32_t length;
    char snapshot[NV_DIAG_SNAPSHOT_BYTES+1];
};
const char *nv_diag_name(enum nv_diag_kind kind);
enum nv_diag_kind nv_diag_kind(const char *name);
/* Bounded, strict, read-only projection of pinned hardware-table formats.
 * Parser never emits source text, only known scope/index/counter names. */
bool nv_diag_parse(enum nv_diag_kind kind,const char *source,const char *text,size_t len,char *out,size_t cap,size_t *used);
/* Run in a supervised capture child with a fixed local debugfs root. */
bool nv_diag_capture(enum nv_diag_kind kind,int root,struct nv_diag_reply *out);
#endif
