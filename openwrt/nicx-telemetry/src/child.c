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

static bool match(const struct nv_job *a,const struct nv_job *b){
    return a&&b&&a->code==b->code&&a->seq==b->seq&&a->revision==b->revision&&a->slot==b->slot;
}
void nv_child_init(struct nv_child *c){if(c)*c=(struct nv_child){.readfd=-1};}
bool nv_child_busy(const struct nv_child *c){return c&&c->active;}
static void finished(struct uloop_process *p,int status){
    struct nv_child *c=(struct nv_child *)((char *)p - offsetof(struct nv_child,process));
    unsigned char data[NV_CHILD_BYTES+1];size_t used=0;bool eof=false;
    // The process has exited. No blocking read and no acceptance of a
    // partial/oversized reply or a pipe retained by a descendant.
    while(used<c->expected+1){
        ssize_t n=read(c->readfd,data+used,c->expected+1-used);
        if(n<0&&errno==EINTR)continue;
        if(n<=0){eof=n==0;break;}
        used+=(size_t)n;
    }
    close(c->readfd);
    bool ok=!c->cancelled&&WIFEXITED(status)&&WEXITSTATUS(status)==0&&eof&&used==c->expected;
    struct nv_job job=c->job;nv_child_done done=c->done;void *arg=c->arg;
    nv_child_init(c);
    done(arg,&job,ok,ok?data:NULL,ok?used:0);
}
static void child_exec(int pipefd,int other,pid_t parent,const char *exe,char *const argv[]){
    if(prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent||setpgid(0,0))_exit(126);
    close(other);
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
    // Ensure redirection cannot alias descriptors if a service started
    // with a closed stdin/stdout/stderr.
    if(pipes[0]<3||pipes[1]<3){close(pipes[0]);close(pipes[1]);return false;}
    pid_t parent=getpid(),pid=fork();
    if(pid<0){close(pipes[0]);close(pipes[1]);return false;}
    if(!pid)child_exec(pipes[1],pipes[0],parent,exe,argv);
    close(pipes[1]);
    c->readfd=pipes[0];c->active=true;c->expected=expected;c->job=*job;c->done=done;c->arg=arg;
    c->process.pid=pid;c->process.cb=finished;
    if(uloop_process_add(&c->process)){
        // Exceptional registration failure: stop only this owned child.
        (void)kill(pid,SIGKILL);
        while(waitpid(pid,NULL,0)<0&&errno==EINTR){}
        close(c->readfd);nv_child_init(c);return false;
    }
    return true;
}
bool nv_child_cancel(struct nv_child *c,const struct nv_job *job){
    if(!c||!c->active||!match(&c->job,job))return false;
    c->cancelled=true;
    // No arbitrary PIDs or process groups, only the still-owned
    // unreaped collector process. Collector executable does not fork.
    return !kill(c->process.pid,SIGKILL)||errno==ESRCH;
}
