#define _GNU_SOURCE
#include "log-reader.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stddef.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
void nv_log_reader_init(struct nv_log_reader *r){*r=(struct nv_log_reader){.io.fd=-1};}
static void close_io(struct nv_log_reader *r){
    if(r->io.registered)uloop_fd_delete(&r->io);
    if(r->io.fd>=0)close(r->io.fd);
    r->io.fd=-1;
}
static void stop_child(struct nv_log_reader *r){
    close_io(r);
    if(r->active&&(kill(r->process.pid,SIGKILL)&&errno!=ESRCH))r->failed=true;
    r->ready=false;
    if(r->used)r->buffer.uncertain=true;
    memset(&r->partial,0,sizeof r->partial);r->used=0;
}
void nv_log_reader_stop(struct nv_log_reader *r){
    if(!r)return;
    if(r->enabled||r->active)r->buffer.uncertain=true;
    r->enabled=false;stop_child(r);nv_log_discard(&r->buffer);
}
static void readable(struct uloop_fd *fd,unsigned events);
static void finished(struct uloop_process *p,int status){
    (void)status;
    struct nv_log_reader *r=(struct nv_log_reader *)((char *)p - offsetof(struct nv_log_reader,process));
    r->active=false;
    if(r->enabled&&r->io.fd>=0){
        for(unsigned i=0;i<32&&r->io.fd>=0;i++)readable(&r->io,ULOOP_READ);
    }
    close_io(r);r->ready=false;r->buffer.uncertain=true;
    memset(&r->partial,0,sizeof r->partial);r->used=0;
    uint64_t now;if(!nv_boot_ms(&now)){r->failed=true;return;}
    r->retry_at=now+5000;
}
static void readable(struct uloop_fd *fd,unsigned events){
    (void)events;
    struct nv_log_reader *r=(struct nv_log_reader *)((char *)fd - offsetof(struct nv_log_reader,io));
    uint64_t now;if(!nv_boot_ms(&now)){r->failed=true;stop_child(r);return;}
    // Bounded work per callback. Level-triggered pipe remains readable.
    for(unsigned i=0;i<32;){
        ssize_t n=read(fd->fd,(char *)&r->partial+r->used,sizeof r->partial-r->used);
        if(n<0&&errno==EINTR)continue;
        if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK))return;
        if(n<=0){r->buffer.uncertain=true;stop_child(r);return;}
        r->used+=(size_t)n;
        if(r->used==sizeof r->partial){
            if(!r->enabled){r->buffer.uncertain=true;stop_child(r);return;}
            if(r->partial.severity==NV_LOG_READY_RECORD&&!r->ready&&!r->partial.id&&!r->partial.service[0]&&!r->partial.message[0]){
                if(!nv_random_uuid(r->epoch)){r->failed=true;stop_child(r);return;}
                nv_log_discard(&r->buffer);
                r->ready=true;r->buffer.have_id=false;r->buffer.dropped=0;r->buffer.uncertain=true;
            }else if(r->ready&&r->partial.severity==NV_LOG_FILTERED_RECORD&&!r->partial.service[0]&&!r->partial.message[0]){
                (void)nv_log_observe_id(&r->buffer,r->partial.id);
            }else if(r->ready&&nv_log_event_valid(&r->partial))nv_log_add(&r->buffer,&r->partial,now,r->threshold);
            else{r->buffer.uncertain=true;stop_child(r);return;}
            memset(&r->partial,0,sizeof r->partial);r->used=0;i++;
        }
    }
}
static bool launch(struct nv_log_reader *r,const char *helper,const char *bus,uint64_t now){
    if(!helper||helper[0]!='/'||!bus||bus[0]!='/')return false;
    int fds[2];if(pipe2(fds,O_CLOEXEC|O_NONBLOCK))return false;
    if(fcntl(fds[0],F_SETPIPE_SZ,4096)!=4096){close(fds[0]);close(fds[1]);return false;}
    if(fds[0]<3||fds[1]<3){close(fds[0]);close(fds[1]);return false;}
    pid_t parent=getpid(),pid=fork();
    if(pid<0){close(fds[0]);close(fds[1]);return false;}
    if(!pid){
        if(prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent||setpgid(0,0))_exit(126);
        close(fds[0]);int flags=fcntl(fds[1],F_GETFL);
        if(flags<0||fcntl(fds[1],F_SETFL,flags&~O_NONBLOCK))_exit(126);
        int null=open("/dev/null",O_RDWR|O_CLOEXEC);
        if(null<0||dup2(null,0)<0||dup2(null,2)<0||dup2(fds[1],1)<0||syscall(SYS_close_range,3u,UINT_MAX,0u))_exit(126);
        char *const args[]={(char *)helper,"log-feed",(char *)bus,NULL};
        char *const env[]={"PATH=/usr/sbin:/usr/bin:/sbin:/bin","LC_ALL=C",NULL};
        execve(helper,args,env);_exit(127);
    }
    close(fds[1]);r->io=(struct uloop_fd){.fd=fds[0],.cb=readable};
    r->process=(struct uloop_process){.pid=pid,.cb=finished};r->active=true;
    if(uloop_fd_add(&r->io,ULOOP_READ)||uloop_process_add(&r->process)){
        (void)kill(pid,SIGKILL);while(waitpid(pid,NULL,0)<0&&errno==EINTR){}
        close_io(r);r->active=false;return false;
    }
    r->ready=false;r->ready_deadline=now+5000;r->buffer.uncertain=true;
    r->flush_at=now+5000;return true;
}
bool nv_log_reader_tick(struct nv_log_reader *r,struct nv_spool *q,uint64_t revision,uint64_t now,bool allowed,unsigned threshold,const char *helper,const char *bus){
    if(!r||!q||r->failed||threshold>7)return false;
    if(!allowed){nv_log_reader_stop(r);return !r->failed;}
    r->enabled=true;
    if(r->threshold!=threshold){r->threshold=threshold;bool have_id=r->buffer.have_id;nv_log_discard(&r->buffer);r->buffer.have_id=have_id;}
    if(r->active&&!r->ready&&now>=r->ready_deadline)stop_child(r);
    if(now>=r->flush_at){
        if(!nv_log_flush(&r->buffer,q,revision,now))return false;
        r->flush_at=now+5000;
    }
    if(!r->active&&now>=r->retry_at){
        if(!nv_log_flush(&r->buffer,q,revision,now))return false;
        if(!launch(r,helper,bus,now)){r->buffer.uncertain=true;r->retry_at=now+5000;}
    }
    return !r->failed;
}
