#define _GNU_SOURCE
#include "routing.h"
#include "clock.h"
#include "bounded-ubus.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <string.h>

struct cursor{struct blob_attr *p;size_t left;bool bad;};
static struct blob_attr *next(struct cursor *w,bool named){
    if(!w->left||w->bad)return NULL;
    struct blob_attr *p=w->p;
    if(w->left<sizeof *p||blob_pad_len(p)>w->left||blob_pad_len(p)<sizeof *p||
       !blobmsg_check_attr_len(p,named,w->left)){w->bad=true;return NULL;}
    size_t n=blob_pad_len(p);w->left-=n;w->p=(struct blob_attr *)((char *)p+n);return p;
}
static struct cursor inside(struct blob_attr *p){return (struct cursor){.p=blobmsg_data(p),.left=blobmsg_data_len(p)};}
static const char *string(struct blob_attr *p){
    if(blobmsg_type(p)!=BLOBMSG_TYPE_STRING)return NULL;
    size_t n=blobmsg_data_len(p);const char *s=blobmsg_get_string(p);
    return n&&strnlen(s,n)==n-1?s:NULL;
}
static bool flag(struct nv_route_row *r,struct blob_attr *p,unsigned bit){
    if(blobmsg_type(p)!=BLOBMSG_TYPE_BOOL||blobmsg_data_len(p)!=1||blobmsg_get_u8(p)>1)return false;
    r->present|=1u<<bit;if(blobmsg_get_bool(p))r->flags|=1u<<bit;return true;
}
static bool defaults(struct nv_route_row *r,struct blob_attr *p){
    if(blobmsg_type(p)!=BLOBMSG_TYPE_ARRAY)return false;
    struct cursor w=inside(p);struct blob_attr *row;unsigned n=0;
    r->present|=(1u<<NV_ROUTE_DEFAULT4)|(1u<<NV_ROUTE_DEFAULT6);
    while((row=next(&w,false))){
        if(++n>256||blobmsg_type(row)!=BLOBMSG_TYPE_TABLE)return false;
        struct cursor a=inside(row);struct blob_attr *v;const char *target=NULL;bool have_mask=false;uint32_t mask=0;
        while((v=next(&a,true))){
            if(!strcmp(blobmsg_name(v),"target")){
                if(target||!(target=string(v)))return false;
            }else if(!strcmp(blobmsg_name(v),"mask")){
                if(have_mask||blobmsg_type(v)!=BLOBMSG_TYPE_INT32||blobmsg_data_len(v)!=4)return false;
                have_mask=true;mask=blobmsg_get_u32(v);
            }
        }
        if(a.bad||!target||!have_mask)return false;
        if(!mask&&!strcmp(target,"0.0.0.0"))r->flags|=1u<<NV_ROUTE_DEFAULT4;
        if(!mask&&!strcmp(target,"::"))r->flags|=1u<<NV_ROUTE_DEFAULT6;
    }
    return !w.bad;
}
static bool parse_row(struct blob_attr *p,struct nv_routing *out){
    if(blobmsg_type(p)!=BLOBMSG_TYPE_TABLE)return false;
    struct cursor w=inside(p);struct blob_attr *v;
    struct nv_route_row r={0};unsigned seen=0;
    const char *const keys[]={"interface","proto","up","pending","available","uptime","l3_device","route"};
    while((v=next(&w,true))){
        unsigned k=0;while(k<8&&strcmp(blobmsg_name(v),keys[k]))k++;
        if(k==8)continue;
        if(seen&(1u<<k))return false;
        seen|=1u<<k;
        if(k==0||k==1||k==6){
            const char *s=string(v);if(!s)return false;
            if(k==0){if(nv_route_name(s,sizeof r.name))memcpy(r.name,s,strlen(s)+1);}
            else if(k==1)r.protocol=nv_route_protocol_code(s);
            else if(nv_route_name(s,sizeof r.device))memcpy(r.device,s,strlen(s)+1);
        }else if(k>=2&&k<=4){if(!flag(&r,v,k-2))return false;}
        else if(k==5){
            if(blobmsg_type(v)!=BLOBMSG_TYPE_INT32||blobmsg_data_len(v)!=4)return false;
            r.have_uptime=true;r.uptime=blobmsg_get_u32(v);
        }else if(!defaults(&r,v))return false;
    }
    if(w.bad||!(seen&1))return false;
    if(!r.name[0])return true;
    if(!(r.flags&(1u<<NV_ROUTE_UP)))r.have_uptime=false;
    if(!strcmp(r.name,"wan")||!strcmp(r.name,"wan6")||!strcmp(r.name,"usbwan")||!strcmp(r.name,"usbwan6"))r.priority=0;
    else if(r.protocol==nv_route_protocol_code("wireguard"))r.priority=1;
    else if(r.flags&((1u<<NV_ROUTE_DEFAULT4)|(1u<<NV_ROUTE_DEFAULT6)))r.priority=2;
    else return true;
    return nv_route_insert(out,&r);
}
struct response{struct nv_routing *out;bool seen,ok;};
static void response(struct ubus_request *req,int type,struct blob_attr *msg){
    (void)type;struct response *r=req->priv;
    if(r->seen||!msg||blob_len(msg)>32768){r->ok=false;return;}
    r->seen=true;r->ok=false;
    struct cursor w={.p=blob_data(msg),.left=blob_len(msg)};struct blob_attr *p,*a=NULL;
    while((p=next(&w,true)))if(!strcmp(blobmsg_name(p),"interface")){
        if(a||blobmsg_type(p)!=BLOBMSG_TYPE_ARRAY)return;
        a=p;
    }
    if(w.bad||!a)return;
    struct cursor rows=inside(a);unsigned n=0;
    while((p=next(&rows,false)))if(++n>256||!parse_row(p,r->out))return;
    r->ok=!rows.bad;
}
static bool bus_query(const char *socket,void *value){
    struct nv_routing *out=value;
    struct ubus_context *ctx=ubus_connect(socket);
    if(!ctx)return false;
    uint32_t id;
    if(!ubus_lookup_id(ctx,"network.interface",&id)){
        struct blob_buf b={0};blob_buf_init(&b,0);struct response r={.out=out};
        out->route_ok=b.head&&!ubus_invoke(ctx,id,"dump",b.head,response,&r,1500)&&r.seen&&r.ok;
        blob_buf_free(&b);
    }
    ubus_free(ctx);return out->route_ok;
}
bool nv_capture_routing(const char *socket,int netfd,int sysfd,struct nv_routing *out){
    if(!out)return false;
    memset(out,0,sizeof *out);
    if(socket&&socket[0]=='/'&&strnlen(socket,108)<108)
        out->route_ok=nv_bounded_ubus(socket,out,sizeof *out,bus_query);
    if(!out->route_ok){out->total=out->reported=0;memset(out->route,0,sizeof out->route);}
    if(!nv_boot_ms(&out->source_ms)||!nv_capture_link_errors(netfd,sysfd,out))return false;
    return true;
}
