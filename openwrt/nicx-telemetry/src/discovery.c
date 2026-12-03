#define _GNU_SOURCE
#include "discovery.h"
#include "clock.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <string.h>
#include <stdio.h>

enum role_state { ROLE_FAILED,ROLE_ABSENT,ROLE_PRESENT };
struct role_result {enum role_state status;char name[16];bool up_known,up;};
struct answer {bool seen,bad;struct role_result role;};
static bool iface(const char *s,size_t n){
    if(!n||n>15||(n==1&&s[0]=='.')||(n==2&&s[0]=='.'&&s[1]=='.'))return false;
    for(size_t i=0;i<n;i++){
        char ch=s[i];
        if(!((ch>='A'&&ch<='Z')||(ch>='a'&&ch<='z')||(ch>='0'&&ch<='9')||
             ch=='_'||ch=='.'||ch==':'||ch=='-'))return false;
    }
    return true;
}
static void data(struct ubus_request *req,int type,struct blob_attr *msg){
    (void)type;
    struct answer *a=req->priv;
    if(a->seen||!msg||blob_len(msg)>8192){a->bad=true;return;}
    a->seen=true;
    bool up_seen=false,up=false,device_seen=false,device_valid=false;
    struct blob_attr *pos;size_t rem=blob_len(msg);
    // Check every top-level attribute boundary. Unknown fields are
    // ignored and never copied, including addresses and routing data.
    for(pos=blob_data(msg);rem;){
        if(rem<sizeof *pos||blob_pad_len(pos)>rem||blob_pad_len(pos)<sizeof *pos||
           !blobmsg_check_attr_len(pos,true,rem)){a->bad=true;return;}
        const char *key=blobmsg_name(pos);
        if(!strcmp(key,"up")){
            if(up_seen||blobmsg_type(pos)!=BLOBMSG_TYPE_BOOL||blobmsg_data_len(pos)!=1||
               blobmsg_get_u8(pos)>1){a->bad=true;return;}
            up_seen=true;up=blobmsg_get_bool(pos);
        }else if(!strcmp(key,"l3_device")){
            if(device_seen||blobmsg_type(pos)!=BLOBMSG_TYPE_STRING){a->bad=true;return;}
            device_seen=true;size_t n=blobmsg_data_len(pos);
            const char *value=blobmsg_get_string(pos);
            if(n>0&&n<=16&&strnlen(value,n)==n-1&&iface(value,n-1)){
                memcpy(a->role.name,value,n);device_valid=true;
            }
        }
        size_t step=blob_pad_len(pos);rem-=step;
        pos=(struct blob_attr *)((char *)pos+step);
    }
    a->role.up_known=up_seen;a->role.up=up;
    if(device_valid)a->role.status=ROLE_PRESENT;
    else if(up_seen&&!up)a->role.status=ROLE_ABSENT;
    else a->bad=true;
}
static struct role_result query(struct ubus_context *ctx,const char *path){
    uint32_t id;int rc=ubus_lookup_id(ctx,path,&id);
    if(rc==UBUS_STATUS_NOT_FOUND)return (struct role_result){.status=ROLE_ABSENT};
    if(rc)return (struct role_result){0};
    struct answer a={0};struct blob_buf buf={0};
    blob_buf_init(&buf,0);
    if(!buf.head)return (struct role_result){0};
    rc=ubus_invoke(ctx,id,"status",buf.head,data,&a,400);
    blob_buf_free(&buf);
    // Lookup succeeded, so a later disappearance is uncertainty,
    // not positive evidence of a configured absent role.
    if(rc||a.bad||!a.seen)return (struct role_result){0};
    return a.role;
}
static struct role_result configured_query(struct ubus_context *ctx,const char *path,bool strict){
    struct role_result r=query(ctx,path);
    if(strict&&r.status==ROLE_PRESENT){
        if(!r.up_known)r.status=ROLE_FAILED;
        else if(!r.up)r.status=ROLE_ABSENT;
    }
    return r;
}
bool nv_discover_scoped_links_timed(const char *socket_path,int netfd,const struct nv_uplink_config *config,const char *proof,const char *boot,struct nv_link_reply *out){
    if(!socket_path||socket_path[0]!='/'||strnlen(socket_path,108)>=108||!out||!nv_uplink_config_valid(config))return false;
    char paths[NV_LINK_MAX][sizeof "network.interface."+NV_LOGICAL_IFACE_BYTES];
    enum nv_role roles[NV_LINK_MAX];
    size_t count=config->enabled?config->count:2;
    for(size_t i=0;i<count;i++){
        const char *name=config->enabled?config->scopes[i].interface:i==0?"wan":"usbwan";
        int n=snprintf(paths[i],sizeof paths[i],"network.interface.%s",name);
        if(n<0||(size_t)n>=sizeof paths[i])return false;
        roles[i]=config->enabled?(enum nv_role)(NV_UPLINK0+i):(enum nv_role)i;
    }
    // Preserve the LAN alias fence even in dynamic mode. Its counters
    // never contribute to billing, and its name is not sent dynamically.
    memcpy(paths[count],"network.interface.lan",sizeof "network.interface.lan");
    roles[count++]=NV_LAN;
    struct ubus_context *ctx=ubus_connect(socket_path);
    if(!ctx){
        struct nv_links unavailable={.uplinks=*config};
        if(!nv_boot_ms(&unavailable.source_ms))return false;
        *out=(struct nv_link_reply){.links=unavailable};
        if(proof&&boot)out->clock_valid=nv_clock_at(proof,boot,unavailable.source_ms,&out->clock);
        return true;
    }
    struct role_result before[NV_LINK_MAX],after[NV_LINK_MAX];
    struct nv_link_selection selection[NV_LINK_MAX]={0};size_t selected=0;bool complete=true;
    for(size_t i=0;i<count;i++){
        before[i]=configured_query(ctx,paths[i],config->enabled&&roles[i]!=NV_LAN);
        if(roles[i]!=NV_LAN&&(before[i].status==ROLE_FAILED||(config->enabled&&before[i].status!=ROLE_PRESENT)))complete=false;
        if(before[i].status==ROLE_PRESENT){
            selection[selected].role=roles[i];
            memcpy(selection[selected++].name,before[i].name,16);
        }
    }
    struct nv_links result;
    bool ok=nv_capture_scoped_links(netfd,selection,selected,complete,config,&result);
    if(ok){
        struct nv_link_reply captured={0};
        // Capture bounded clock evidence now, before the possibly slow
        // second ubus sweep. Do not move the counter observation time.
        if(proof&&boot)captured.clock_valid=nv_clock_at(proof,boot,result.source_ms,&captured.clock);
        bool lan_unknown=false;
        for(size_t i=0;i<count;i++){
            after[i]=configured_query(ctx,paths[i],config->enabled&&roles[i]!=NV_LAN);
            bool same=before[i].status!=ROLE_FAILED&&before[i].status==after[i].status&&
                (before[i].status!=ROLE_PRESENT||!strcmp(before[i].name,after[i].name));
            if(same)continue;
            if(config->enabled&&roles[i]==NV_LAN)lan_unknown=true;
            if(roles[i]!=NV_LAN)result.discovery_complete=false;
            for(size_t j=0;j<result.count;){
                const struct nv_link *row=&result.rows[j];
                bool alias=config->enabled&&after[i].status==ROLE_PRESENT&&!strcmp(row->name,after[i].name);
                if(row->role==roles[i]||alias){
                    if(row->role!=NV_LAN)result.discovery_complete=false;
                    result.rows[j]=result.rows[--result.count];
                }else j++;
            }
        }
        // A failed or changed LAN status is not evidence of absence.
        // Keep the configured membership, but no observed accounting
        // rows when exclusion of an unknown LAN alias cannot be proven.
        if(lan_unknown){result.count=0;result.discovery_complete=false;}
        captured.links=result;*out=captured;
    }
    ubus_free(ctx);
    return ok;
}
bool nv_discover_scoped_links(const char *socket_path,int netfd,const struct nv_uplink_config *config,struct nv_links *out){
    struct nv_link_reply result;
    if(!out||!nv_discover_scoped_links_timed(socket_path,netfd,config,NULL,NULL,&result))return false;
    *out=result.links;return true;
}
bool nv_discover_links_timed(const char *socket_path,int netfd,const char *proof,const char *boot,struct nv_link_reply *out){
    const struct nv_uplink_config legacy={0};
    return nv_discover_scoped_links_timed(socket_path,netfd,&legacy,proof,boot,out);
}
bool nv_discover_links(const char *socket_path,int netfd,struct nv_links *out){
    const struct nv_uplink_config legacy={0};
    return nv_discover_scoped_links(socket_path,netfd,&legacy,out);
}
