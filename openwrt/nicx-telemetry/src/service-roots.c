#define _GNU_SOURCE
#include "service-roots.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
/* Bounded typed walk: never convert the entire procd reply to JSON.
 * Only service name and instance PID leave the reply buffer. */
struct walk{struct blob_attr *p;size_t left;bool bad;};
static struct blob_attr *next(struct walk *w){
    if(!w->left||w->bad)return NULL;
    struct blob_attr *p=w->p;
    if(w->left<sizeof *p||blob_pad_len(p)>w->left||blob_pad_len(p)<sizeof *p||
       !blobmsg_check_attr_len(p,true,w->left)){w->bad=true;return NULL;}
    size_t n=blob_pad_len(p);w->left-=n;w->p=(struct blob_attr *)((char *)p+n);return p;
}
static struct walk inside(struct blob_attr *p){return (struct walk){.p=blobmsg_data(p),.left=blobmsg_data_len(p)};}
static struct blob_attr *find(struct blob_attr *table,const char *name,bool *ok){
    if(blobmsg_type(table)!=BLOBMSG_TYPE_TABLE){*ok=false;return NULL;}
    struct walk w=inside(table);struct blob_attr *p,*found=NULL;
    while((p=next(&w)))if(!strcmp(blobmsg_name(p),name)){
        if(found){*ok=false;return NULL;}found=p;
    }
    if(w.bad)*ok=false;
    return found;
}
struct context{int proc;struct nv_service_roots *out;bool seen,ok;};
static void receive(struct ubus_request *req,int type,struct blob_attr *msg){
    (void)type;struct context *c=req->priv;
    if(c->seen||!msg||blob_len(msg)>131072){c->ok=false;return;}
    c->seen=true;c->ok=true;
    struct walk services={.p=blob_data(msg),.left=blob_len(msg)};
    struct blob_attr *service;
    while((service=next(&services))){
        const char *name=blobmsg_name(service);
        if(!nv_mem_label(name,81,false))continue;
        struct blob_attr *instances=find(service,"instances",&c->ok);
        if(!c->ok)return;
        if(!instances)continue;
        if(blobmsg_type(instances)!=BLOBMSG_TYPE_TABLE){c->ok=false;return;}
        struct walk w=inside(instances);struct blob_attr *instance;
        while((instance=next(&w))){
            struct blob_attr *pid=find(instance,"pid",&c->ok);
            if(!c->ok)return;
            if(!pid)continue;
            if(blobmsg_type(pid)!=BLOBMSG_TYPE_INT32||blobmsg_data_len(pid)!=4){c->ok=false;return;}
            uint32_t id=blobmsg_get_u32(pid);uint64_t start;
            if(id<=1||!nv_mem_identity(c->proc,id,&start))continue;
            for(size_t i=0;i<c->out->count;i++)if(c->out->row[i].pid==id){c->ok=false;return;}
            if(c->out->count==NV_SERVICE_ROOTS){c->ok=false;return;}
            struct nv_service_root *r=&c->out->row[c->out->count++];
            r->pid=id;r->start=start;memcpy(r->name,name,strlen(name)+1);
        }
        if(w.bad){c->ok=false;return;}
    }
    if(services.bad)c->ok=false;
}
bool nv_service_roots(const char *socket,int proc,struct nv_service_roots *out){
    if(!out)return false;
    memset(out,0,sizeof *out);
    if(!socket||socket[0]!='/'||strnlen(socket,108)>=108)return false;
    struct ubus_context *ctx=ubus_connect(socket);
    if(!ctx)return false;
    uint32_t id;bool ok=false;
    if(!ubus_lookup_id(ctx,"service",&id)){
        struct blob_buf b={0};blob_buf_init(&b,0);
        struct context c={.proc=proc,.out=out};
        if(b.head&&!ubus_invoke(ctx,id,"list",b.head,receive,&c,1500)&&c.seen&&c.ok)ok=true;
        blob_buf_free(&b);
    }
    ubus_free(ctx);
    if(!ok)memset(out,0,sizeof *out);
    return ok;
}
