#define _GNU_SOURCE
#include "upload.h"
#include "clock.h"
#include <stddef.h>
#include <unistd.h>
#include <string.h>
#include <sys/random.h>

#define CONSENT_INTERVAL_MS 5000
static uint32_t jitter(void){
    uint32_t n=0;
    if(getrandom(&n,sizeof n,GRND_NONBLOCK)!=(ssize_t)sizeof n)return 0;
    return n;
}
static uint64_t later(uint64_t now,uint64_t delta){return delta>NV_WIRE_TIME_MAX-now?NV_WIRE_TIME_MAX:now+delta;}
static bool arm(struct nv_upload *u,int ms){
    if(!u->running)return false;
    if(uloop_timeout_set(&u->timer,ms)){nv_upload_stop(u);u->status=NV_UPLOAD_ERROR;return false;}
    return true;
}
bool nv_upload_kick(struct nv_upload *u){return u&&arm(u,1);}
static void fatal(struct nv_upload *u){nv_upload_stop(u);u->status=NV_UPLOAD_ERROR;}
static void clear_auth(struct nv_upload *u){
    nv_secret_clear(&u->cred,sizeof u->cred);
    u->have_credential=false;u->registered=false;u->diagnostic_after_receipt=false;u->diagnostic_hint=NV_HINT_UNKNOWN;u->diagnostic_hint_until=0;u->challenge[0]=0;
}
static void cancel_inflight(struct nv_upload *u){
    if(u->sender.busy)u->discard_reply=true;
    nv_sender_stop(&u->sender);
}
static void fail(struct nv_upload *u,uint64_t now,enum nv_retry_kind kind,uint32_t after){
    nv_retry_failure(&u->retry,now,kind,after,jitter());
    u->status=kind==NV_RETRY_AUTH?NV_UPLOAD_AUTH:NV_UPLOAD_BACKOFF;
}
static bool scope_current(struct nv_upload *u){
    return !u->ops.scope_current||u->ops.scope_current(u->arg);
}
static bool environment_ready(struct nv_upload *u){
    return !u->ops.environment_ready||u->ops.environment_ready(u->arg);
}
static bool consent(struct nv_upload *u){
    if(!scope_current(u))return false;
    uint32_t current=0;
    u->permitted=u->ops.consent&&u->ops.consent(u->arg,&current)&&!(current&~NV_PRIVATE_MASK);
    if(!u->permitted){current=0;cancel_inflight(u);}
    // Failed reads withdraw all effective consent, but do not erase the
    // last confirmed owner opt-in. A successful read can recover from
    // transient read failure; a confirmed opt-out still needs reload.
    if(u->permitted)u->allowed&=current;
    uint32_t effective=u->permitted?u->allowed:0;
    if(!(effective&(1u<<20))){
        u->diagnostic_after_receipt=false;u->diagnostic_hint=NV_HINT_UNKNOWN;u->diagnostic_hint_until=0;
        if(u->sender.busy&&u->route==NV_ROUTE_DIAGNOSTIC_POLL)cancel_inflight(u);
    }
    if(!nv_spool_withdraw(u->q,NV_PRIVATE_MASK&~effective))return false;
    if(u->q->state.withdraw_mask&&u->sender.busy&&u->route==NV_ROUTE_TELEMETRY)
        cancel_inflight(u);
    return true;
}
static bool refresh_credential(struct nv_upload *u,uint64_t now){
    struct nv_credential c;
    bool ok=nv_credential_load(u->credential_dir,u->credential_file,u->origin,u->q->device,&c);
    if(!ok){
        if(u->have_credential){cancel_inflight(u);clear_auth(u);}
        u->status=NV_UPLOAD_CREDENTIAL;return false;
    }
    if(!u->have_credential||strcmp(u->cred.token,c.token)){
        cancel_inflight(u);clear_auth(u);
        u->cred=c;u->have_credential=true;u->plain_only=false;
        nv_retry_reset(&u->retry,now,false);
    }
    nv_secret_clear(&c,sizeof c);
    return true;
}
static bool matching_pending(const struct nv_upload *u){
    return u->q->state.pending&&!strcmp(u->request_batch,u->q->state.batch);
}
static void settled(struct nv_upload *u,uint64_t now,bool receipt){
    if(receipt){
        u->have_receipt=true;u->diagnostic_after_receipt=true;u->last_receipt_ms=now;u->heartbeat_due=later(now,60000);
    }
    nv_retry_reset(&u->retry,now,true);u->status=NV_UPLOAD_IDLE;
    if(u->ops.settled)u->ops.settled(u->arg);
}
static void completed(void *arg,const struct nv_http_reply *r,const char *body){
    struct nv_upload *u=arg;
    if(!u->running)return;
    if(!scope_current(u)){fatal(u);return;}
    bool discard=u->discard_reply;u->discard_reply=false;
    uint64_t now;
    if(!nv_boot_ms(&now)||u->q->poisoned){fatal(u);return;}
    if(discard){
        // Rotation/reload/consent cancellation cannot prove noncommit.
        // Preserve pending and durable recovery intent; re-evaluate fresh.
        (void)nv_upload_kick(u);return;
    }
    if(u->route==NV_ROUTE_DIAGNOSTIC_POLL){
        uint64_t retry_due=later(now,(uint64_t)r->retry_after*1000);
        if(retry_due>u->diagnostic_due)u->diagnostic_due=retry_due;
        if(!consent(u)){fatal(u);return;}
        if(r->error==NV_HTTP_OK&&(r->status==401||r->status==403)){
            u->registered=false;u->challenge[0]=0;fail(u,now,NV_RETRY_AUTH,r->retry_after);
        }else if(r->error==NV_HTTP_OK&&r->status==200&&u->permitted&&(u->allowed&(1u<<20))){
            struct nv_diagnostic_job job;
            if(nv_control_diagnostic(body,r->length,&job)&&job.kind&&u->ops.diagnostic&&
               !u->ops.diagnostic(u->arg,&job)){fatal(u);return;}
        }
        (void)nv_upload_kick(u);return;
    }
    u->last_http=r->status;
    u->server_error=r->error==NV_HTTP_OK?nv_control_error(body,r->length):NV_SERVER_UNKNOWN;
    if(r->error!=NV_HTTP_OK){
        if(u->route==NV_ROUTE_REGISTER)u->challenge[0]=0;
        fail(u,now,NV_RETRY_TRANSIENT,0);(void)nv_upload_kick(u);return;
    }
    if(r->status==200){
        bool ok=false;
        if(u->route==NV_ROUTE_CHALLENGE){
            ok=nv_control_challenge(body,r->length,u->challenge);
            if(ok){nv_retry_reset(&u->retry,now,false);u->status=NV_UPLOAD_REGISTERING;}
        }else if(u->route==NV_ROUTE_REGISTER){
            bool active=false;
            ok=nv_control_registered(body,r->length,&active);
            u->challenge[0]=0;
            if(ok&&!active){fail(u,now,NV_RETRY_AUTH,0);(void)nv_upload_kick(u);return;}
            if(ok){u->registered=true;nv_retry_reset(&u->retry,now,false);u->status=NV_UPLOAD_IDLE;}
        }else if(u->route==NV_ROUTE_TELEMETRY||u->route==NV_ROUTE_RECOVER){
            if(!matching_pending(u)){fatal(u);return;}
            if(nv_spool_receipt(u->q,body,r->length)){
                u->diagnostic_hint=u->route==NV_ROUTE_TELEMETRY&&(u->allowed&(1u<<20))?r->diagnostic_hint:NV_HINT_UNKNOWN;
                u->diagnostic_hint_until=later(now,90000);
                u->receipt_encoding_known=u->route==NV_ROUTE_TELEMETRY;u->receipt_gzip=r->gzip!=0;
                ok=true;settled(u,now,true);
            }
            else if(u->q->poisoned){fatal(u);return;}
            else if(u->route==NV_ROUTE_RECOVER){
                enum nv_fence_result fence=nv_spool_resolve_fence(u->q,body,r->length);
                if(fence==NV_FENCE_SETTLED){ok=true;settled(u,now,false);}
                else if(fence==NV_FENCE_REVIEW){u->status=NV_UPLOAD_REVIEW;(void)nv_upload_kick(u);return;}
            }
        }
        if(!ok)fail(u,now,NV_RETRY_TRANSIENT,0);
    }else{
        if(u->route==NV_ROUTE_REGISTER)u->challenge[0]=0;
        if(r->status==401||r->status==403){
            u->registered=false;u->challenge[0]=0;fail(u,now,NV_RETRY_AUTH,r->retry_after);
        }else if(r->status==429)fail(u,now,NV_RETRY_QUOTA,r->retry_after);
        else if(u->route==NV_ROUTE_TELEMETRY&&r->gzip&&
            (r->status==415||(r->status==400&&u->server_error==NV_SERVER_INVALID_GZIP))){
            // Retry identical JSON without gzip, never a modified batch.
            u->plain_only=true;nv_retry_reset(&u->retry,now,true);u->status=NV_UPLOAD_BACKOFF;
        }else if(u->route==NV_ROUTE_TELEMETRY&&
            ((r->status==400&&(u->server_error==NV_SERVER_VALIDATION||u->server_error==NV_SERVER_INVALID_JSON))||
             (r->status==413&&u->server_error==NV_SERVER_BODY_TOO_LARGE))){
            if(!matching_pending(u)||!nv_spool_request_recovery(u->q,true,0)){fatal(u);return;}
            nv_retry_reset(&u->retry,now,true);u->status=NV_UPLOAD_BACKOFF;
        }else if(r->status==400||r->status==413||r->status==415||r->status==404||
                 (r->status>=300&&r->status<400))fail(u,now,NV_RETRY_PERMANENT,r->retry_after);
        else fail(u,now,NV_RETRY_TRANSIENT,r->retry_after);
    }
    if(u->q->poisoned){fatal(u);return;}
    (void)nv_upload_kick(u);
}
static bool start_request(struct nv_upload *u,uint64_t now){
    enum nv_route route;size_t len=0;char small[512];int fd=-1;
    bool gzip=false;
    if(!u->registered){
        route=u->challenge[0]?NV_ROUTE_REGISTER:NV_ROUTE_CHALLENGE;
        if(!nv_control_registration(u->q,now,u->challenge[0]?u->challenge:NULL,small,sizeof small,&len))return false;
        u->status=NV_UPLOAD_REGISTERING;
    }else if(u->q->state.recover_poison||u->q->state.withdraw_mask){
        route=NV_ROUTE_RECOVER;
        if(!nv_control_recovery(u->q,small,sizeof small,&len))return false;
        u->status=NV_UPLOAD_RECOVERING;
    }else{
        if(!u->q->state.pending){
            char id[37];if(!nv_random_uuid(id))return false;
            enum nv_spool_result result=nv_spool_seal(u->q,id,now,now>=u->heartbeat_due,NV_SPOOL_ITEMS);
            if(result==NV_SPOOL_ERROR)return false;
            if(result==NV_SPOOL_FULL){
                u->status=NV_UPLOAD_IDLE;
                if(!u->diagnostic_after_receipt||now<u->diagnostic_due||
                   (u->diagnostic_hint==NV_HINT_EMPTY&&now<u->diagnostic_hint_until)||!(u->allowed&(1u<<20))||
                   !u->ops.diagnostic||!u->ops.diagnostic_ready||!u->ops.diagnostic_ready(u->arg))return true;
                if(!consent(u))return false;
                if(!u->permitted||!(u->allowed&(1u<<20)))return true;
                route=NV_ROUTE_DIAGNOSTIC_POLL;
                if(!nv_control_registration(u->q,now,NULL,small,sizeof small,&len))return false;
                u->diagnostic_due=later(now,60000);
                u->diagnostic_after_receipt=false;
                goto submit;
            }
        }
        // Recheck local consent after sealing, immediately before send.
        if(!consent(u))return false;
        if(!u->permitted||u->q->state.withdraw_mask){(void)nv_upload_kick(u);return true;}
        route=NV_ROUTE_TELEMETRY;
        fd=nv_spool_open_pending(u->q);
        if(fd<0)return false;
        len=u->q->state.batch_length;
        gzip=!u->plain_only;u->status=NV_UPLOAD_SENDING;
    }
submit:
    if(!scope_current(u)){if(fd>=0)close(fd);return false;}
    if(!environment_ready(u)){if(fd>=0)close(fd);return true;}
    u->route=route;
    if(route==NV_ROUTE_TELEMETRY||route==NV_ROUTE_RECOVER)memcpy(u->request_batch,u->q->state.batch,37);
    // The current binding was read on this same event-loop dispatch.
    bool ok;
    if(fd>=0){
        ok=nv_sender_submit_file(&u->sender,&u->cred,fd,len,u->q->state.batch_check,gzip,
            (u->allowed&(1u<<20))!=0,completed,u);
        close(fd);
    }else ok=nv_sender_submit_hint(&u->sender,&u->cred,route,small,len,gzip,false,completed,u);
    if(!ok&&route!=NV_ROUTE_DIAGNOSTIC_POLL)fail(u,now,NV_RETRY_TRANSIENT,0);
    return true;
}
static void tick(struct uloop_timeout *t){
    struct nv_upload *u=(struct nv_upload *)((char *)t - offsetof(struct nv_upload,timer));
    uint64_t now;
    if(!u->running)return;
    if(!nv_boot_ms(&now)||u->q->poisoned||!consent(u)){fatal(u);return;}
    // No credential load or request until the token-free destination
    // identity probe has succeeded. Keep the original queue offline.
    if(!environment_ready(u)){
        cancel_inflight(u);
        // Identity refresh must not hide a sticky authentication pause.
        u->status=u->retry.paused?NV_UPLOAD_AUTH:NV_UPLOAD_BACKOFF;
        (void)arm(u,CONSENT_INTERVAL_MS);return;
    }
    // Consent and credential rechecks continue even on auth pause.
    bool have=refresh_credential(u,now);
    if(have&&u->permitted&&nv_sender_idle(&u->sender)){
        if(u->q->state.review_required&&!u->q->state.withdraw_mask)u->status=NV_UPLOAD_REVIEW;
        else if(!u->retry.paused&&now>=u->retry.due_ms){
            if(!start_request(u,now)){fatal(u);return;}
        }
    }
    if(!u->timer.pending){
        uint64_t delay=CONSENT_INTERVAL_MS;
        if(have&&nv_sender_idle(&u->sender)&&!u->retry.paused&&u->retry.due_ms>now&&u->retry.due_ms-now<delay)
            delay=u->retry.due_ms-now;
        (void)arm(u,(int)delay);
    }
}
bool nv_upload_init(struct nv_upload *u,struct nv_spool *q,const char *exe,int dir,const char *file,
    const char *origin,uint32_t allowed,const struct nv_upload_ops *ops,void *arg){
    if(!u||!q||q->dirfd<0||q->poisoned||!file||!nv_origin_valid(origin)||(allowed&~NV_PRIVATE_MASK)||!ops)return false;
    uint64_t now;if(!nv_boot_ms(&now))return false;
    *u=(struct nv_upload){.q=q,.ops=*ops,.arg=arg,.credential_dir=dir,.credential_file=file,.origin=origin,
        .allowed=allowed,.timer={.cb=tick},.running=true,.heartbeat_due=now};
    if(!nv_sender_init(&u->sender,exe)){u->running=false;return false;}
    nv_retry_reset(&u->retry,now,false);
    return nv_upload_kick(u);
}
bool nv_upload_reload(struct nv_upload *u,uint32_t allowed){
    uint64_t now;
    if(!u||!u->running||(allowed&~NV_PRIVATE_MASK)||!nv_boot_ms(&now))return false;
    u->allowed=allowed;
    if(!consent(u)){fatal(u);return false;}
    cancel_inflight(u);clear_auth(u);u->plain_only=false;
    nv_retry_reset(&u->retry,now,false);
    return nv_upload_kick(u);
}
void nv_upload_stop(struct nv_upload *u){
    if(!u)return;
    u->running=false;
    if(u->timer.pending)(void)uloop_timeout_cancel(&u->timer);
    nv_sender_stop(&u->sender);clear_auth(u);
}
bool nv_upload_reaped(const struct nv_upload *u){return u&&!u->running&&nv_sender_reaped(&u->sender);}
