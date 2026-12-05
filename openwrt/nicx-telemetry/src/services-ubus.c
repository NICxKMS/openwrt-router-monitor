#define _GNU_SOURCE
#include "services.h"
#include "clock.h"
#include "bounded-ubus.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <string.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
struct walk{struct blob_attr *p;size_t left;bool bad;};
static struct blob_attr *next(struct walk *w){
    if(!w->left||w->bad)return NULL;
    struct blob_attr *p=w->p;
    if(w->left<sizeof *p||blob_pad_len(p)>w->left||blob_pad_len(p)<sizeof *p||!blobmsg_check_attr_len(p,true,w->left)){w->bad=true;return NULL;}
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
static bool running(struct blob_attr *service,enum nv_service_flag *out){
    bool ok=true;struct blob_attr *instances=find(service,"instances",&ok);
    if(!ok)return false;
    if(!instances){*out=NV_SERVICE_STOPPED;return true;}
    if(blobmsg_type(instances)!=BLOBMSG_TYPE_TABLE)return false;
    struct walk w=inside(instances);struct blob_attr *p;
    bool any=false,all=true,stopped=false;
    unsigned n=0;
    while((p=next(&w))){
        if(++n>128)return false;
        struct blob_attr *v=find(p,"running",&ok);
        if(!ok)return false;
        if(!v){all=false;continue;}
        if(blobmsg_type(v)!=BLOBMSG_TYPE_BOOL||blobmsg_data_len(v)!=1||blobmsg_get_u8(v)>1)return false;
        any|=blobmsg_get_bool(v);stopped|=!blobmsg_get_bool(v);
    }
    if(w.bad)return false;
    *out=any?NV_SERVICE_RUNNING:all&&(stopped||!n)?NV_SERVICE_STOPPED:NV_SERVICE_UNKNOWN;
    return true;
}
static bool procd_flag(unsigned i){return i<9||i==NV_SERVICE_CAKE_AUTORATE;}
struct response{struct nv_services *out;bool seen,ok;};
static void receive(struct ubus_request *req,int type,struct blob_attr *msg){
    (void)type;struct response *r=req->priv;
    if(r->seen||!msg||blob_len(msg)>131072){r->ok=false;return;}
    r->seen=true;r->ok=false;
    struct walk w={.p=blob_data(msg),.left=blob_len(msg)};struct blob_attr *p;
    unsigned seen=0,n=0;
    while((p=next(&w))){
        if(++n>256)return;
        unsigned i=0;while(i<NV_SERVICE_FLAGS&&strcmp(blobmsg_name(p),nv_service_name(i)))i++;
        if(i>=NV_SERVICE_FLAGS)continue;
        if(seen&(1u<<i))return;
        seen|=1u<<i;
        if(procd_flag(i)){
            if(r->out->flag[i]!=NV_SERVICE_MISSING&&!running(p,&r->out->flag[i]))return;
        }else if(i==10){
            bool ok=true;struct blob_attr *data=find(p,"data",&ok);
            if(!ok)return;
            if(data){
                struct blob_attr *s=find(data,"status",&ok);
                if(!ok)return;
                if(s&&blobmsg_type(s)==BLOBMSG_TYPE_STRING){
                    size_t z=blobmsg_data_len(s);const char *str=blobmsg_get_string(s);
                    if(z&&strnlen(str,z)==z-1)r->out->adblock=nv_adblock_state(str);
                }
            }
        }
    }
    if(w.bad)return;
    for(unsigned i=0;i<NV_SERVICE_FLAGS;i++)if(procd_flag(i)&&!(seen&(1u<<i))&&r->out->flag[i]!=NV_SERVICE_MISSING)r->out->flag[i]=NV_SERVICE_STOPPED;
    r->ok=true;
}
static bool bus_query(const char *socket,void *value){
    struct nv_services *out=value;
    struct ubus_context *ctx=ubus_connect(socket);
    if(!ctx)return false;
    uint32_t id;
    if(!ubus_lookup_id(ctx,"service",&id)){
        struct blob_buf b={0};blob_buf_init(&b,0);struct response r={.out=out};
        out->query_ok=b.head&&!ubus_invoke(ctx,id,"list",b.head,receive,&r,1500)&&r.seen&&r.ok;
        blob_buf_free(&b);
    }
    ubus_free(ctx);return out->query_ok;
}
bool nv_capture_services(const char *socket,int initfd,struct nv_services *out){
    if(!out)return false;
    memset(out,0,sizeof *out);
    for(unsigned i=0;i<NV_SERVICE_FLAGS;i++)if(procd_flag(i)){
        struct stat st;
        if(initfd<0||(!fstatat(initfd,nv_service_name(i),&st,0)&&S_ISREG(st.st_mode)&&(st.st_mode&0111)))out->flag[i]=NV_SERVICE_UNKNOWN;
    }
    if(socket&&socket[0]=='/'&&strnlen(socket,108)<108)
        out->query_ok=nv_bounded_ubus(socket,out,sizeof *out,bus_query);
    if(!out->query_ok){
        for(unsigned i=0;i<NV_SERVICE_FLAGS;i++)if(procd_flag(i)&&out->flag[i]!=NV_SERVICE_MISSING)out->flag[i]=NV_SERVICE_UNKNOWN;
        out->adblock=NV_ADBLOCK_UNAVAILABLE;
    }
#ifdef NV_SERVICE_FIXTURE
    out->firewall=NV_NFT_UNKNOWN;
#else
    out->firewall=nv_nft_table_status();
#endif
    out->flag[9]=out->firewall==NV_NFT_PRESENT?NV_SERVICE_RUNNING:out->firewall==NV_NFT_ABSENT?NV_SERVICE_STOPPED:NV_SERVICE_UNKNOWN;
    out->flag[10]=out->adblock==NV_ADBLOCK_SUCCESS?NV_SERVICE_RUNNING:
        out->adblock==NV_ADBLOCK_STOPPED||out->adblock==NV_ADBLOCK_FAILED?NV_SERVICE_STOPPED:NV_SERVICE_UNKNOWN;
    return nv_boot_ms(&out->source_ms);
}
