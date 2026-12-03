#define _GNU_SOURCE
#include "daemon.h"
#include "scope.h"
#include "clock.h"
#include "discovery.h"
#include "core-wire.h"
#include "event.h"
#include <fcntl.h>
#include <inttypes.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

/* Test-only source-shaped replies. The production driver, wire builder,
 * journals, child supervision and HTTPS helper remain unmodified. */
static int fixture_capture(int argc,char **argv){
    // Test-only source-shaped traffic helper for the actual daemon HUP
    // configuration boundary. Real netifd discovery is tested separately.
    if(argc>=6&&!strcmp(argv[1],"traffic")){
        struct nv_link_reply captured={0};
        struct nv_links links={0};
        if(argc>6){
            assert(argc>=7&&argc<=7+2*NV_UPLINK_MAX&&!strcmp(argv[6],"--scopes")&&!( (argc-7)%2));
            links.uplinks.enabled=true;links.uplinks.count=(size_t)(argc-7)/2;
            for(size_t i=0;i<links.uplinks.count;i++){
                struct nv_uplink_scope *row=&links.uplinks.scopes[i];
                assert(strlen(argv[7+2*i])<sizeof row->interface&&strlen(argv[8+2*i])<sizeof row->id);
                strcpy(row->interface,argv[7+2*i]);strcpy(row->id,argv[8+2*i]);
            }
            assert(nv_uplink_config_valid(&links.uplinks));
        }
        assert(nv_boot_ms(&links.source_ms));
        links.count=links.uplinks.count;links.discovery_complete=true;
        for(size_t i=0;i<links.count;i++){
            struct nv_link *row=&links.rows[i];row->role=(enum nv_role)(NV_UPLINK0+i);row->ifindex=(uint32_t)i+1;
            int n=snprintf(row->name,sizeof row->name,"fixture%zu",i);assert(n>0&&(size_t)n<sizeof row->name);
            row->rx=links.source_ms;row->tx=links.source_ms*2;
        }
        captured.links=links;
        if(*argv[4])captured.clock_valid=nv_clock_at(argv[4],argv[5],links.source_ms,&captured.clock);
        assert(fwrite(&captured,sizeof captured,1,stdout)==1&&!fflush(stdout));return 0;
    }
    if(argc==6&&!strcmp(argv[1],"process-memory")){
        struct nv_memory_reply *r=calloc(1,sizeof *r);assert(r);
        r->memory.available=true;r->memory.count=r->memory.observed=NV_MEM_TASKS;
        for(unsigned i=0;i<NV_MEM_TASKS;i++){
            struct nv_task_mem *m=&r->memory.row[i];
            m->pid=i+2;m->ppid=1;m->start=i+100;m->present=1;m->v[NV_TASK_RSS]=50000;
            (void)snprintf(m->name,sizeof m->name,"fixture-task-%03u",i);
        }
        r->cgroups.attempted=true;r->cgroups.cores=4;r->cgroups.count=NV_CGROUP_ROWS;r->cgroups.discovered=NV_SERVICE_ROOTS;
        for(unsigned i=0;i<4;i++)r->cgroups.cpu[i]=(int32_t)i;
        // Wait for the sampler to observe this live helper during the
        // actual HTTPS hold. Never use an elapsed sleep as evidence.
        char ready[512];int n=snprintf(ready,sizeof ready,"%s/https-overlap-ready",argv[2]);
        assert(n>0&&(size_t)n<sizeof ready);
        uint64_t start,now;assert(nv_boot_ms(&start));
        while(access(ready,F_OK)!=0){
            assert(nv_boot_ms(&now)&&now>=start&&now-start<2500);
            usleep(10000);
        }
        assert(nv_boot_ms(&r->memory.source_ms));r->cgroups.source_ms=r->memory.source_ms;
        for(unsigned i=0;i<NV_CGROUP_ROWS;i++){
            struct nv_cgroup_row *m=&r->cgroups.row[i];
            (void)snprintf(m->name,sizeof m->name,"fixture-service-%03u-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",i);
            m->source_ms=m->cpu_ms=r->memory.source_ms;m->dev=1;m->ino=i+1;m->state=NV_CG_ACTIVE;
            m->present=(1u<<NV_CGROUP_FIELDS)-1;m->verified=2;m->memory_instances=2;
            for(unsigned j=0;j<NV_CGROUP_FIELDS;j++)m->v[j]=NV_JSON_INT_MAX;
        }
        assert(fwrite(r,sizeof *r,1,stdout)==1&&!fflush(stdout));free(r);return 0;
    }
    if(argc==3&&!strcmp(argv[1],"log-feed")){
        struct nv_log_event e={.severity=NV_LOG_READY_RECORD};
        assert(fwrite(&e,sizeof e,1,stdout)==1&&!fflush(stdout));
        e=(struct nv_log_event){.id=1,.severity=3,.service="kernel",.message="fixture live log"};
        assert(fwrite(&e,sizeof e,1,stdout)==1&&!fflush(stdout));
        for(;;)pause();
    }
    return 2;
}
static int seed(const char *root){
    char path[512];int n=snprintf(path,sizeof path,"%s/state",root);
    assert(n>0&&(size_t)n<sizeof path&&!mkdir(path,0700));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    struct nv_policy policy[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){policy[i]=nv_default(i+1);policy[i].enabled=i==1;}
    policy[1].sample_s=5;
    struct nv_scope scope;uint64_t now;
    assert(!setenv("NICX_FIXTURE_BOOT_OFFSET","1",1));
    assert(nv_boot_ms(&now)&&now>700000); /* fixture clock, never host age */
    uint64_t first=(now-650000)/5000*5000;
    assert(nv_scope_open(&scope,fd,"https://fixture.invalid","12345678-1234-4123-8123-123456789abc",
        "11111111-1111-4111-8111-111111111111",policy,first));
    struct nv_spool *q=&scope.spool;
    size_t ordinary=(NV_SPOOL_BYTES-NV_SPOOL_RESERVE)/q->page,critical=NV_SPOOL_RESERVE/q->page;
    for(size_t i=0;i<ordinary;i++){
        struct nv_work w;uint64_t ms=first+i*5000;
        assert(nv_runtime_dispatch(&scope.runtime,ms,false,&w)&&w.jobs[1].code==2);
        const struct nv_job *job=&w.jobs[1];
        struct nv_memory m={.value={444272,144192},.present={true,true}};
        struct nv_meta meta={job->seq,job->revision,ms,NULL};char json[1025];size_t len;
        assert(nv_wire_memory(&meta,&m,json,sizeof json,&len));
        assert(nv_spool_put(q,2,job->seq,job->revision,ms,ms,json,len)==NV_SPOOL_STORED);
        assert(nv_runtime_complete(&scope.runtime,job,true));
    }
    for(size_t i=0;i<critical;i++){
        uint64_t seq;assert(nv_spool_reserve_event(q,20,&seq));
        char message[801];memset(message,'a',sizeof message-1);message[sizeof message-1]=0;
        char json[1536];uint64_t ms=first+i*5000;
        n=snprintf(json,sizeof json,"{\"stream\":\"critical\",\"seq\":%" PRIu64 ",\"policy_revision\":1,\"source_ms\":%" PRIu64 ",\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"severity\":3,\"service\":\"kernel\",\"message\":\"%s\"}}",seq,ms,message);
        assert(n>0&&(size_t)n<sizeof json);
        assert(nv_spool_put(q,20,seq,1,ms,ms,json,(size_t)n)==NV_SPOOL_STORED);
    }
    char batch[37];assert(nv_random_uuid(batch)&&nv_spool_seal(q,batch,now,false,NV_SPOOL_ITEMS)==NV_SPOOL_STORED);
    assert(nv_spool_allocated(q)==NV_SPOOL_BYTES&&nv_spool_audit(q));
    printf("SEED queue=%zu items=%zu pending=%u\n",nv_spool_allocated(q),q->state.count,q->state.batch_length);
    nv_scope_close(&scope);assert(!close(fd));return 0;
}
static int inspect_memory_reply(void){
    struct nv_memory_reply *r=calloc(1,sizeof *r);assert(r);
    assert(fread(r,1,sizeof *r,stdin)==sizeof *r&&fgetc(stdin)==EOF&&!ferror(stdin));
    assert(r->memory.available&&r->memory.count==NV_MEM_TASKS&&r->memory.observed==NV_MEM_TASKS);
    for(unsigned i=0;i<NV_MEM_TASKS;i++){
        const struct nv_task_mem *m=&r->memory.row[i];
        assert(m->pid==10000+i&&m->ppid==1&&m->start==100+i);
        assert((m->present&7)==7&&m->v[NV_TASK_RSS]==1000+i&&m->v[NV_TASK_PSS]==500&&m->v[NV_TASK_USS]==320);
        char name[65];int n=snprintf(name,sizeof name,"fixture-%03u-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",i);
        assert(n>0&&(size_t)n<sizeof name&&!strcmp(m->name,name));
    }
    struct nv_meta meta={.seq=1,.revision=1,.source_ms=r->memory.source_ms};
    char wire[16385];size_t len;
    assert(nv_wire_task_memory(&meta,r,wire,sizeof wire,&len));
    assert(fwrite(wire,1,len,stdout)==len&&putchar('\n')!=EOF&&!fflush(stdout));
    free(r);return 0;
}
int main(int argc,char **argv){
    if(argc==4&&!strcmp(argv[1],"consent")){
        assert(nv_daemon_fixture_consent(argv[2],argv[3]));
        puts("PASS daemon authorization callback withdraws buffered logs before re-enable and retains uninterrupted consent");
        return 0;
    }
    if(argc==2&&!strcmp(argv[1],"--inspect-memory-reply"))return inspect_memory_reply();
    if(argc==3&&!strcmp(argv[1],"--seed")){umask(077);return seed(argv[2]);}
    if(argc>1&&argv[1][0]!='/')return fixture_capture(argc,argv);
    assert(argc==2||argc==3||argc==4);
    umask(077);
    char config[512],state[512],credentials[512],proc[512];
    assert(snprintf(config,sizeof config,"%s/config",argv[1])>0);
    assert(snprintf(state,sizeof state,"%s/state",argv[1])>0);
    assert(snprintf(credentials,sizeof credentials,"%s/credentials",argv[1])>0);
    assert(snprintf(proc,sizeof proc,"%s/proc",argv[1])>0);
    const struct nv_daemon_paths p={.config=config,.state=state,.credentials=credentials,.proc=proc,.boot_dir=proc,
        .zone=proc,.netfilter=proc,.overlay=proc,.tmp=proc,.capture_helper=argc==4?argv[3]:"/no-fixture-capture",
        .http_helper=argc>=3?argv[2]:"/no-fixture-http",.ubus_socket="/no-fixture-bus",.net_class="/no-fixture-net",.inventory_root=argv[1]};
    return nv_daemon_run(&p);
}
