#define _GNU_SOURCE
#include "loop.h"
#include "clock.h"
#include "readers.h"
#include "core-wire.h"
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

struct fixture {
    struct nv_runtime r;
    struct nv_loop loop;
    struct uloop_process child;
    struct nv_job slow;
    struct uloop_timeout watchdog;
    unsigned samples,starts,cancels,reaps,seals;
    int proc;
    char scratch[NV_PROC_SCRATCH_MAX];
};
static const char boot[]="12345678-1234-4123-8123-123456789abc";
static const char producer[]="11111111-1111-4111-8111-111111111111";
static struct fixture f;
static bool emergency;
static struct uloop_timeout protection;
static void child_done(struct uloop_process *p,int status){
    (void)p;
    f.reaps++;
    assert(WIFSIGNALED(status)&&WTERMSIG(status)==SIGKILL);
    assert(nv_loop_complete(&f.loop,&f.slow,false));
    nv_loop_stop(&f.loop);
}
static enum nv_start_result start(void *arg,const struct nv_job *job){
    struct fixture *x=arg;
    x->starts++;
    if(job->code==2){
        // Real proc read and typed wire generation; only fixture file
        // publication, no cloud or external network access.
        struct nv_memory m;bool valid;uint64_t source;
        assert(nv_capture_memory(x->proc,x->scratch,sizeof x->scratch,&source,&m,&valid)&&valid);
        char item[1025];size_t len;
        struct nv_meta meta={job->seq,job->revision,source,NULL};
        assert(nv_wire_memory(&meta,&m,item,sizeof item,&len));
        int fd=openat(x->r.dirfd,"fixture-item",O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);
        assert(fd>=0&&write(fd,item,len)==(ssize_t)len&&!close(fd));
        x->samples++;
        return NV_START_PUBLISHED;
    }
    assert(job->code==(emergency?11u:4u)&&!x->child.pending);
    x->slow=*job;
    pid_t parent=getpid(),pid=fork();assert(pid>=0);
    if(pid==0){
        if(prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent)_exit(2);
        // Test child never writes the journal or keeps its writer lock.
        close(x->r.dirfd);close(x->r.lockfd);close(x->loop.timer.fd);close(x->proc);
        for(;;)pause();
    }
    x->child.pid=pid;x->child.cb=child_done;
    assert(!uloop_process_add(&x->child));
    return NV_START_ASYNC;
}
static bool cancel(void *arg,const struct nv_job *job){
    struct fixture *x=arg;
    assert(job->code==x->slow.code&&job->seq==x->slow.seq);
    x->cancels++;
    return kill(x->child.pid,SIGKILL)==0;
}
static bool publish(void *arg,uint32_t pending){
    struct fixture *x=arg;
    x->seals++;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)
        if(pending&(1u<<i))assert(nv_runtime_sealed(&x->r,i+1,x->r.state.row[i].publication));
    return true;
}
static void late_reap(int fd){
    struct nv_runtime r;struct nv_loop loop;
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=nv_default(i+1);p[i].enabled=i==3;}
    uint64_t now;assert(nv_boot_ms(&now));
    uint64_t slot=now-now%10000;
    assert(nv_runtime_open(&r,fd,boot,producer,p,slot,true));
    const struct nv_loop_ops ops={.start=start,.cancel=cancel,.publish=publish};
    assert(nv_loop_init(&loop,&r,&ops,&f,80,1000));
    struct nv_work w;assert(nv_runtime_dispatch(&r,slot,false,&w)&&w.jobs[3].code==4);
    loop.active[3]=(struct nv_inflight){.job=w.jobs[3],.deadline=now,.cancelling=true};
    assert(!nv_loop_can_complete(&loop,&w.jobs[3]));
    assert(loop.failed&&!loop.running&&nv_runtime_active(&r));
    assert(!nv_loop_complete(&loop,&w.jobs[3],true)&&r.state.row[3].active_revision&&r.state.row[3].failed==0);
    nv_loop_destroy(&loop);nv_runtime_close(&r);
    assert(!unlinkat(fd,"scheduler-state",0)&&!unlinkat(fd,"scheduler.lock",0));
}
static void watchdog(struct uloop_timeout *t){(void)t;assert(!"loop watchdog expired");}
static void protect(struct uloop_timeout *t){
    (void)t;uint64_t now;assert(f.child.pending&&nv_boot_ms(&now)&&nv_loop_shed_optional(&f.loop,now));
}
int main(int argc,char **argv){
    assert(argc==1||(argc==2&&!strcmp(argv[1],"emergency")));emergency=argc==2;
    char path[]="/dev/shm/nicx-loop.XXXXXX";assert(mkdtemp(path));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    f.proc=open("/proc",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(f.proc>=0);
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=nv_default(i+1);p[i].enabled=i==1||i==(emergency?10u:3u);}
    uint64_t now;assert(nv_boot_ms(&now));
    // Avoid phase boundary during the 80ms child deadline, even under
    // a moderately loaded emulator. No clock override in production.
    if(now%10000>=9000){usleep((useconds_t)((10010-now%10000)*1000));assert(nv_boot_ms(&now));}
    assert(nv_runtime_open(&f.r,fd,boot,producer,p,now,true));
    assert(!uloop_init());
    const struct nv_loop_ops ops={.start=start,.cancel=cancel,.publish=publish};
    assert(nv_loop_init(&f.loop,&f.r,&ops,&f,emergency?2000u:80u,1000));
    if(emergency){protection.cb=protect;assert(!uloop_timeout_set(&protection,150));}
    f.watchdog.cb=watchdog;assert(!uloop_timeout_set(&f.watchdog,2500));
    assert(uloop_run()>=0);
    if(f.child.pending){kill(f.child.pid,SIGKILL);waitpid(f.child.pid,NULL,0);uloop_process_delete(&f.child);}
    assert(!f.loop.failed&&f.starts==2&&f.samples==1&&f.cancels==1&&f.reaps==1);
    assert(f.r.state.row[1].seq==1&&f.r.state.row[1].failed==0);
    unsigned slow=emergency?10u:3u;
    assert(f.r.state.row[slow].seq==1&&f.r.state.row[slow].failed==1&&!nv_runtime_active(&f.r));
    assert(f.loop.attempt[1].known&&f.loop.attempt[1].published&&f.loop.attempt[slow].known&&!f.loop.attempt[slow].published);
    if(emergency)assert(f.loop.attempt[slow].duration_ms<2000);
    assert(!nv_loop_complete(&f.loop,&f.slow,true));
    assert(!uloop_timeout_cancel(&f.watchdog));
    nv_loop_destroy(&f.loop);uloop_done();nv_runtime_close(&f.r);
    assert(!unlinkat(fd,"scheduler-state",0)&&!unlinkat(fd,"scheduler.lock",0));
    assert(!uloop_init());late_reap(fd);uloop_done();
    assert(!close(f.proc)&&!unlinkat(fd,"fixture-item",0)&&!close(fd)&&!rmdir(path));
    puts(emergency?"PASS immediate optional-child emergency cancellation, exact failed attempt, core retained and reaped":"PASS uloop deadline dispatch, real proc/wire publication, concurrent slow child timeout and reap");
    return 0;
}
