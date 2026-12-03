#ifndef NICX_UPLOAD_H
#define NICX_UPLOAD_H
#include "sender.h"
#include "retry.h"
#include "control-wire.h"
struct nv_upload_ops {
    /* Local package/scope fence, independent of owner consent.
     * False stops transport without withdrawing or reassigning queued data. */
    bool (*scope_current)(void *arg);
    /* Token-free identity proof, refreshed by the production daemon.
     * False pauses outgoing requests, not offline collection. */
    bool (*environment_ready)(void *arg);
    /* Read committed local consent. On failure consent is denied until a
     * successful read; confirmed opt-outs stay withdrawn until reload. */
    bool (*consent)(void *arg,uint32_t *allowed);
    /* Optional integration: wake collector loop after a settled batch. */
    void (*settled)(void *arg);
    bool (*diagnostic_ready)(void *arg);
    bool (*diagnostic)(void *arg,const struct nv_diagnostic_job *job);
};
enum nv_upload_status { NV_UPLOAD_IDLE,NV_UPLOAD_REGISTERING,NV_UPLOAD_SENDING,NV_UPLOAD_RECOVERING,
    NV_UPLOAD_BACKOFF,NV_UPLOAD_CREDENTIAL,NV_UPLOAD_AUTH,NV_UPLOAD_REVIEW,NV_UPLOAD_ERROR };
struct nv_upload {
    struct nv_sender sender;
    struct uloop_timeout timer;
    struct nv_spool *q;
    struct nv_upload_ops ops;
    void *arg;
    const char *origin,*credential_file;
    int credential_dir;
    struct nv_credential cred;
    struct nv_retry retry;
    enum nv_upload_status status;
    enum nv_server_error server_error;
    enum nv_route route;
    uint32_t allowed,last_http,diagnostic_hint;
    uint64_t heartbeat_due,last_receipt_ms,diagnostic_due,diagnostic_hint_until;
    char challenge[37],request_batch[37];
    bool receipt_encoding_known,receipt_gzip;
    bool running,permitted,registered,plain_only,have_credential,have_receipt,discard_reply,diagnostic_after_receipt;
};
/* Borrow stable paths, fd and spool until stop+reap. No network request
 * until the first timer dispatch; origin changes require a new scope. */
bool nv_upload_init(struct nv_upload *u,struct nv_spool *q,const char *exe,int credential_dir,
    const char *credential_file,const char *origin,uint32_t allowed,const struct nv_upload_ops *ops,void *arg);
bool nv_upload_kick(struct nv_upload *u);
/* Explicit local reload permits newly opted-in scopes, resets auth pause.
 * Does not clear sticky withdrawal, quarantine review or pending bytes. */
bool nv_upload_reload(struct nv_upload *u,uint32_t allowed);
void nv_upload_stop(struct nv_upload *u);
bool nv_upload_reaped(const struct nv_upload *u);
#endif
