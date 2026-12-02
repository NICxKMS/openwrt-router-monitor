#ifndef NICX_SENDER_H
#define NICX_SENDER_H
#include "http-protocol.h"
#include <libubox/uloop.h>
struct nv_sender;
typedef void (*nv_sender_done)(void *arg,const struct nv_http_reply *reply,const char *body);
/* One long-lived exec-only sender. Callbacks are asynchronous and may
 * submit the next request after a successful reply. On death/cancel,
 * callback is delivered only after the child is reaped. */
struct nv_sender {
    struct uloop_fd io;
    struct uloop_process child;
    struct uloop_timeout deadline;
    const char *exe;
    nv_sender_done done;
    void *arg;
    uint32_t sequence,request_id;
    bool alive,busy,stopping;
    enum nv_http_error stop_error;
};
bool nv_sender_init(struct nv_sender *s,const char *exe);
bool nv_sender_submit(struct nv_sender *s,const struct nv_credential *credential,enum nv_route route,
    const char *body,size_t len,bool gzip,nv_sender_done done,void *arg);
bool nv_sender_submit_hint(struct nv_sender *s,const struct nv_credential *credential,enum nv_route route,
    const char *body,size_t len,bool gzip,bool hint,nv_sender_done done,void *arg);
/* Transfer a verified read-only pending descriptor, not an entire
 * payload packet. The descriptor is borrowed; caller closes it. */
bool nv_sender_submit_file(struct nv_sender *s,const struct nv_credential *credential,int fd,
    size_t len,uint32_t crc,bool gzip,bool hint,nv_sender_done done,void *arg);
void nv_sender_stop(struct nv_sender *s);
bool nv_sender_idle(const struct nv_sender *s);
bool nv_sender_reaped(const struct nv_sender *s);
#endif
