#define _GNU_SOURCE
#include "discovery.h"
#include "clock.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <string.h>

enum role_state { ROLE_FAILED,ROLE_ABSENT,ROLE_PRESENT };
struct role_result {enum role_state status;char name[16];};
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
bool nv_discover_links_timed(const char *socket_path,int netfd,const char *proof,const char *boot,struct nv_link_reply *out){
    if(!socket_path||socket_path[0]!='/'||strnlen(socket_path,108)>=108||!out)return false;
    const char *const paths[]={"network.interface.wan","network.interface.usbwan","network.interface.lan"};
    struct ubus_context *ctx=ubus_connect(socket_path);
    if(!ctx){
        struct nv_links unavailable={0};
        if(!nv_boot_ms(&unavailable.source_ms))return false;
        *out=(struct nv_link_reply){.links=unavailable};
        if(proof&&boot)out->clock_valid=nv_clock_at(proof,boot,unavailable.source_ms,&out->clock);
        return true;
    }
    struct role_result before[3],after[3];
    struct nv_link_selection selection[3]={0};size_t count=0;bool complete=true;
    for(unsigned i=0;i<3;i++){
        before[i]=query(ctx,paths[i]);
        if(before[i].status==ROLE_FAILED&&i!=NV_LAN)complete=false;
        if(before[i].status==ROLE_PRESENT){
            selection[count].role=(enum nv_role)i;
            memcpy(selection[count++].name,before[i].name,16);
        }
    }
    struct nv_links result;
    bool ok=nv_capture_links(netfd,selection,count,complete,&result);
    if(ok){
        struct nv_link_reply captured={0};
        // Capture bounded clock evidence now, before the possibly slow
        // second ubus sweep. Do not move the counter observation time.
        if(proof&&boot)captured.clock_valid=nv_clock_at(proof,boot,result.source_ms,&captured.clock);
        for(unsigned i=0;i<3;i++){
            after[i]=query(ctx,paths[i]);
            bool same=before[i].status!=ROLE_FAILED&&before[i].status==after[i].status&&
                (before[i].status!=ROLE_PRESENT||!strcmp(before[i].name,after[i].name));
            if(same)continue;
            if(i!=NV_LAN)result.discovery_complete=false;
            // Remove changed mappings without invalidating surviving
            // independent uplinks. Never attribute old bytes to new role.
            for(size_t j=0;j<result.count;j++)if(result.rows[j].role==(enum nv_role)i){
                result.rows[j]=result.rows[result.count-1];result.count--;break;
            }
        }
        captured.links=result;*out=captured;
    }
    ubus_free(ctx);
    return ok;
}
bool nv_discover_links(const char *socket_path,int netfd,struct nv_links *out){
    struct nv_link_reply result;
    if(!out||!nv_discover_links_timed(socket_path,netfd,NULL,NULL,&result))return false;
    *out=result.links;return true;
}
