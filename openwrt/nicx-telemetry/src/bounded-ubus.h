#ifndef NICX_BOUNDED_UBUS_H
#define NICX_BOUNDED_UBUS_H
#include "clock.h"
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

/* libubus connection/lookup has no public finite deadline. Use a fixed-size
 * local reply in a short-lived worker, leaving time for independent sources.
 * A cancelled outer capture must not leave a live child behind. */
static inline bool nv_bounded_ubus(const char *path,void *out,size_t size,
    bool (*query)(const char *,void *)){
    uint64_t start,now;
    if(!nv_boot_ms(&start))return false;
    int pair[2];
    if(socketpair(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC,0,pair))return false;
    pid_t parent=getpid(),pid=fork();
    if(pid<0){close(pair[0]);close(pair[1]);return false;}
    if(!pid){
        close(pair[0]);
        if(prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent)_exit(1);
        alarm(2);
        bool ok=query(path,out)&&send(pair[1],out,size,MSG_NOSIGNAL)==(ssize_t)size;
        _exit(ok?0:1);
    }
    close(pair[1]);
    bool ok=false;
    while(nv_boot_ms(&now)&&now>=start&&now-start<2000){
        struct pollfd p={.fd=pair[0],.events=POLLIN};
        int rc=poll(&p,1,(int)(2000-(now-start)));
        if(rc<0&&errno==EINTR)continue;
        if(rc>0&&(p.revents&POLLIN))ok=recv(pair[0],out,size,MSG_TRUNC)==(ssize_t)size;
        break;
    }
    close(pair[0]);
    if(!ok)(void)kill(pid,SIGKILL);
    int status=0;pid_t waited;
    do waited=waitpid(pid,&status,0);while(waited<0&&errno==EINTR);
    return ok&&waited==pid&&WIFEXITED(status)&&WEXITSTATUS(status)==0;
}
#endif
