#ifndef NICX_CONTROL_WIRE_H
#define NICX_CONTROL_WIRE_H
#include "spool.h"
#include "qualcomm.h"
enum nv_server_error {
    NV_SERVER_UNKNOWN,NV_SERVER_INVALID_GZIP,NV_SERVER_VALIDATION,NV_SERVER_INVALID_JSON,NV_SERVER_BODY_TOO_LARGE,
    NV_SERVER_REG_DAILY,NV_SERVER_REG_IDENTITY,NV_SERVER_REG_UNAVAILABLE,NV_SERVER_REG_LIMIT,
    NV_SERVER_PRODUCER_INACTIVE
};
bool nv_control_challenge(const char *json,size_t len,char out[37]);
bool nv_control_registered(const char *json,size_t len,bool *active);
enum nv_server_error nv_control_error(const char *json,size_t len);
bool nv_control_registration(const struct nv_spool *q,uint64_t now,const char *challenge,char *out,size_t cap,size_t *len);
bool nv_control_recovery(const struct nv_spool *q,char *out,size_t cap,size_t *len);
struct nv_diagnostic_job {char id[37];enum nv_diag_kind kind;};
/* Empty request returns kind=0, malformed reply returns false. */
bool nv_control_diagnostic(const char *json,size_t len,struct nv_diagnostic_job *out);
#endif
