#define _GNU_SOURCE
#include "event.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <unistd.h>
static void got_fd(struct ubus_request *req,int fd){
    int *out=req->priv;
    if(*out>=0){close(fd);return;}
    if(fcntl(fd,F_SETFD,FD_CLOEXEC)<0){close(fd);return;}
    *out=fd;
}
static bool transfer(int fd,void *buf,size_t n,bool write_mode){
    unsigned char *p=buf;
    while(n){
        ssize_t r=write_mode?write(fd,p,n):read(fd,p,n);
        if(r<0&&errno==EINTR)continue;
        if(r<=0)return false;
        p+=(size_t)r;n-=(size_t)r;
    }
    return true;
}
static enum nv_log_parse decode(struct blob_attr *a,size_t n,struct nv_log_event *out){
    uint32_t seen=0,id=0,prio=0,source=0;const char *msg=NULL;size_t len=0;
    size_t rem=n-sizeof *a;struct blob_attr *p=blob_data(a);
    while(rem){
        if(rem<sizeof *p||blob_pad_len(p)>rem||blob_pad_len(p)<sizeof *p||!blobmsg_check_attr_len(p,true,rem))return NV_LOG_INVALID;
        const char *key=blobmsg_name(p);unsigned bit=0;
        if(!strcmp(key,"id"))bit=1;
        else if(!strcmp(key,"priority"))bit=2;
        else if(!strcmp(key,"source"))bit=4;
        else if(!strcmp(key,"msg"))bit=8;
        else if(!strcmp(key,"time"))bit=16;
        if(bit){
            if(seen&bit)return NV_LOG_INVALID;
            seen|=bit;
            if(bit==8){
                if(blobmsg_type(p)!=BLOBMSG_TYPE_STRING)return NV_LOG_INVALID;
                msg=blobmsg_get_string(p);len=blobmsg_data_len(p);
                if(len<2||len>4097||strnlen(msg,len)!=len-1)return NV_LOG_INVALID;
                len--;
            }else if(bit==16){
                if(blobmsg_type(p)!=BLOBMSG_TYPE_INT64||blobmsg_data_len(p)!=8)return NV_LOG_INVALID;
            }else{
                if(blobmsg_type(p)!=BLOBMSG_TYPE_INT32||blobmsg_data_len(p)!=4)return NV_LOG_INVALID;
                uint32_t v=blobmsg_get_u32(p);
                if(bit==1)id=v;else if(bit==2)prio=v;else source=v;
            }
        }
        size_t step=blob_pad_len(p);rem-=step;p=(struct blob_attr *)((char *)p+step);
    }
    if(seen!=31||source>2)return NV_LOG_INVALID;
    enum nv_log_parse r=nv_log_parse_event(id,prio,source==0,msg,len,out);
    if(r==NV_LOG_FILTERED)*out=(struct nv_log_event){.id=id,.severity=NV_LOG_FILTERED_RECORD};
    return r;
}
/* logd read RPC passes an FD. Explicit lines=0 means no history replay.
 * This helper is exec-only; setup has a bounded RPC deadline and parent
 * owns kill/reap even if logd never returns a byte. Raw records stay in
 * this helper's bounded stack, never in the main spool or an argv. */
bool nv_log_feed(const char *socket_path){
    if(!socket_path||socket_path[0]!='/'||strnlen(socket_path,108)>=108)return false;
    struct ubus_context *ctx=ubus_connect(socket_path);if(!ctx)return false;
    uint32_t id;int fd=-1;bool ok=false;
    if(!ubus_lookup_id(ctx,"log",&id)){
        struct blob_buf b={0};blob_buf_init(&b,0);
        if(b.head&&!blobmsg_add_u8(&b,"stream",1)&&!blobmsg_add_u8(&b,"oneshot",0)&&!blobmsg_add_u32(&b,"lines",0)){
            struct ubus_request req={0};
            if(!ubus_invoke_async(ctx,id,"read",b.head,&req)){
                req.priv=&fd;req.fd_cb=got_fd;
                ok=!ubus_complete_request(ctx,&req,1000)&&fd>=0;
            }
        }
        blob_buf_free(&b);
    }
    ubus_free(ctx);
    if(!ok){if(fd>=0)close(fd);return false;}
    /* A received FD may inherit nonblocking mode. Child must wait
     * without spinning; parent can interrupt it immediately. */
    int flags=fcntl(fd,F_GETFL);if(flags<0||fcntl(fd,F_SETFL,flags&~O_NONBLOCK)<0){close(fd);return false;}
    struct nv_log_event ready={.severity=NV_LOG_READY_RECORD};
    if(!transfer(STDOUT_FILENO,&ready,sizeof ready,true)){close(fd);return false;}
    union {struct blob_attr a;unsigned char bytes[8192];} frame;
    while(transfer(fd,frame.bytes,sizeof(struct blob_attr),false)){
        size_t n=blob_raw_len(&frame.a);
        if(n<sizeof(struct blob_attr)||n>sizeof frame.bytes)break;
        if(!transfer(fd,frame.bytes+sizeof(struct blob_attr),n-sizeof(struct blob_attr),false))break;
        struct nv_log_event event={0};
        enum nv_log_parse r=decode(&frame.a,n,&event);
        memset(frame.bytes,0,n);
        if(r==NV_LOG_INVALID)break;
        if(!transfer(STDOUT_FILENO,&event,sizeof event,true))break;
    }
    close(fd);return false;
}
