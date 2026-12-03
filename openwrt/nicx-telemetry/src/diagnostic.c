#define _GNU_SOURCE
#include "diagnostic.h"
#include "core-wire.h"
#include "clock.h"
#include <json-c/json.h>
#include <inttypes.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#define DEADLINE_MS 8500
static const char unavailable[]="{\"status\":\"unavailable_or_oversize\"}";
static bool authorized(const struct nv_diagnostic *d){
    return d->ops.authorized&&d->ops.authorized(d->arg);
}
void nv_diagnostic_init(struct nv_diagnostic *d,struct nv_spool *q,const char *helper,const char *proc,const char *net,const char *debug_root,const struct nv_diagnostic_ops *ops,void *arg){
    *d=(struct nv_diagnostic){.q=q,.helper=helper,.proc=proc,.net=net,.debug_root=debug_root,.ops=*ops,.arg=arg};
    nv_child_init(&d->child);
}
bool nv_diagnostic_ready(const struct nv_diagnostic *d){
    if(!d||!d->q||!d->helper||d->helper[0]!='/'||!d->proc||d->proc[0]!='/'||!d->net||d->net[0]!='/'||!d->debug_root||d->debug_root[0]!='/'||d->q->poisoned||d->busy||d->child.active||!authorized(d)||!d->ops.ready||
       !d->ops.ready(d->arg)||(d->q->state.withdraw_mask&NV_DIAG_MASK))return false;
    for(size_t i=0;i<d->q->state.count;i++)if(d->q->state.item[i].code==21)return false;
    return true;
}
static void busy(struct nv_diagnostic *d,bool b){
    d->busy=b;if(d->ops.busy)d->ops.busy(d->arg,b);
}
static bool same(const struct nv_job *a,const struct nv_job *b){
    return a->code==b->code&&a->seq==b->seq&&a->revision==b->revision&&a->slot==b->slot;
}
static struct json_object *parse(const char *p,size_t n){
    if(!p||!n||n>16384||memchr(p,0,n))return NULL;
    struct json_tokener *t=json_tokener_new_ex(16);if(!t)return NULL;
    json_tokener_set_flags(t,JSON_TOKENER_STRICT|JSON_TOKENER_VALIDATE_UTF8);
    struct json_object *v=json_tokener_parse_ex(t,p,(int)n);
    bool ok=json_tokener_get_error(t)==json_tokener_success&&json_tokener_get_parse_end(t)==n&&v&&json_object_is_type(v,json_type_object);
    json_tokener_free(t);
    if(!ok){if(v)json_object_put(v);return NULL;}return v;
}
static struct json_object *system_snapshot(const struct nv_job *token,const void *data,size_t n,uint64_t now){
    if(n!=sizeof(struct nv_hardware))return NULL;
    const struct nv_hardware *h=data;
    uint64_t source=h->completed_ms?h->completed_ms:h->source_ms;
    if(h->source_ms<token->slot||source>now)return NULL;
    struct nv_meta m={token->seq,token->revision,source,NULL};
    char text[12289];size_t len;
    if(!nv_wire_hardware(&m,h,NULL,text,sizeof text,&len))return NULL;
    struct json_object *v=parse(text,len),*detail=NULL,*status=NULL;
    if(v&&json_object_object_get_ex(v,"status",&status)&&
       json_object_is_type(status,json_type_string)&&!strcmp(json_object_get_string(status),"partial")&&json_object_object_get_ex(v,"detail",&detail)&&
       json_object_is_type(detail,json_type_object))json_object_get(detail);
    else detail=NULL;
    if(v)json_object_put(v);
    return detail;
}
static struct json_object *bounded_snapshot(const struct nv_job *token,const void *data,size_t n,uint64_t now){
    if(n!=sizeof(struct nv_diag_reply))return NULL;
    const struct nv_diag_reply *r=data;
    if(r->source_ms<token->slot||r->source_ms>now||!r->length||r->length>NV_DIAG_SNAPSHOT_BYTES||
        r->snapshot[r->length])return NULL;
    return parse(r->snapshot,r->length);
}
static bool publish(struct nv_diagnostic *d,bool capture,const void *data,size_t n,uint64_t now){
    if(d->privacy)return nv_spool_fail_event(d->q,21,d->token.seq,NV_PRIVACY);
    if(d->stop)return nv_spool_fail_event(d->q,21,d->token.seq,NV_FAILED);
    if(!authorized(d))return nv_spool_fail_event(d->q,21,d->token.seq,NV_PRIVACY);
    struct json_object *v=NULL;
    if(capture&&data)v=d->job.kind==NV_DIAG_SYSTEM?system_snapshot(&d->token,data,n,now):bounded_snapshot(&d->token,data,n,now);
    const char *snapshot=v?json_object_to_json_string_ext(v,JSON_C_TO_STRING_PLAIN):unavailable;
    const char *kind=nv_diag_name(d->job.kind);
    if(!kind){if(v)json_object_put(v);return false;}
    char text[16385];int len;
    for(;;){
        len=snprintf(text,sizeof text,"{\"stream\":\"diagnostics\",\"seq\":%" PRIu64 ",\"policy_revision\":%" PRIu64 ",\"source_ms\":%" PRIu64 ",\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"kind\":\"%s\",\"request_id\":\"%s\",\"snapshot\":%s}}",d->token.seq,d->token.revision,now,kind,d->job.id,snapshot);
        size_t cost=len>0?(size_t)len:sizeof text;
        if(cost<sizeof text)for(int i=0;i<len;i++)if(text[i]==':'||text[i]==',')cost++;
        if(cost<=nv_stream(21)->max_bytes)break;
        if(snapshot==unavailable){len=-1;break;}
        snapshot=unavailable;
    }
    if(v)json_object_put(v);
    if(len<1)return false;
    if(!authorized(d))return nv_spool_fail_event(d->q,21,d->token.seq,NV_PRIVACY);
    enum nv_spool_result r=nv_spool_put(d->q,21,d->token.seq,d->token.revision,now,now,text,(size_t)len);
    return r==NV_SPOOL_STORED||(r==NV_SPOOL_FULL&&nv_spool_fail_event(d->q,21,d->token.seq,NV_FAILED));
}
static void done(void *arg,const struct nv_job *token,bool ok,const void *data,size_t len){
    struct nv_diagnostic *d=arg;
    if(d->deadline.pending)(void)uloop_timeout_cancel(&d->deadline);
    uint64_t now;
    bool settled=d->busy&&same(&d->token,token)&&nv_boot_ms(&now)&&publish(d,ok,data,len,now);
    d->cancelling=false;busy(d,false);memset(&d->job,0,sizeof d->job);
    if(d->ops.settled)d->ops.settled(d->arg,settled);
}
static bool cancel_child(struct nv_diagnostic *d){
    if(d->cancelling)return true;
    d->cancelling=true;
    return nv_child_cancel(&d->child,&d->token)&&!uloop_timeout_set(&d->deadline,1000);
}
static void deadline(struct uloop_timeout *t){
    struct nv_diagnostic *d=(struct nv_diagnostic *)((char *)t - offsetof(struct nv_diagnostic,deadline));
    // First timeout kills the owned child; second is a fatal reap failure.
    if(d->busy&&(d->cancelling||!cancel_child(d))){
        if(d->ops.settled)d->ops.settled(d->arg,false);
    }
}
bool nv_diagnostic_start(struct nv_diagnostic *d,const struct nv_diagnostic_job *job,uint64_t revision){
    if(!d||!job||!nv_uuid(job->id)||!nv_diag_name(job->kind)||!revision||revision>NV_MAX_TIME)return false;
    if(!nv_diagnostic_ready(d))return true;
    uint64_t now,seq;if(!nv_boot_ms(&now)||!nv_spool_reserve_event(d->q,21,&seq))return false;
    d->job=*job;d->token=(struct nv_job){21,seq,revision,now};d->stop=d->privacy=d->cancelling=false;
    busy(d,true);
    if(!authorized(d)){d->privacy=true;done(d,&d->token,false,NULL,0);return true;}
    bool started=false;
    if(job->kind==NV_DIAG_SYSTEM){
        char *args[]={(char *)d->helper,"hardware",(char *)d->proc,(char *)d->net,"/sys/devices/system/cpu/cpufreq",NULL};
        started=nv_child_start(&d->child,d->helper,args,&d->token,sizeof(struct nv_hardware),done,d);
    }else if(job->kind==NV_DIAG_PACKAGES){
        char *args[]={(char *)d->helper,"packages",NULL};
        started=nv_child_start(&d->child,d->helper,args,&d->token,sizeof(struct nv_diag_reply),done,d);
    }else{
        char *args[]={(char *)d->helper,"qualcomm",(char *)nv_diag_name(job->kind),(char *)d->debug_root,NULL};
        started=nv_child_start(&d->child,d->helper,args,&d->token,sizeof(struct nv_diag_reply),done,d);
    }
    if(!started){done(d,&d->token,false,NULL,0);return true;}
    d->deadline.cb=deadline;
    if(uloop_timeout_set(&d->deadline,DEADLINE_MS)){
        d->stop=true;(void)nv_child_cancel(&d->child,&d->token);return false;
    }
    return true;
}
bool nv_diagnostic_cancel(struct nv_diagnostic *d,bool privacy){
    if(!d||!d->busy)return true;
    d->stop=true;d->privacy|=privacy;
    return cancel_child(d);
}
