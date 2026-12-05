#define _GNU_SOURCE
#include "discovery.h"
#include "service-roots.h"
#include "routing.h"
#include "services.h"
#include "clock.h"
#include <libubus.h>
#include <libubox/blobmsg.h>
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>

static unsigned calls,role_calls[3];
static bool slow;
static bool stable;
static unsigned lan_calls;
static int handler(struct ubus_context *ctx,struct ubus_object *obj,struct ubus_request_data *req,const char *method,struct blob_attr *msg){
    (void)method;(void)msg;
    struct blob_buf b={0};blob_buf_init(&b,0);
    if(!strcmp(obj->name,"network.interface.lan")){
        unsigned n=lan_calls++;
        if(slow){if(++role_calls[2]%2==0)usleep(350000);blobmsg_add_u8(&b,"up",0);ubus_send_reply(ctx,req,b.head);blob_buf_free(&b);return 0;}
        // Six sweeps: malformed, positively absent, known alias,
        // changed-to-alias, unreadable device, independent valid LAN.
        if(n<2)blobmsg_add_string(&b,"up","invalid");
        else if(n<4)blobmsg_add_u8(&b,"up",0);
        else{
            blobmsg_add_u8(&b,"up",1);
            const char *dev=n<6||n==7?"eth2":n<8?"eth3":n<10?"no-lan":"eth0";
            blobmsg_add_string(&b,"l3_device",dev);
        }
        ubus_send_reply(ctx,req,b.head);blob_buf_free(&b);return 0;
    }
    bool usb=!strcmp(obj->name,"network.interface.usbwan");
    if(slow&&++role_calls[usb?1:0]%2==0)usleep(350000);
    bool extra1=!strcmp(obj->name,"network.interface.backup_1");
    bool extra2=!strcmp(obj->name,"network.interface.backup_2");
    bool alias=!strcmp(obj->name,"network.interface.backup_alias");
    blobmsg_add_u8(&b,"up",1);
    const char *device=extra1||alias?"eth2":extra2?"eth3":usb?"usb0":"eth0";
    // On second WAN query, netifd changed its mapping during the sweep.
    if(!slow&&!usb&&!extra1&&!extra2&&!alias&&++calls>=2&&!stable)device="eth1";
    blobmsg_add_string(&b,"l3_device",device);
    blobmsg_add_string(&b,"private_fixture","192.0.2.55");
    ubus_send_reply(ctx,req,b.head);blob_buf_free(&b);return 0;
}
static int service_handler(struct ubus_context *ctx,struct ubus_object *obj,struct ubus_request_data *req,const char *method,struct blob_attr *msg){
    (void)obj;(void)method;(void)msg;
    struct blob_buf b={0};blob_buf_init(&b,0);
    void *service=blobmsg_open_table(&b,"dnsmasq"),*instances=blobmsg_open_table(&b,"instances"),*instance=blobmsg_open_table(&b,"main");
    blobmsg_add_u32(&b,"pid",42);blobmsg_add_u8(&b,"running",1);
    blobmsg_add_string(&b,"command","nxd_private_fixture_must_not_escape");
    blobmsg_close_table(&b,instance);blobmsg_close_table(&b,instances);blobmsg_close_table(&b,service);
    service=blobmsg_open_table(&b,"cake-autorate");instances=blobmsg_open_table(&b,"instances");instance=blobmsg_open_table(&b,"primary");
    blobmsg_add_u8(&b,"running",1);
    blobmsg_close_table(&b,instance);blobmsg_close_table(&b,instances);blobmsg_close_table(&b,service);
    void *ad=blobmsg_open_table(&b,"adblock-fast"),*data=blobmsg_open_table(&b,"data");
    blobmsg_add_string(&b,"status","statusStarting");blobmsg_close_table(&b,data);blobmsg_close_table(&b,ad);
    ubus_send_reply(ctx,req,b.head);blob_buf_free(&b);return 0;
}
static const struct ubus_method service_methods[]={UBUS_METHOD_NOARG("list",service_handler)};
static struct ubus_object_type service_type=UBUS_OBJECT_TYPE("service-fixture",service_methods);
static struct ubus_object service={.name="service",.type=&service_type,.methods=service_methods,.n_methods=1};
static int routes_handler(struct ubus_context *ctx,struct ubus_object *obj,struct ubus_request_data *req,const char *method,struct blob_attr *msg){
    (void)obj;(void)method;(void)msg;
    struct blob_buf b={0};blob_buf_init(&b,0);
    void *interfaces=blobmsg_open_array(&b,"interface");
    const char *const names[]={"wg0","lan","wan","backup"};
    const char *const protocols[]={"wireguard","static","pppoe","dhcp"};
    for(unsigned i=0;i<4;i++){
        void *row=blobmsg_open_table(&b,NULL);
        blobmsg_add_string(&b,"interface",names[i]);blobmsg_add_string(&b,"proto",protocols[i]);
        blobmsg_add_u8(&b,"up",1);blobmsg_add_u32(&b,"uptime",10);
        blobmsg_add_string(&b,"l3_device",i==0?"wg0":"eth0");
        void *routes=blobmsg_open_array(&b,"route");
        if(i>=2){
            void *r=blobmsg_open_table(&b,NULL);blobmsg_add_string(&b,"target","0.0.0.0");blobmsg_add_u32(&b,"mask",0);
            blobmsg_add_string(&b,"nexthop","192.0.2.55");blobmsg_close_table(&b,r);
        }
        blobmsg_close_array(&b,routes);blobmsg_close_table(&b,row);
    }
    blobmsg_close_array(&b,interfaces);ubus_send_reply(ctx,req,b.head);blob_buf_free(&b);return 0;
}
static const struct ubus_method routing_methods[]={UBUS_METHOD_NOARG("dump",routes_handler)};
static struct ubus_object_type routing_type=UBUS_OBJECT_TYPE("routing-fixture",routing_methods);
static struct ubus_object routing={.name="network.interface",.type=&routing_type,.methods=routing_methods,.n_methods=1};
static const struct ubus_method methods[]={UBUS_METHOD_NOARG("status",handler)};
static struct ubus_object_type type=UBUS_OBJECT_TYPE("fixture",methods);
static struct ubus_object wan={.name="network.interface.wan",.type=&type,.methods=methods,.n_methods=1};
static struct ubus_object usb={.name="network.interface.usbwan",.type=&type,.methods=methods,.n_methods=1};
static struct ubus_object extra1={.name="network.interface.backup_1",.type=&type,.methods=methods,.n_methods=1};
static struct ubus_object extra2={.name="network.interface.backup_2",.type=&type,.methods=methods,.n_methods=1};
static struct ubus_object alias={.name="network.interface.backup_alias",.type=&type,.methods=methods,.n_methods=1};
static struct ubus_object lan={.name="network.interface.lan",.type=&type,.methods=methods,.n_methods=1};
static void lan_client(const char *bus,int net){
    struct nv_uplink_config scopes={.enabled=true,.count=2};
    strcpy(scopes.scopes[0].interface,"backup_1");
    strcpy(scopes.scopes[1].interface,"backup_2");
    for(unsigned i=0;i<2;i++)assert(snprintf(scopes.scopes[i].id,sizeof scopes.scopes[i].id,"uplink:%032u",i+1)==39);
    const size_t expected[]={0,2,1,0,0,3};
    const bool complete[]={false,true,false,false,false,true};
    struct nv_links previous={0},current;
    for(unsigned i=0;i<6;i++){
        assert(nv_discover_scoped_links(bus,net,&scopes,&current));
        assert(nv_uplink_config_equal(&scopes,&current.uplinks));
        assert(current.count==expected[i]&&current.discovery_complete==complete[i]);
        if(i==2)assert(current.rows[0].role==NV_UPLINK1);
        if(i){
            // Use exact bounded timestamps and identities; no interval
            // may bridge unknown LAN or a removed ambiguous alias.
            struct nv_traffic t;
            current.source_ms=10000u+(uint64_t)i*10000u;
            assert(nv_traffic_measure(&previous,&current,&t));
            assert(!t.combined_valid&&!t.rx_valid&&!t.tx_valid);
        }
        current.source_ms=10000u+(uint64_t)i*10000u;
        previous=current;
    }
    // Positive independent LAN is stable from here on.
    assert(nv_discover_scoped_links(bus,net,&scopes,&current)&&current.count==3&&current.discovery_complete);
    current.source_ms=previous.source_ms+10000;
    struct nv_traffic t;
    assert(nv_traffic_measure(&previous,&current,&t)&&t.combined_valid&&t.rx_valid&&t.tx_valid);
    puts("PASS dynamic LAN malformed/positive absent/known alias/remap/unreadable/independent and no interval across uncertainty");
}
int main(int argc,char **argv){
    assert(argc==4);
    if(!strcmp(argv[1],"server")||!strcmp(argv[1],"stable-server")||!strcmp(argv[1],"lan-server")||!strcmp(argv[1],"slow-server")){
        bool lan_test=!strcmp(argv[1],"lan-server");
        slow=!strcmp(argv[1],"slow-server");
        stable=slow||lan_test||!strcmp(argv[1],"stable-server");
        assert(!uloop_init());
        struct ubus_context *ctx=ubus_connect(argv[2]);assert(ctx);
        assert(!ubus_add_object(ctx,&wan)&&!ubus_add_object(ctx,&usb)&&!ubus_add_object(ctx,&extra1)&&!ubus_add_object(ctx,&extra2)&&!ubus_add_object(ctx,&alias)&&!ubus_add_object(ctx,&service)&&!ubus_add_object(ctx,&routing));
        if(lan_test||slow)assert(!ubus_add_object(ctx,&lan));
        ubus_add_uloop(ctx);
        int f=open(argv[3],O_WRONLY|O_CREAT|O_EXCL,0600);assert(f>=0&&!close(f));
        uloop_run();ubus_free(ctx);uloop_done();return 0;
    }
    assert(!strcmp(argv[1],"client")||!strcmp(argv[1],"lan-client"));
    int net=open(argv[3],O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(net>=0);
    if(!strcmp(argv[1],"lan-client")){lan_client(argv[2],net);assert(!close(net));return 0;}
    struct nv_links links;
    assert(nv_discover_links(argv[2],net,&links)&&!links.discovery_complete&&links.count==1);
    assert(links.rows[0].role==NV_USBWAN&&!strcmp(links.rows[0].name,"usb0")&&links.rows[0].rx==9007199254740993ULL);
    assert(links.source_ms>0);
    struct nv_uplink_config scopes={.enabled=true,.count=4};
    const char *const logical[]={"backup_1","backup_alias","backup_2","missing"};
    for(unsigned i=0;i<4;i++){
        strcpy(scopes.scopes[i].interface,logical[i]);
        assert(snprintf(scopes.scopes[i].id,sizeof scopes.scopes[i].id,"uplink:%032u",i+1)==39);
    }
    assert(nv_discover_scoped_links(argv[2],net,&scopes,&links));
    assert(links.uplinks.count==4&&!links.discovery_complete&&links.count==1);
    assert(links.rows[0].role==NV_UPLINK2&&!strcmp(links.rows[0].name,"eth3"));
    assert(nv_discover_scoped_links("/no-such-fixture-ubus",net,&scopes,&links));
    assert(links.uplinks.count==4&&!links.discovery_complete&&!links.count);
    scopes.count=0;
    assert(nv_discover_scoped_links(argv[2],net,&scopes,&links));
    assert(links.uplinks.enabled&&!links.uplinks.count&&!links.count);
    puts("PASS dynamic private ubus alias refusal, missing scope, unavailable bus and explicit empty membership");
    struct nv_service_roots roots;
    assert(nv_service_roots(argv[2],net,&roots)&&roots.count==1&&roots.row[0].pid==42&&!strcmp(roots.row[0].name,"dnsmasq")&&roots.row[0].start==7);
    struct nv_mem_capture mem;
    assert(nv_capture_task_memory(net,true,&mem)&&mem.available&&mem.count==1&&mem.row[0].pid==42);
    assert(mem.row[0].v[NV_TASK_RSS]==100&&mem.row[0].v[NV_TASK_PSS]==20&&mem.row[0].v[NV_TASK_USS]==5);
    assert(nv_capture_task_memory(net,false,&mem)&&mem.count==1&&mem.row[0].present==1);
    struct nv_routing r;
    assert(nv_capture_routing(argv[2],net,net,&r)&&r.route_ok&&r.total==3&&r.reported==3&&r.link_ok&&r.link_total==1);
    assert(!strcmp(r.route[0].name,"wan")&&!strcmp(r.route[1].name,"wg0")&&!strcmp(r.route[2].name,"backup"));
    assert(r.route[0].flags&(1u<<NV_ROUTE_DEFAULT4));
    assert(r.link[0].counts[0]==9007199254740993ULL&&r.link[0].have_speed&&r.link[0].speed==1000);
    puts("PASS private netifd routing dump, default candidates and standard link errors");
    struct nv_services svc;
    assert(nv_capture_services(argv[2],net,&svc)&&svc.query_ok&&svc.flag[0]==NV_SERVICE_RUNNING&&svc.flag[1]==NV_SERVICE_STOPPED);
    assert(svc.flag[2]==NV_SERVICE_MISSING&&svc.adblock==NV_ADBLOCK_TRANSITION&&svc.flag[10]==NV_SERVICE_UNKNOWN&&svc.flag[NV_SERVICE_CAKE_AUTORATE]==NV_SERVICE_RUNNING);
    assert(nv_capture_services("/no-fixture-service-bus",net,&svc)&&!svc.query_ok&&svc.flag[0]==NV_SERVICE_UNKNOWN&&svc.flag[1]==NV_SERVICE_UNKNOWN&&svc.flag[NV_SERVICE_CAKE_AUTORATE]==NV_SERVICE_UNKNOWN);
    puts("PASS native private procd service states, missing/stopped/unknown and transition");
    // Disposable local bus fixture: a listening socket whose test peer
    // deliberately supplies no response. No running router bus is touched.
    struct sockaddr_un addr={.sun_family=AF_UNIX};
    int z=snprintf(addr.sun_path,sizeof addr.sun_path,"%s.stall",argv[2]);
    assert(z>0&&(size_t)z<sizeof addr.sun_path);
    int listener=socket(AF_UNIX,SOCK_STREAM|SOCK_CLOEXEC|SOCK_NONBLOCK,0);
    assert(listener>=0&&!bind(listener,(struct sockaddr *)&addr,sizeof addr)&&!listen(listener,4));
    uint64_t start,finish;
    assert(nv_boot_ms(&start));
    assert(nv_capture_routing(addr.sun_path,net,net,&r)&&!r.route_ok&&r.link_ok&&r.link_total==1);
    assert(nv_boot_ms(&finish)&&finish>=start+1500&&finish<start+4500);
    int peer=accept(listener,NULL,NULL);assert(peer>=0&&!close(peer));
    assert(waitpid(-1,NULL,WNOHANG)==-1&&errno==ECHILD);
    assert(nv_boot_ms(&start));
    assert(nv_capture_services(addr.sun_path,net,&svc)&&!svc.query_ok&&svc.flag[0]==NV_SERVICE_UNKNOWN&&svc.flag[1]==NV_SERVICE_UNKNOWN);
    assert(svc.firewall==NV_NFT_UNKNOWN&&svc.flag[9]==NV_SERVICE_UNKNOWN);
    assert(nv_boot_ms(&finish)&&finish>=start+1500&&finish<start+4500);
    peer=accept(listener,NULL,NULL);assert(peer>=0&&!close(peer));
    assert(waitpid(-1,NULL,WNOHANG)==-1&&errno==ECHILD);
    assert(!close(listener)&&!unlink(addr.sun_path));
    puts("PASS stalled private bus deadline, worker reaping and independent link/firewall sources");
    assert(!close(net));
    puts("PASS private procd service roots, real proc fixture and RSS-only capture");
    puts("PASS native ubus double-sweep mapping change, missing LAN, surviving exact USB counters");
    return 0;
}
