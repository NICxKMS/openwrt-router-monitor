#define _GNU_SOURCE
#include "pressure.h"
#include "discovery.h"
#include "child.h"
#include "process-cpu.h"
#include "service-roots.h"
#include "package-graph.h"
#include "routing.h"
#include "services.h"
#include "connectivity.h"
#include "hardware.h"
#include "qdisc.h"
#include "wifi.h"
#include "qualcomm.h"
#include "package-inventory.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

_Static_assert(sizeof(struct nv_memory_reply)<=NV_CHILD_BYTES,"memory reply exceeds pipe bound");
_Static_assert(sizeof(struct nv_tasks)<=NV_CHILD_BYTES,"task reply exceeds pipe bound");
_Static_assert(sizeof(struct nv_pressure)<=NV_CHILD_BYTES,"pressure reply exceeds pipe bound");
_Static_assert(sizeof(struct nv_link_reply)<=NV_CHILD_BYTES,"link reply exceeds pipe bound");
_Static_assert(sizeof(struct nv_hardware)<=NV_CHILD_BYTES,"hardware reply exceeds pipe bound");
_Static_assert(sizeof(struct nv_wifi)<=NV_CHILD_BYTES,"wifi reply exceeds pipe bound");
/* Allocate only the selected capture workspace. In particular, the
 * persistent log-feed and lightweight traffic helper never reserve it. */
static bool reply(const void *p,size_t len){
    const char *s=p;
    while(len){
        ssize_t n=write(STDOUT_FILENO,s,len);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)return false;
        s+=n;len-=(size_t)n;
    }
    return true;
}
static bool reservation_id(void *arg,const char *node,char id[29]){return nv_wifi_reservation_id(arg,node,id);}
static int directory(const char *p){return open(p,O_RDONLY|O_DIRECTORY|O_CLOEXEC);}
#ifndef NV_CAPTURE_NO_UBUS
bool nv_log_feed(const char *socket_path);
#endif
int main(int argc,char **argv){
    if(argc==3&&!strcmp(argv[1],"provision-salt"))
        return nv_wifi_provision_salt(argv[2])?0:1;
#ifndef NV_CAPTURE_NO_UBUS
    if(argc==3&&!strcmp(argv[1],"log-feed"))return nv_log_feed(argv[2])?0:1;
#endif
    if(argc==2&&!strcmp(argv[1],"packages")){
        struct nv_diag_reply r;
        return nv_package_inventory_capture("/lib/apk/db/installed",&r)&&reply(&r,sizeof r)?0:1;
    }
    if(argc==4&&!strcmp(argv[1],"qualcomm")){
        enum nv_diag_kind kind=nv_diag_kind(argv[2]);
        if(kind!=NV_DIAG_PPE&&kind!=NV_DIAG_EDMA)return 2;
        int root=directory(argv[3]);struct nv_diag_reply r;
        bool ok=nv_diag_capture(kind,root,&r);
        if(root>=0)close(root);
        return ok&&reply(&r,sizeof r)?0:1;
    }
    if(argc==3&&!strcmp(argv[1],"process-cpu")){
        struct nv_tasks *tasks=calloc(1,sizeof *tasks);if(!tasks)return 1;
        int proc=directory(argv[2]);
        bool ok=nv_capture_tasks(proc,tasks);
        if(proc>=0)close(proc);
        ok=ok&&reply(tasks,sizeof *tasks);free(tasks);return ok?0:1;
    }
    if(argc==6&&!strcmp(argv[1],"process-memory")){
        if(strcmp(argv[3],"rss")&&strcmp(argv[3],"pss"))return 2;
        struct nv_memory_reply *result=calloc(1,sizeof *result);if(!result)return 1;
        int proc=directory(argv[2]);
#ifndef NV_CAPTURE_NO_UBUS
        if(nv_service_roots(argv[4],proc,&result->roots)&&nv_service_packages(argv[5],&result->roots))
            (void)nv_capture_package_graph(argv[5],&result->roots,&result->graph);
#endif
        int cg=directory("/sys/fs/cgroup");
        bool groups=nv_capture_cgroups(proc,cg,&result->roots,(uint32_t)getppid(),&result->cgroups);
        if(cg>=0)close(cg);
        bool ok=groups&&nv_capture_task_memory(proc,!strcmp(argv[3],"pss"),&result->memory);
        if(proc>=0)close(proc);
        ok=ok&&reply(result,sizeof *result);free(result);return ok?0:1;
    }
    if((argc==5||argc==7)&&!strcmp(argv[1],"routing")){
        int net=directory(argv[3]),sys=directory(argv[4]);struct nv_routing r={0};
#ifndef NV_CAPTURE_NO_UBUS
        bool ok=nv_capture_routing(argv[2],net,sys,&r);
        unsigned budget=4;
        if(ok&&argc==7)for(unsigned i=0;i<r.reported;i++){
            struct nv_route_row *row=&r.route[i];
            if(budget&&row->protocol==nv_route_protocol_code("wireguard")&&(row->flags&(1u<<NV_ROUTE_UP))&&row->device[0]){
                budget--;nv_wg_capture(row->device,argv[5],argv[6],&row->wg);
            }
        }
        // The routing and link source timestamps remain the original reads;
        // only the envelope is stamped when the combined capture finishes.
        if(ok)ok=nv_boot_ms(&r.completed_ms);
#else
        bool ok=nv_boot_ms(&r.source_ms)&&nv_capture_link_errors(net,sys,&r);
#endif
        if(net>=0)close(net);
        if(sys>=0)close(sys);
        return ok&&reply(&r,sizeof r)?0:1;
    }
    if((argc==4||argc==7||argc==8||argc==9||argc==10)&&!strcmp(argv[1],"services")){
        struct nv_services s={0};
#ifndef NV_CAPTURE_NO_UBUS
        int init=directory(argv[3]);
        bool ok=nv_capture_services(argv[2],init,&s);
        if(init>=0)close(init);
        if(argc>=9&&strcmp(argv[8],"0")&&strcmp(argv[8],"1"))return 2;
        if(argc>=9&&!strcmp(argv[8],"1")){
            if(ok&&s.flag[NV_SERVICE_CAKE_AUTORATE]!=NV_SERVICE_MISSING){
                nv_autorate_capture(&s.autorate);
                if(s.flag[NV_SERVICE_CAKE_AUTORATE]==NV_SERVICE_RUNNING)nv_autorate_log_capture(&s.autorate_log,&s.autorate_changes);
                else s.autorate_log.status=s.autorate_changes.status=NV_AL_UNAVAILABLE;
            }
        }else s.flag[NV_SERVICE_CAKE_AUTORATE]=NV_SERVICE_MISSING;
        if(argc==10&&strcmp(argv[9],"0")&&strcmp(argv[9],"1"))return 2;
        if(ok&&argc>=7){
            char *end=NULL;errno=0;unsigned long port=strtoul(argv[5],&end,10);
            if((strcmp(argv[4],"0")&&strcmp(argv[4],"1"))||errno||!end||*end||port>UINT32_MAX)return 2;
            ok=nv_adguard_capture_extended(!strcmp(argv[4],"1"),argc==10&&!strcmp(argv[9],"1"),(unsigned)port,argc>=8?argv[7]:"127.0.0.1",argv[6],&s.dns)&&nv_boot_ms(&s.completed_ms);
        }
#else
        bool ok=nv_boot_ms(&s.source_ms);
#endif
        return ok&&reply(&s,sizeof s)?0:1;
    }
    if(argc==7&&!strcmp(argv[1],"connectivity")){
        if((strcmp(argv[2],"0")&&strcmp(argv[2],"1"))||strlen(argv[3])>=16||strlen(argv[4])>=46)return 2;
        struct nv_probe_config cfg={.enabled=!strcmp(argv[2],"1")};
        memcpy(cfg.ipv4,argv[3],strlen(argv[3])+1);memcpy(cfg.ipv6,argv[4],strlen(argv[4])+1);
        int net=directory(argv[5]);struct nv_connectivity result;
        bool ok=nv_capture_connectivity(&cfg,net,argv[6],&result);
        if(net>=0)close(net);
        return ok&&reply(&result,sizeof result)?0:1;
    }
    if((argc==5||argc==6)&&!strcmp(argv[1],"hardware")){
        char *scratch=malloc(NV_PROC_SCRATCH_MAX);if(!scratch)return 1;
        int proc=directory(argv[2]),net=directory(argv[3]),freq=directory(argv[4]);struct nv_hardware result;
        bool ok=nv_capture_hardware(proc,net,freq,&result,scratch,NV_PROC_SCRATCH_MAX);
        if(ok){
            int block=directory("/sys/block"),dt=directory("/sys/firmware/devicetree/base");
            char salt[65]={0};
            bool have=nv_wifi_load_salt(argc==6?argv[5]:"/etc/nicx-telemetry",salt);
            nv_kmem_capture(proc,block,dt,scratch,NV_PROC_SCRATCH_MAX,have?reservation_id:NULL,salt,&result.memory);
            volatile char *wipe=salt;for(size_t i=0;i<sizeof salt;i++)wipe[i]=0;
            if(block>=0)close(block);
            if(dt>=0)close(dt);
            ok=nv_boot_ms(&result.memory_ms);result.completed_ms=result.memory_ms;
        }
        if(proc>=0)close(proc);
        if(net>=0)close(net);
        if(freq>=0)close(freq);
        free(scratch);return ok&&reply(&result,sizeof result)?0:1;
    }
    if(argc==3&&!strcmp(argv[1],"wifi")){
        struct nv_wifi w={0};
#ifdef NV_CAPTURE_NO_UBUS
        bool ok=nv_boot_ms(&w.source_ms);
#else
        bool ok=nv_capture_wifi(argv[2],&w);
#endif
        return ok&&reply(&w,sizeof w)?0:1;
    }
    if(argc==2&&!strcmp(argv[1],"qdiscs")){
        struct nv_qdiscs result={0};
#ifdef NV_CAPTURE_NO_UBUS
        result.status=NV_QDISC_UNAVAILABLE;
        bool ok=nv_boot_ms(&result.source_ms);
#else
        bool ok=nv_capture_qdiscs(&result);
#endif
        return ok&&reply(&result,sizeof result)?0:1;
    }
    if(argc==2&&!strcmp(argv[1],"pressure")){
        char *scratch=malloc(NV_PROC_SCRATCH_MAX);if(!scratch)return 1;
        int proc=directory("/proc"),psi=directory("/proc/pressure"),net=directory("/proc/net"),block=directory("/sys/block");
        struct nv_pressure result={0};
        bool ok=nv_capture_pressure(proc,psi,net,block,scratch,NV_PROC_SCRATCH_MAX,&result);
        if(proc>=0)close(proc);
        if(psi>=0)close(psi);
        if(net>=0)close(net);
        if(block>=0)close(block);
        free(scratch);return ok&&reply(&result,sizeof result)?0:1;
    }
#ifndef NV_CAPTURE_NO_UBUS
    if(argc>=6&&!strcmp(argv[1],"traffic")){
        struct nv_uplink_config config={0};
        if(argc!=6){
            if(argc<7||argc>7+2*NV_UPLINK_MAX||strcmp(argv[6],"--scopes")||(argc-7)%2)return 2;
            config.enabled=true;config.count=(size_t)(argc-7)/2;
            for(size_t i=0;i<config.count;i++){
                struct nv_uplink_scope *row=&config.scopes[i];
                if(strlen(argv[7+2*i])>=sizeof row->interface||strlen(argv[8+2*i])>=sizeof row->id)return 2;
                memcpy(row->interface,argv[7+2*i],strlen(argv[7+2*i])+1);
                memcpy(row->id,argv[8+2*i],strlen(argv[8+2*i])+1);
            }
        }
        if(!nv_uplink_config_valid(&config))return 2;
        int fd=directory(argv[3]);struct nv_link_reply links={0};
        bool ok=nv_discover_scoped_links_timed(argv[2],fd,&config,*argv[4]?argv[4]:NULL,argv[5],&links);
        if(fd>=0)close(fd);
        return ok&&reply(&links,sizeof links)?0:1;
    }
#endif
    return 2;
}
