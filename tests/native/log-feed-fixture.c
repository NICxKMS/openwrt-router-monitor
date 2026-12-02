#define _GNU_SOURCE
#include "event.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static void send_record(int fd,uint32_t id,uint32_t priority,uint32_t source,const char *msg){
    struct blob_buf b={0};blob_buf_init(&b,0);
    assert(b.head&&!blobmsg_add_string(&b,"msg",msg)&&!blobmsg_add_u32(&b,"id",id)&&
        !blobmsg_add_u32(&b,"priority",priority)&&!blobmsg_add_u32(&b,"source",source)&&!blobmsg_add_u64(&b,"time",123));
    size_t n=blob_raw_len(b.head);
    assert(n<4096&&write(fd,b.head,n)==(ssize_t)n);
    blob_buf_free(&b);
}
static int read_handler(struct ubus_context *ctx,struct ubus_object *obj,struct ubus_request_data *req,const char *method,struct blob_attr *msg){
    (void)obj;(void)method;
    static const struct blobmsg_policy policy[]={{.name="stream",.type=BLOBMSG_TYPE_BOOL},{.name="oneshot",.type=BLOBMSG_TYPE_BOOL},{.name="lines",.type=BLOBMSG_TYPE_INT32}};
    struct blob_attr *tb[3]={0};
    assert(msg&&blob_len(msg)<4096&&!blobmsg_parse(policy,3,tb,blob_data(msg),(unsigned)blob_len(msg))&&tb[0]&&tb[1]&&tb[2]);
    assert(blobmsg_get_bool(tb[0])&&!blobmsg_get_bool(tb[1])&&!blobmsg_get_u32(tb[2]));
    int p[2];assert(!pipe(p));
    send_record(p[1],1,3,0,"Out of memory: Killed process 42");
    send_record(p[1],2,5,1,"dnsmasq[42]: query[A] private.example");
    send_record(p[1],3,5,2,"logd: internal fixture");
    send_record(p[1],4,5,1,"netifd: peer 192.0.2.55");
    assert(!close(p[1]));ubus_request_set_fd(ctx,req,p[0]);return 0;
}
static const struct ubus_method methods[]={UBUS_METHOD_NOARG("read",read_handler)};
static struct ubus_object_type type=UBUS_OBJECT_TYPE("log-fixture",methods);
static struct ubus_object object={.name="log",.type=&type,.methods=methods,.n_methods=1};
bool nv_log_feed(const char *socket_path);
int main(int argc,char **argv){
    if(argc==4&&!strcmp(argv[1],"server")){
        assert(!uloop_init());
        struct ubus_context *ctx=ubus_connect(argv[2]);assert(ctx&&!ubus_add_object(ctx,&object));
        ubus_add_uloop(ctx);
        int fd=open(argv[3],O_CREAT|O_EXCL|O_WRONLY|O_CLOEXEC,0600);assert(fd>=0&&!close(fd));
        uloop_run();ubus_free(ctx);uloop_done();return 0;
    }
    if(argc==3&&!strcmp(argv[1],"feed"))return nv_log_feed(argv[2])?0:1;
    assert(argc==3&&!strcmp(argv[1],"check"));
    FILE *f=fopen(argv[2],"rb");assert(f);
    struct nv_log_event rows[5];
    assert(fread(rows,sizeof rows[0],5,f)==5&&fgetc(f)==EOF&&!fclose(f));
    assert(rows[0].severity==NV_LOG_READY_RECORD);
    assert(rows[1].id==1&&rows[1].severity==3&&!strcmp(rows[1].service,"kernel")&&strstr(rows[1].message,"Out of memory"));
    assert(rows[2].id==2&&rows[2].severity==NV_LOG_FILTERED_RECORD&&!rows[2].message[0]);
    assert(rows[3].id==3&&!strcmp(rows[3].service,"logd")&&!strcmp(rows[3].message,"internal fixture"));
    assert(rows[4].id==4&&!strcmp(rows[4].message,"peer [address]"));
    puts("PASS private ubus logd FD transfer, no history request, kernel/syslog/internal records, DNS filtering and address redaction");
    return 0;
}
