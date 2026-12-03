#define _GNU_SOURCE
#include "loop.h"
#include "clock.h"
#include <errno.h>
#include <stddef.h>
#include <string.h>
#include <sys/timerfd.h>
#include <unistd.h>

static void fail(struct nv_loop *l){l->failed=true;nv_loop_stop(l);}
static bool match(const struct nv_job *a,const struct nv_job *b){
    return a->code==b->code&&a->seq==b->seq&&a->revision==b->revision&&a->slot==b->slot;
}
static bool arm(struct nv_loop *l){
    if(!l->running)return false;
    uint64_t when=l->next_at,now;
    if(!nv_boot_ms(&now)){fail(l);return false;}
    if(l->kicked)when=now;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)
        if(l->active[i].job.code&&l->active[i].deadline<when)when=l->active[i].deadline;
    struct itimerspec ts={0};
    if(when!=NV_NONE){
        // Zero disarms timerfd; an immediate wake at boot zero is 1ns.
        ts.it_value.tv_sec=(time_t)(when/1000);
        ts.it_value.tv_nsec=(long)(when%1000)*1000000L;
        if(!ts.it_value.tv_sec&&!ts.it_value.tv_nsec)ts.it_value.tv_nsec=1;
    }
    if(timerfd_settime(l->timer.fd,TFD_TIMER_ABSTIME,&ts,NULL)){fail(l);return false;}
    return true;
}
bool nv_loop_kick(struct nv_loop *l){
    if(!l||!l->running)return false;
    l->kicked=true;
    return l->in_tick||arm(l);
}
bool nv_loop_can_complete(struct nv_loop *l,const struct nv_job *job){
    if(!l||!l->running||!job||!job->code||job->code>NV_PERIODIC_COUNT)return false;
    struct nv_inflight *a=&l->active[job->code-1];
    if(!match(&a->job,job))return false; // stale callback is harmless
    uint64_t now;
    if(a->cancelling&&(!nv_boot_ms(&now)||now>=a->deadline)){fail(l);return false;}
    return true;
}
static bool complete(struct nv_loop *l,const struct nv_job *job,bool published){
    if(!nv_loop_can_complete(l,job))return false;
    struct nv_inflight *a=&l->active[job->code-1];
    uint64_t now;
    if(!nv_boot_ms(&now)||now<a->started||a->started<job->slot||!nv_runtime_complete(l->runtime,job,published)){fail(l);return false;}
    l->attempt[job->code-1]=(struct nv_attempt_health){now,a->started-job->slot,now-a->started,true,published};
    *a=(struct nv_inflight){0};
    return true;
}
bool nv_loop_complete(struct nv_loop *l,const struct nv_job *job,bool published){
    if(!l||l->in_tick)return false;
    if(!complete(l,job,published))return false;
    return nv_loop_kick(l);
}
bool nv_loop_reload(struct nv_loop *l,const struct nv_policy p[NV_PERIODIC_COUNT]){
    uint64_t now;
    if(!l||!l->running||l->in_tick||!nv_boot_ms(&now))return false;
    if(!nv_runtime_reload(l->runtime,p,now))return false;
    return nv_loop_kick(l);
}
bool nv_loop_shed_optional(struct nv_loop *l,uint64_t now){
    if(!l||!l->running)return false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_inflight *a=&l->active[i];
        if(!a->job.code||a->cancelling||nv_stream(i+1)->priority!=NV_OPTIONAL)continue;
        if(!l->ops.cancel||now>NV_WIRE_TIME_MAX-l->grace_ms)return false;
        a->cancelling=true;a->deadline=now+l->grace_ms;
        if(!l->ops.cancel(l->arg,&a->job))return false;
    }
    return nv_loop_kick(l);
}
static bool check_timeouts(struct nv_loop *l,uint64_t now){
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_inflight *a=&l->active[i];
        if(!a->job.code||now<a->deadline)continue;
        if(a->cancelling||!l->ops.cancel||now>NV_WIRE_TIME_MAX-l->grace_ms)return false;
        a->cancelling=true;a->deadline=now+l->grace_ms;
        // No reentrant completion inside callbacks. The caller reaps
        // asynchronously and then resolves this exact token.
        if(!l->ops.cancel(l->arg,&a->job))return false;
    }
    return true;
}
static void tick(struct uloop_fd *fd,unsigned events){
    struct nv_loop *l=(struct nv_loop *)((char *)fd - offsetof(struct nv_loop,timer));
    if(!l->running)return;
    uint64_t expirations,now;
    ssize_t n;
    do{n=read(fd->fd,&expirations,sizeof expirations);}while(n<0&&errno==EINTR);
    if(n<0&&errno==EAGAIN)return;
    if(!(events&ULOOP_READ)||n!=(ssize_t)sizeof expirations||!expirations||
       l->in_tick||!nv_boot_ms(&now)){fail(l);return;}
    l->in_tick=true;l->kicked=false;
    struct nv_work work;
    if(!check_timeouts(l,now)||(l->ops.prepare&&!l->ops.prepare(l->arg,now)))goto bad;
    bool emergency=l->ops.emergency&&l->ops.emergency(l->arg);
    if(!nv_runtime_dispatch_guard(l->runtime,now,l->ops.slow_busy&&l->ops.slow_busy(l->arg),l->ops.pressure&&l->ops.pressure(l->arg),emergency,&work))goto bad;
    l->next_at=work.dispatch.next_at;
    // Seal old windows before publishing new observations at the
    // boundary. Requests are generation-scoped and remain on failure.
    uint32_t pending=nv_runtime_pending(l->runtime);
    if(pending&&l->ops.publish&&!l->ops.publish(l->arg,pending))goto bad;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        const struct nv_job *job=&work.jobs[i];
        if(!job->code)continue;
        if(!l->running)break;
        uint64_t started;
        if(!nv_boot_ms(&started)||started>NV_WIRE_TIME_MAX-l->timeout_ms||l->active[i].job.code)goto bad;
        l->active[i]=(struct nv_inflight){.job=*job,.deadline=started+l->timeout_ms,.started=started};
        enum nv_start_result result=l->ops.start(l->arg,job);
        if(result==NV_START_ASYNC)continue;
        if(result!=NV_START_PUBLISHED&&result!=NV_START_FAILED)goto bad;
        if(!complete(l,job,result==NV_START_PUBLISHED))goto bad;
        if(work.dispatch.slow_code==job->code)l->kicked=true;
    }
    l->in_tick=false;
    if(l->running)(void)arm(l);
    return;
bad:
    l->in_tick=false;fail(l);
}
bool nv_loop_init(struct nv_loop *l,struct nv_runtime *r,const struct nv_loop_ops *ops,
    void *arg,uint32_t timeout_ms,uint32_t grace_ms){
    if(!l||!r||r->dirfd<0||r->lockfd<0||!ops||!ops->start||
       !timeout_ms||timeout_ms>60000||!grace_ms||grace_ms>10000||nv_runtime_active(r))return false;
    *l=(struct nv_loop){.timer={.fd=-1},.runtime=r,.ops=*ops,.arg=arg,.timeout_ms=timeout_ms,
        .grace_ms=grace_ms,.next_at=NV_NONE,.running=true};
    l->timer.fd=timerfd_create(CLOCK_BOOTTIME,TFD_CLOEXEC|TFD_NONBLOCK);
    if(l->timer.fd<0){l->running=false;return false;}
    l->timer.cb=tick;
    if(uloop_fd_add(&l->timer,ULOOP_READ)||!nv_loop_kick(l)){
        nv_loop_destroy(l);return false;
    }
    return true;
}
void nv_loop_stop(struct nv_loop *l){
    if(!l)return;
    l->running=false;uloop_end();
}
void nv_loop_destroy(struct nv_loop *l){
    if(!l)return;
    l->running=false;
    if(l->timer.registered)(void)uloop_fd_delete(&l->timer);
    if(l->timer.fd>=0)close(l->timer.fd);
    l->timer.fd=-1;
    // Outstanding tokens remain journaled. Caller owns cancellation
    // and reaping before releasing the runtime lock.
}
