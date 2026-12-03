#define _GNU_SOURCE
#include "schedule.h"
#include "config.h"
#include "metadata.h"
#include "clock.h"
#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/timerfd.h>
#include <libubox/uloop.h>

static struct uloop_fd timer;
static uint64_t deadline;
static unsigned wakes;
static bool failure;
static void timer_cb(struct uloop_fd *u,unsigned events) {
    uint64_t n,now;
    if(!(events&ULOOP_READ)||read(u->fd,&n,sizeof n)!=(ssize_t)sizeof n||
       n!=1||!nv_boot_ms(&now)||now<deadline)failure=true;
    else ++wakes;
    uloop_end();
}
int main(int argc,char **argv) {
    if(argc<4)return 2;
    struct nv_policy p[NV_PERIODIC_COUNT],prior[NV_PERIODIC_COUNT];
    struct nv_schedule all[NV_PERIODIC_COUNT],next[NV_PERIODIC_COUNT];
    struct nv_retired retired[NV_PERIODIC_COUNT];
    assert(!nv_load_policies(argv[1],p));
    struct nv_configuration config;struct nv_local_settings settings;
    assert(nv_load_configuration(argv[1],&config)&&config.local.enabled&&config.local.protocol_v2&&config.local.adaptive_sampling);
    assert(config.local.private_allowed==((1u<<18)|(1u<<19)|(1u<<20))&&!strcmp(config.local.origin,"https://fixture.invalid"));
    assert(nv_load_settings(argv[2],&settings)&&settings.private_allowed==((1u<<18)|(1u<<19)));
    assert(config.policies[0].points==5);

    assert(p[0].mode==NV_COUNT&&p[0].points==5&&p[0].publish_s==60);
    assert(!p[6].enabled&&p[1].sample_s==17&&p[1].publish_s==71);
    memcpy(prior,p,sizeof prior);
    struct nv_offload flags;
    assert(nv_load_offload(argv[1],&flags)&&flags.software==NV_ON&&flags.hardware==NV_OFF);
    assert(nv_load_offload(argv[2],&flags)&&flags.software==NV_UNKNOWN&&flags.hardware==NV_UNKNOWN);

    struct nv_metadata metadata;
    assert(nv_load_metadata(argv[1],&metadata)&&!strcmp(metadata.zone,"Asia/Kolkata"));
    assert(metadata.sqm_status==NV_SQM_OBSERVED&&metadata.total==14&&metadata.count==12);
    assert(!strcmp(metadata.queues[0].section,"wan")&&!strcmp(metadata.queues[0].interface,"wan.100.200.300"));
    assert(metadata.queues[0].enabled==1&&metadata.queues[0].ingress_kbps==30000&&metadata.queues[0].egress_kbps==0);
    assert(!strcmp(metadata.queues[1].section,"@queue[1]")&&!metadata.queues[1].interface[0]);
    assert(metadata.queues[1].enabled==-1&&metadata.queues[1].ingress_kbps==-1&&metadata.queues[1].egress_kbps==-1);
    assert(nv_load_metadata(argv[2],&metadata)&&!metadata.zone[0]&&metadata.sqm_status==NV_SQM_QUERY_FAILED);
    for(int i=3;i<argc;i++){
        assert(nv_load_policies(argv[i],p)!=0);
        assert(!memcmp(prior,p,sizeof prior));
    }
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)assert(nv_init_open(&all[i],i+1,&p[i],0));
    struct nv_tick tick;
    assert(nv_tick(&all[0],0,false,&tick)&&tick.collect_at==0);
    assert(nv_tick(&all[1],0,false,&tick)&&tick.collect_at==0);
    assert(!nv_load_policies(argv[2],p)&&p[0].points==6);
    assert(nv_plan_reload(all,p,25000,next,retired));
    assert(retired[0].changed&&retired[0].skipped==2);
    assert(!retired[1].changed);
    assert(nv_tick(&next[1],50000,false,&tick)&&tick.collect_at==34000&&tick.skipped==1);
    assert(nv_tick(&next[0],30000,false,&tick)&&tick.collect_at==30000);
    assert(uloop_init()==0);
    timer.fd=timerfd_create(CLOCK_BOOTTIME,TFD_CLOEXEC|TFD_NONBLOCK);
    assert(timer.fd>=0);timer.cb=timer_cb;
    assert(uloop_fd_add(&timer,ULOOP_READ)==0);
    uint64_t first,now;assert(nv_boot_ms(&first));deadline=first+50;
    struct itimerspec ts={.it_value={(time_t)(deadline/1000),(long)(deadline%1000)*1000000L}};
    assert(timerfd_settime(timer.fd,TFD_TIMER_ABSTIME,&ts,NULL)==0);
    assert(uloop_run_timeout(2000)>=0&&!failure&&wakes==1);
    assert(uloop_fd_delete(&timer)==0);close(timer.fd);uloop_done();
    assert(nv_boot_ms(&now));
    printf("PASS committed UCI snapshot (%d rejection cases), reload plan and absolute uloop wake (%" PRIu64 " ms)\n",argc-3,now-first);
    return 0;
}
