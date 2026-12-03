#define _GNU_SOURCE
#include "child.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stddef.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
#include <string.h>
#include <stdlib.h>

static bool match(const struct nv_job *a,const struct nv_job *b){
    return a&&b&&a->code==b->code&&a->seq==b->seq&&a->revision==b->revision&&a->slot==b->slot;
}
void nv_child_init(struct nv_child *c){if(c)*c=(struct nv_child){.io.fd=-1};}
bool nv_child_busy(const struct nv_child *c){return c&&c->active;}
static void close_reply(struct nv_child *c){
    if(c->io.registered)uloop_fd_delete(&c->io);
    if(c->io.fd>=0)close(c->io.fd);
    c->io.fd=-1;
}
static void drain(struct nv_child *c){
    if(c->io.fd<0)return;
    while(c->used<=c->expected){
        unsigned char first;
        ssize_t n=read(c->io.fd,c->data?c->data+c->used:&first,c->data?c->expected+1-c->used:1);
        if(n<0&&errno==EINTR)continue;
        if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK))return;
        if(n<=0){c->eof=n==0;c->bad=n<0;close_reply(c);return;}
        // No full reply allocation while the capture helper is still
        // building its result. Reserve its already validated exact size
        // on the first actual reply byte, not at fork.
        if(!c->data){
            c->data=malloc(c->expected+1);
            if(!c->data){c->bad=true;close_reply(c);return;}
            c->data[0]=first;
        }
        c->used+=(size_t)n;
    }
    c->bad=true;close_reply(c);
}
static void readable(struct uloop_fd *fd,unsigned events){
    (void)events;
    struct nv_child *c=(struct nv_child *)((char *)fd - offsetof(struct nv_child,io));
    drain(c);
    if(c->bad)(void)kill(c->process.pid,SIGKILL);
}
static void finished(struct uloop_process *p,int status){
    struct nv_child *c=(struct nv_child *)((char *)p - offsetof(struct nv_child,process));
    // Reap and drain are independent: a writer larger than pipe capacity
    // must be drained while alive, and the final read must confirm EOF.
    drain(c);close_reply(c);
    bool ok=!c->cancelled&&!c->bad&&WIFEXITED(status)&&WEXITSTATUS(status)==0&&c->eof&&c->used==c->expected;
    struct nv_job job=c->job;nv_child_done done=c->done;void *arg=c->arg;
    unsigned char *data=c->data;size_t used=c->used;
    nv_child_init(c);
    done(arg,&job,ok,ok?data:NULL,ok?used:0);
    free(data);
}
static void child_exec(int pipefd,int other,pid_t parent,const char *exe,char *const argv[]){
    if(prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent||setpgid(0,0))_exit(126);
    close(other);
    int flags=fcntl(pipefd,F_GETFL);
    if(flags<0||fcntl(pipefd,F_SETFL,flags&~O_NONBLOCK))_exit(126);
    int null=open("/dev/null",O_RDWR|O_CLOEXEC);
    if(null<0||dup2(null,STDIN_FILENO)<0||dup2(null,STDERR_FILENO)<0||dup2(pipefd,STDOUT_FILENO)<0)_exit(126);
    // All daemon descriptors, including RAM writer locks, must be
    // closed before executing. Linux 6.18 provides close_range.
    if(syscall(SYS_close_range,3u,UINT_MAX,0u))_exit(126);
    char *const env[]={"PATH=/usr/sbin:/usr/bin:/sbin:/bin","LC_ALL=C",NULL};
    execve(exe,argv,env);
    _exit(127);
}
bool nv_child_start(struct nv_child *c,const char *exe,char *const argv[],
    const struct nv_job *job,size_t expected,nv_child_done done,void *arg){
    if(!c||c->active||!exe||exe[0]!='/'||!argv||!argv[0]||!job||!nv_stream(job->code)||
       !expected||expected>NV_CHILD_BYTES||!done)return false;
    int pipes[2];
    if(pipe2(pipes,O_CLOEXEC|O_NONBLOCK))return false;
    if(fcntl(pipes[0],F_SETPIPE_SZ,4096)!=4096){close(pipes[0]);close(pipes[1]);return false;}
    // Ensure redirection cannot alias descriptors if a service started
    // with a closed stdin/stdout/stderr.
    if(pipes[0]<3||pipes[1]<3){close(pipes[0]);close(pipes[1]);return false;}
    pid_t parent=getpid(),pid=fork();
    if(pid<0){close(pipes[0]);close(pipes[1]);return false;}
    if(!pid)child_exec(pipes[1],pipes[0],parent,exe,argv);
    close(pipes[1]);
    c->io.fd=pipes[0];c->io.cb=readable;c->active=true;c->expected=expected;c->job=*job;c->done=done;c->arg=arg;
    c->process.pid=pid;c->process.cb=finished;
    if(uloop_fd_add(&c->io,ULOOP_READ)||uloop_process_add(&c->process)){
        // Exceptional registration failure: stop only this owned child.
        (void)kill(pid,SIGKILL);
        while(waitpid(pid,NULL,0)<0&&errno==EINTR){}
        close_reply(c);nv_child_init(c);return false;
    }
    return true;
}
bool nv_child_cancel(struct nv_child *c,const struct nv_job *job){
    if(!c||!c->active||!match(&c->job,job))return false;
    c->cancelled=true;
    // No arbitrary PIDs or process groups, only the still-owned
    // unreaped collector process. Nested bounded helpers (including the
    // WireGuard reader and local bus worker) are parent-death fenced.
    return !kill(c->process.pid,SIGKILL)||errno==ESRCH;
}
