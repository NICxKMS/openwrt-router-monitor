#define _GNU_SOURCE
#include "driver.h"
#include <assert.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char device[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char producer[]="22222222-2222-4222-8222-222222222222";
static struct nv_runtime r;
static struct nv_spool q;
static struct nv_driver d;
static struct uloop_timeout check,watchdog;
static unsigned stage;
static const unsigned streams[]={1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17};
static bool with_traffic;
static unsigned expected;
static bool enabled(unsigned code){return code!=3||with_traffic;}
static bool complete(void){
    if(nv_runtime_active(&r))return false;
    for(size_t i=0;i<sizeof streams/sizeof streams[0];i++)if(enabled(streams[i])&&!q.state.highwater[streams[i]-1])return false;
    return true;
}
static void expire(struct uloop_timeout *t){(void)t;assert(!"driver timeout");}
static void poll(struct uloop_timeout *t){
    (void)t;
    if(!stage&&complete()){
        struct nv_policy p[NV_PERIODIC_COUNT];
        for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=r.state.row[i].policy;p[i].enabled=false;}
        assert(nv_driver_reload(&d,p,(struct nv_offload){NV_OFF,NV_UNKNOWN}));
        stage=1;
    }
    if(stage==1&&q.state.pending){
        assert(!nv_runtime_active(&r));
        assert(q.state.count==expected+(with_traffic?1u:0u));
        for(size_t i=0;i<q.state.count;i++)assert(q.state.item[i].pinned&&q.state.item[i].revision==1);
        char body[NV_BATCH_BYTES];size_t n;
        assert(nv_spool_read_pending(&q,body,sizeof body,&n));
        assert(fwrite(body,1,n,stdout)==n&&putchar('\n')!=EOF);
        struct nv_health h;uint64_t now,oldest;
        assert(nv_boot_ms(&now));oldest=now;
        for(size_t i=0;i<q.state.count;i++)if(q.state.item[i].source<oldest)oldest=q.state.item[i].source;
        assert(nv_health_snapshot(&r,&q,false,now,&h));
        assert(h.queue_record_count==q.state.count&&h.queue_age_known&&h.queue_oldest_age_ms==now-oldest);
        // No private deletion while a matching item is ambiguous.
        assert(!nv_spool_privacy_purge(&q,1u<<3));
        char reply[4096];size_t used=0;
        int z=snprintf(reply,sizeof reply,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"items\":[",device,q.state.batch);
        assert(z>0);used=(size_t)z;
        for(size_t i=0;i<q.state.count;i++){
            const struct nv_spool_item *a=&q.state.item[i];
            z=snprintf(reply+used,sizeof reply-used,"%s{\"stream\":\"%s\",\"seq\":%" PRIu64 ",\"status\":\"stored\"}",i?",":"",nv_stream(a->code)->name,a->seq);
            assert(z>0&&(size_t)z<sizeof reply-used);used+=(size_t)z;
        }
        reply[used++]=']';reply[used++]='}';
        assert(nv_spool_receipt(&q,reply,used)&&!q.state.pending&&!q.state.count);
        assert(!nv_spool_receipt(&q,reply,used));
        assert(nv_health_snapshot(&r,&q,false,now,&h)&&!h.queue_record_count&&!h.queue_age_known);
        stage=2;nv_loop_stop(&d.loop);return;
    }
    assert(!uloop_timeout_set(&check,10));
}
static void file(int fd,const char *name,const char *text){
    int f=openat(fd,name,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);assert(f>=0);
    size_t n=strlen(text);assert(write(f,text,n)==(ssize_t)n&&!close(f));
}
int main(int argc,char **argv){
    assert(argc==2||argc==4);
    with_traffic=argc==4;expected=with_traffic?17u:16u;
    char path[]="/dev/shm/nicx-driver.XXXXXX";assert(mkdtemp(path));
    int root=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(root>=0);
    assert(!mkdirat(root,"runtime",0700)&&!mkdirat(root,"spool",0700)&&!mkdirat(root,"proc",0700));
    int rt=openat(root,"runtime",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    int sp=openat(root,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    int proc=openat(root,"proc",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(rt>=0&&sp>=0&&proc>=0);
    file(proc,"stat","cpu 100 0 50 200 0 0 0 0 0 0\ncpu0 100 0 50 200 0 0 0 0 0 0\n");
    file(proc,"loadavg","0.25 0.20 0.10 1/20 100\n");
    file(proc,"meminfo","MemTotal: 444272 kB\nMemAvailable: 144192 kB\n");
    file(proc,"temp","42000\n");
    file(proc,"nf_conntrack_count","0\n");file(proc,"nf_conntrack_max","65536\n");
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=nv_default(i+1);p[i].enabled=false;}
    for(size_t i=0;i<sizeof streams/sizeof streams[0];i++)p[streams[i]-1].enabled=enabled(streams[i]);
    uint64_t now;assert(nv_boot_ms(&now));
    // This fixture checks one co-due sweep, not elapsed cadence.
    // Choose a legal common interval whose next slot/publication is
    // safely beyond the watchdog, without sleeping near a boundary.
    uint32_t period=300;
    while(period>=120&&(uint64_t)period*1000-now%((uint64_t)period*1000)<12000)period--;
    assert(period>=120);
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i].sample_s=period;p[i].publish_s=period;}
    assert(nv_runtime_open(&r,rt,boot,producer,p,now,true));
    assert(nv_spool_open(&q,sp,device,boot,producer,true));
    // Independent ledgers, saturation and identity mismatches.
    struct nv_runtime rc=r;struct nv_spool qc=q;struct nv_health health;
    rc.state.row[1].skipped=3;rc.state.row[1].failed=2;
    qc.state.loss[1][NV_EVICTED]=4;qc.state.loss[1][NV_PRIVACY]=5;
    qc.state.loss[1][NV_REJECTED]=6;qc.state.loss[1][NV_QUARANTINED]=7;
    assert(nv_health_snapshot(&rc,&qc,true,now,&health));
    assert(health.skipped==3&&health.local_loss==18&&health.rejected==6&&health.adaptive);
    assert(!health.queue_record_count&&!health.queue_age_known);
    // A future source is unknown, not a negative or zero age.
    qc.state.count=2;qc.state.item[0].source=now;qc.state.item[0].pinned=true;
    qc.state.item[1].source=now+1;
    assert(nv_health_snapshot(&rc,&qc,false,now,&health)&&health.queue_record_count==2&&!health.queue_age_known);
    qc.state.count=0;
    rc.state.row[1].failed=NV_LOSS_MAX;
    assert(nv_health_snapshot(&rc,&qc,false,now,&health)&&health.local_loss==NV_LOSS_MAX);
    qc.state.highwater[1]=rc.state.row[1].seq+1;
    assert(!nv_health_snapshot(&rc,&qc,false,now,&health));
    char proc_path[128];assert(snprintf(proc_path,sizeof proc_path,"%s/proc",path)>0);
    struct nv_driver_sources src={.proc=proc,.zone=proc,.netfilter=proc,.overlay=-1,.tmp=proc,
        .proc_path=proc_path,.helper=argv[1],.credentials=path,.ubus_socket=with_traffic?argv[2]:"/no-such-fixture-ubus",.net_class=with_traffic?argv[3]:"/sys/class/net",.probes={.ipv4="127.0.0.1",.ipv6="::1"},.offload={NV_ON,NV_UNKNOWN}};
    assert(!uloop_init());
    assert(nv_driver_init(&d,&r,&q,&src));
    assert(nv_driver_policies_supported(p));
    check.cb=poll;watchdog.cb=expire;
    assert(!uloop_timeout_set(&check,10)&&!uloop_timeout_set(&watchdog,8000));
    assert(uloop_run()>=0);
    assert(stage==2&&!d.loop.failed&&nv_driver_destroy(&d));
    if(with_traffic)assert(d.have_traffic&&d.traffic.discovery_complete&&d.traffic.count==2);
    assert(!uloop_timeout_cancel(&watchdog));uloop_done();
    assert(r.state.revision==2&&!nv_runtime_pending(&r));
    nv_spool_close(&q);nv_runtime_close(&r);
    assert(!unlinkat(rt,"scheduler-state",0)&&!unlinkat(rt,"scheduler.lock",0));
    assert(!unlinkat(sp,"spool-state",0)&&!unlinkat(sp,"spool.lock",0));
    const char *files[]={"stat","loadavg","meminfo","temp","nf_conntrack_count","nf_conntrack_max"};
    for(size_t i=0;i<sizeof files/sizeof files[0];i++)assert(!unlinkat(proc,files[i],0));
    assert(!close(rt)&&!close(sp)&&!close(proc));
    assert(!unlinkat(root,"runtime",AT_REMOVEDIR)&&!unlinkat(root,"spool",AT_REMOVEDIR)&&!unlinkat(root,"proc",AT_REMOVEDIR));
    assert(!close(root)&&!rmdir(path));
    fprintf(stderr,"PASS integrated native core driver: %u collectors, real exec pressure, durable spool, retired-policy sealing and exact ACK\n",expected);
    return 0;
}
