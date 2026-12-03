#define _GNU_SOURCE
#include "runtime.h"
#include <assert.h>
#include <fcntl.h>
#include <linux/falloc.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static const char boot[]="12345678-1234-4123-8123-123456789abc";
static const char producer[]="11111111-1111-4111-8111-111111111111";
static const char other[]="22222222-2222-4222-8222-222222222222";

/* Both dispatch paths: fast interval and slow count mode. A restart
 * already requests a seal for old observations. It must not manufacture
 * another generation, skip downtime, or repeat the potentially attempted slot. */
static void restart_boundary(uint64_t now){
    char path[]="/dev/shm/nicx-runtime-boundary.XXXXXX";assert(mkdtemp(path));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        p[i]=nv_default(i+1);p[i].enabled=i==0||i==3;
    }
    p[3]=(struct nv_policy){true,NV_COUNT,60,0,2};
    struct nv_runtime r;struct nv_work w;
    assert(nv_runtime_open(&r,fd,boot,producer,p,0,true));
    assert(nv_runtime_dispatch(&r,0,false,&w));
    assert(w.jobs[0].seq==1&&w.jobs[3].seq==1);
    assert(nv_runtime_complete(&r,&w.jobs[0],true));
    assert(nv_runtime_complete(&r,&w.jobs[3],true));
    nv_runtime_close(&r);
    assert(nv_runtime_open(&r,fd,boot,producer,NULL,now,false));
    assert(r.state.session_gap&&nv_runtime_pending(&r)==9);
    uint64_t pub=r.state.row[0].publication;
    assert(pub==1&&r.state.row[3].publication==pub);
    assert(nv_runtime_dispatch(&r,now,false,&w));
    assert(!nv_runtime_active(&r));
    assert(w.dispatch.stream[0].elapsed_publication_windows==0&&w.dispatch.stream[3].elapsed_publication_windows==0);
    assert(w.dispatch.stream[0].publication_at==NV_NONE&&w.dispatch.stream[3].publication_at==NV_NONE);
    assert(r.state.row[0].publication==pub&&r.state.row[3].publication==pub);
    assert(nv_runtime_sealed(&r,1,pub)&&nv_runtime_sealed(&r,4,pub)&&!nv_runtime_pending(&r));
    assert(nv_runtime_dispatch(&r,now,false,&w)&&!nv_runtime_active(&r)&&!nv_runtime_pending(&r));
    uint64_t next=now==59999?60000:120000;
    if(now==60000){
        // Exact-boundary recovery skips the current collection slot.
        // Advance through subsequent legitimate slots, not invented downtime.
        for(uint64_t t=70000;t<next;t+=10000){
            assert(nv_runtime_dispatch(&r,t,false,&w)&&w.jobs[0].code==1);
            assert(nv_runtime_complete(&r,&w.jobs[0],true));
            if(w.jobs[3].code)assert(nv_runtime_complete(&r,&w.jobs[3],true));
        }
    }
    assert(nv_runtime_dispatch(&r,next,false,&w));
    assert(w.jobs[0].code==1&&w.jobs[3].code==4);
    assert(w.dispatch.stream[0].elapsed_publication_windows==1&&w.dispatch.stream[3].elapsed_publication_windows==1);
    assert(w.dispatch.stream[0].publication_at==next&&w.dispatch.stream[3].publication_at==next);
    assert(r.state.row[0].publication==pub+1&&r.state.row[3].publication==pub+1);
    assert(!r.state.row[0].skipped&&!r.state.row[3].skipped);
    assert(nv_runtime_complete(&r,&w.jobs[0],true)&&nv_runtime_complete(&r,&w.jobs[3],true));
    assert(!nv_runtime_sealed(&r,1,pub+2));
    nv_runtime_close(&r);
    assert(nv_runtime_open(&r,fd,boot,producer,NULL,next,false));
    assert(r.state.row[0].publication==pub+2&&r.state.row[3].publication==pub+2);
    assert(nv_runtime_dispatch(&r,next,false,&w)&&!nv_runtime_active(&r));
    assert(!w.dispatch.stream[0].elapsed_publication_windows&&!w.dispatch.stream[3].elapsed_publication_windows);
    assert(r.state.row[0].publication==pub+2&&r.state.row[3].publication==pub+2);
    nv_runtime_close(&r);
    assert(!unlinkat(fd,"scheduler-state",0)&&!unlinkat(fd,"scheduler.lock",0));
    assert(!close(fd)&&!rmdir(path));
}
int main(void){
    restart_boundary(59999);
    restart_boundary(60000);
    puts("PASS restart publication cursor at boundary-1 and boundary, fast/slow, no duplicate collection or generation");
    char path[]="/dev/shm/nicx-runtime.XXXXXX";assert(mkdtemp(path));
    int d=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(d>=0);
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=nv_default(i+1);p[i].enabled=i==0||i==2||i==3||i==5;}
    struct nv_runtime r,other_writer;struct nv_work w;
    assert(!nv_runtime_open(&r,d,boot,producer,NULL,0,true));
    assert(!nv_runtime_open(&r,d,boot,producer,p,0,false));
    assert(nv_runtime_open(&r,d,boot,producer,p,0,true));
    assert(!nv_runtime_open(&other_writer,d,boot,producer,p,0,true));
    assert(r.state.revision==1&&!r.state.session_gap);
    assert(nv_runtime_dispatch(&r,0,false,&w));
    assert(w.jobs[0].code==1&&w.jobs[2].code==3&&w.jobs[3].code==4&&w.jobs[5].code==0);
    assert(nv_runtime_active(&r)==13);
    struct nv_job cpu=w.jobs[0],traffic=w.jobs[2],slow=w.jobs[3];
    assert(nv_runtime_complete(&r,&cpu,true));
    assert(!nv_runtime_complete(&r,&cpu,false));
    // Asynchronous traffic and pressure in flight: closed slots count,
    // the current slot remains eligible, CPU remains independent.
    assert(nv_runtime_dispatch(&r,60000,false,&w));
    assert(w.jobs[0].seq==2&&w.jobs[2].code==0&&w.jobs[3].code==0&&w.jobs[5].code==0);
    assert(r.state.row[0].skipped==5&&r.state.row[2].skipped==5&&r.state.row[3].skipped==1);
    assert(nv_runtime_pending(&r)==45&&w.dispatch.next_at>60000);
    uint64_t pub=r.state.row[2].publication;
    assert(nv_runtime_complete(&r,&w.jobs[0],false));
    assert(r.state.row[0].failed==1);
    p[2].sample_s=15;
    assert(nv_runtime_reload(&r,p,60000)&&r.state.revision==2);
    assert(r.state.row[2].active_revision==1&&r.state.row[2].publication==pub+1);
    assert(nv_runtime_sealed(&r,3,pub));
    assert(nv_runtime_pending(&r)&4);
    assert(nv_runtime_sealed(&r,3,pub+1));
    assert(!(nv_runtime_pending(&r)&4));
    assert(nv_runtime_complete(&r,&traffic,true));
    assert(nv_runtime_pending(&r)&4); // old-revision late completion
    assert(!nv_runtime_complete(&r,&traffic,false));
    assert(nv_runtime_dispatch(&r,60000,false,&w)&&w.jobs[2].seq==2&&w.jobs[2].revision==2);
    assert(nv_runtime_complete(&r,&w.jobs[2],true));
    assert(nv_runtime_complete(&r,&slow,false));
    assert(nv_runtime_dispatch(&r,60000,false,&w)&&w.jobs[5].code==6);
    struct nv_job interrupted=w.jobs[5];
    p[16].sample_s=1;
    assert(!nv_runtime_reload(&r,p,60000)&&r.state.revision==2);
    p[16]=nv_default(17);p[16].enabled=false;
    struct stat before,after;assert(!fstatat(d,"scheduler-state",&before,0));
    assert(nv_runtime_reload(&r,p,60000));
    assert(!fstatat(d,"scheduler-state",&after,0)&&before.st_ino==after.st_ino);
    nv_runtime_close(&r);
    assert(!nv_runtime_open(&r,d,boot,other,p,61000,false));
    assert(!nv_runtime_open(&r,d,other,producer,p,61000,false));
    assert(!nv_runtime_open(&r,d,boot,producer,p,61000,true));
    assert(nv_runtime_open(&r,d,boot,producer,NULL,61000,false));
    assert(r.state.revision==2&&r.state.session_gap&&(r.state.uncertain&(1u<<5)));
    assert(!nv_runtime_active(&r)&&r.state.row[3].failed==1&&r.state.row[5].failed==0);
    assert(!nv_runtime_complete(&r,&interrupted,true));
    // No inferred downtime loss or duplicate initial open slot.
    assert(nv_runtime_dispatch(&r,61000,false,&w)&&!nv_runtime_active(&r));
    assert(r.state.row[0].skipped==5&&r.state.row[2].skipped==5);
    assert(nv_runtime_dispatch(&r,70000,false,&w)&&w.jobs[0].seq==3);
    assert(nv_runtime_complete(&r,&w.jobs[0],true));
    nv_runtime_close(&r);

    // Real killed sole writer after the reservation is committed, before
    // collector completion. It cannot reuse the reservation on restart.
    pid_t pid=fork();assert(pid>=0);
    if(pid==0){
        struct nv_runtime child;struct nv_work work;
        if(!nv_runtime_open(&child,d,boot,producer,NULL,70000,false)||
           !nv_runtime_dispatch(&child,80000,false,&work)||work.jobs[0].seq!=4)_exit(2);
        kill(getpid(),SIGKILL);_exit(3);
    }
    int status;assert(waitpid(pid,&status,0)==pid&&WIFSIGNALED(status)&&WTERMSIG(status)==SIGKILL);
    assert(nv_runtime_open(&r,d,boot,producer,p,80001,false));
    assert((r.state.uncertain&1)&&r.state.row[0].seq==4&&r.state.row[0].failed==1);
    assert(nv_runtime_dispatch(&r,90000,false,&w)&&w.jobs[0].seq==5);
    // Failed atomic rename path: leave previous committed state and in-
    // memory state untouched if scratch name is a directory.
    assert(!mkdirat(d,"scheduler-state.new",0700));
    assert(!nv_runtime_complete(&r,&w.jobs[0],false));
    assert(r.state.row[0].active_revision&&r.state.row[0].failed==1);
    assert(!unlinkat(d,"scheduler-state.new",AT_REMOVEDIR));
    assert(nv_runtime_complete(&r,&w.jobs[0],false)&&r.state.row[0].failed==2);
    nv_runtime_close(&r);
    // An oversized allocated extent with unchanged logical bytes is invalid.
    int extra=openat(d,"scheduler-state",O_RDWR|O_CLOEXEC);assert(extra>=0);
    off_t page=(off_t)sysconf(_SC_PAGESIZE);assert(page>=4096);
    assert(!fallocate(extra,FALLOC_FL_KEEP_SIZE,2*page,page));
    assert(!nv_runtime_open(&r,d,boot,producer,p,91000,false));
    assert(!fallocate(extra,FALLOC_FL_PUNCH_HOLE|FALLOC_FL_KEEP_SIZE,2*page,page)&&!close(extra));
    assert(nv_runtime_open(&r,d,boot,producer,p,91000,false));nv_runtime_close(&r);
    // Restart immediately before a publication boundary preserves that window.
    assert(nv_runtime_open(&r,d,boot,producer,NULL,119999,false));
    uint64_t boundary_pub=r.state.row[0].publication;
    assert(nv_runtime_dispatch(&r,119999,false,&w));
    assert(r.state.row[0].publication==boundary_pub);
    assert(nv_runtime_dispatch(&r,120000,false,&w));
    assert(r.state.row[0].publication==boundary_pub+1);
    nv_runtime_close(&r);
    // One-byte corruption, even if a field would otherwise be valid.
    int fd=openat(d,"scheduler-state",O_RDWR|O_CLOEXEC);assert(fd>=0);
    unsigned char byte;assert(pread(fd,&byte,1,120)==1);
    byte^=1;assert(pwrite(fd,&byte,1,120)==1&&!close(fd));
    assert(!nv_runtime_open(&r,d,boot,producer,p,120001,false));
    assert(!unlinkat(d,"scheduler-state",0));
    assert(!nv_runtime_open(&r,d,boot,producer,p,120001,false));
    assert(!unlinkat(d,"scheduler.lock",0));
    assert(!close(d)&&!rmdir(path));
    puts("PASS atomic runtime transaction, active-lane fencing, reload/seal generations, SIGKILL/restart and corruption");
    return 0;
}
