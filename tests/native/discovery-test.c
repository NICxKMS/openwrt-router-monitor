#define _GNU_SOURCE
#include "discovery.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static unsigned calls,role_calls[3];
static bool slow;
static int handler(struct ubus_context *ctx,struct ubus_object *obj,struct ubus_request_data *req,const char *method,struct blob_attr *msg){
    (void)method;(void)msg;
    struct blob_buf b={0};blob_buf_init(&b,0);
    bool usb=!strcmp(obj->name,"network.interface.usbwan");
    bool lan=!strcmp(obj->name,"network.interface.lan");
    if(slow&&++role_calls[lan?2:usb?1:0]%2==0)usleep(350000);
    blobmsg_add_u8(&b,"up",!lan);
    const char *device=usb?"usb0":"eth0";
    // On second WAN query, netifd changed its mapping during the sweep.
    if(!slow&&!usb&&++calls>=2)device="eth1";
    if(!lan)blobmsg_add_string(&b,"l3_device",device);
    blobmsg_add_string(&b,"private_fixture","192.0.2.55");
    ubus_send_reply(ctx,req,b.head);blob_buf_free(&b);return 0;
}
static const struct ubus_method methods[]={UBUS_METHOD_NOARG("status",handler)};
static struct ubus_object_type type=UBUS_OBJECT_TYPE("fixture",methods);
static struct ubus_object wan={.name="network.interface.wan",.type=&type,.methods=methods,.n_methods=1};
static struct ubus_object usb={.name="network.interface.usbwan",.type=&type,.methods=methods,.n_methods=1};
static struct ubus_object lan={.name="network.interface.lan",.type=&type,.methods=methods,.n_methods=1};
int main(int argc,char **argv){
    assert(argc==4);
    if(!strcmp(argv[1],"server")||!strcmp(argv[1],"slow-server")){
        slow=!strcmp(argv[1],"slow-server");
        assert(!uloop_init());
        struct ubus_context *ctx=ubus_connect(argv[2]);assert(ctx);
        assert(!ubus_add_object(ctx,&wan)&&!ubus_add_object(ctx,&usb));
        if(slow)assert(!ubus_add_object(ctx,&lan));
        ubus_add_uloop(ctx);
        int f=open(argv[3],O_WRONLY|O_CREAT|O_EXCL,0600);assert(f>=0&&!close(f));
        uloop_run();ubus_free(ctx);uloop_done();return 0;
    }
    assert(!strcmp(argv[1],"client"));
    int net=open(argv[3],O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(net>=0);
    struct nv_links links;
    assert(nv_discover_links(argv[2],net,&links)&&!links.discovery_complete&&links.count==1);
    assert(links.rows[0].role==NV_USBWAN&&!strcmp(links.rows[0].name,"usb0")&&links.rows[0].rx==9007199254740993ULL);
    assert(links.source_ms>0);
    assert(!close(net));
    puts("PASS native ubus double-sweep mapping change, missing LAN, surviving exact USB counters");
    return 0;
}
