#define _GNU_SOURCE
#include "sender.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stddef.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

static void detach(struct nv_sender *s){
    if(s->deadline.pending)(void)uloop_timeout_cancel(&s->deadline);
    if(s->io.registered)(void)uloop_fd_delete(&s->io);
    if(s->io.fd>=0)close(s->io.fd);
    s->io.fd=-1;
}
static void complete(struct nv_sender *s,const struct nv_http_reply *reply,const char *body){
    nv_sender_done done=s->done;void *arg=s->arg;
    s->busy=false;s->done=NULL;s->arg=NULL;s->request_id=0;
    if(s->deadline.pending)(void)uloop_timeout_cancel(&s->deadline);
    if(done)done(arg,reply,body);
}
static void stop(struct nv_sender *s,enum nv_http_error error){
    if(!s||!s->alive||s->stopping)return;
    s->stopping=true;s->stop_error=error;
    detach(s);
    // Only our unreaped child; a PID cannot be reused before waitpid.
    (void)kill(s->child.pid,SIGKILL);
}
void nv_sender_stop(struct nv_sender *s){stop(s,NV_HTTP_CANCELLED);}
bool nv_sender_idle(const struct nv_sender *s){return s&&!s->busy&&!s->stopping;}
bool nv_sender_reaped(const struct nv_sender *s){return s&&!s->alive&&!s->busy;}
static void died(struct uloop_process *p,int status){
    (void)status;
    struct nv_sender *s=(struct nv_sender *)((char *)p - offsetof(struct nv_sender,child));
    enum nv_http_error error=s->stopping?s->stop_error:NV_HTTP_NETWORK;
    detach(s);s->alive=false;s->stopping=false;
    if(s->busy){
        struct nv_http_reply r={.id=s->request_id,.error=(uint32_t)error};
        complete(s,&r,NULL);
    }
}
static void timed_out(struct uloop_timeout *t){
    struct nv_sender *s=(struct nv_sender *)((char *)t - offsetof(struct nv_sender,deadline));
    stop(s,NV_HTTP_NETWORK);
}
static void received(struct uloop_fd *f,unsigned events){
    struct nv_sender *s=(struct nv_sender *)((char *)f - offsetof(struct nv_sender,io));
    if(s->stopping)return;
    if(!s->busy||!(events&ULOOP_READ)){stop(s,NV_HTTP_NETWORK);return;}
    struct nv_http_reply r={0};char body[NV_RECEIPT_BYTES];
    struct iovec iov[]={{&r,sizeof r},{body,sizeof body}};
    struct msghdr msg={.msg_iov=iov,.msg_iovlen=2};
    ssize_t n;do{n=recvmsg(f->fd,&msg,MSG_DONTWAIT);}while(n<0&&errno==EINTR);
    if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK)&&!f->eof&&!f->error)return;
    if(n<(ssize_t)sizeof r||(msg.msg_flags&(MSG_TRUNC|MSG_CTRUNC))||
       !nv_http_reply_valid(&r,s->request_id)||n!=(ssize_t)(sizeof r+r.length)){
        nv_secret_clear(body,sizeof body);stop(s,NV_HTTP_NETWORK);return;
    }
    complete(s,&r,body);
    nv_secret_clear(body,sizeof body);
}
static void launch(int fd,int other,pid_t parent,const char *exe){
    if(prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent||setpgid(0,0))_exit(126);
    close(other);
    if(fd!=3){if(dup2(fd,3)<0)_exit(126);}
    else if(fcntl(3,F_SETFD,0))_exit(126);
    int null=open("/dev/null",O_RDWR|O_CLOEXEC);
    if(null<0||dup2(null,0)<0||dup2(null,1)<0||dup2(null,2)<0)_exit(126);
    if(syscall(SYS_close_range,4u,UINT_MAX,0u))_exit(126);
    sigset_t empty;sigemptyset(&empty);if(sigprocmask(SIG_SETMASK,&empty,NULL))_exit(126);
    char *const argv[]={(char *)exe,NULL};
    char *const env[]={"PATH=/usr/sbin:/usr/bin:/sbin:/bin","LC_ALL=C",NULL};
    execve(exe,argv,env);_exit(127);
}
/* Linux doubles SO_SNDBUF; request half of the desired ceiling.
 * Only one outstanding packet per direction is permitted by the
 * protocol. Refuse a clamped buffer rather than silently exceed it
 * or risk EMSGSIZE on a maximum legal frame. */
static bool bounded_send_buffer(int fd,size_t frame){
    int requested=(int)((frame+8192u+1u)/2u),actual=0;
    socklen_t len=sizeof actual;
    return !setsockopt(fd,SOL_SOCKET,SO_SNDBUF,&requested,sizeof requested)&&
        !getsockopt(fd,SOL_SOCKET,SO_SNDBUF,&actual,&len)&&
        len==sizeof actual&&actual>=(int)(frame+4096u)&&actual<=requested*2;
}
static bool spawn(struct nv_sender *s){
    int sockets[2];
    if(socketpair(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC,0,sockets))return false;
    if(sockets[0]<3||sockets[1]<3){close(sockets[0]);close(sockets[1]);return false;}
    // Account IPC separately from userspace copies and cap each
    // endpoint's queued sends before the helper is started.
    if(!bounded_send_buffer(sockets[0],NV_HTTP_INLINE_BYTES+sizeof(struct nv_http_request))||
       !bounded_send_buffer(sockets[1],NV_RECEIPT_BYTES+sizeof(struct nv_http_reply))){
        close(sockets[0]);close(sockets[1]);return false;
    }
    pid_t parent=getpid(),pid=fork();
    if(pid<0){close(sockets[0]);close(sockets[1]);return false;}
    if(!pid)launch(sockets[1],sockets[0],parent,s->exe);
    close(sockets[1]);
    s->child.pid=pid;s->child.cb=died;s->alive=true;
    s->io=(struct uloop_fd){.fd=sockets[0],.cb=received};
    if(uloop_process_add(&s->child)){
        (void)kill(pid,SIGKILL);while(waitpid(pid,NULL,0)<0&&errno==EINTR){}
        detach(s);s->alive=false;return false;
    }
    if(uloop_fd_add(&s->io,ULOOP_READ|ULOOP_ERROR_CB)){
        stop(s,NV_HTTP_LOCAL);return false;
    }
    return true;
}
bool nv_sender_init(struct nv_sender *s,const char *exe){
    if(!s||!exe||exe[0]!='/')return false;
    *s=(struct nv_sender){.io={.fd=-1},.deadline={.cb=timed_out},.exe=exe};
    return true;
}
static bool submit(struct nv_sender *s,const struct nv_credential *credential,enum nv_route route,
    const char *body,int fd,size_t len,uint32_t crc,bool gzip,bool hint,nv_sender_done done,void *arg);
bool nv_sender_submit(struct nv_sender *s,const struct nv_credential *credential,enum nv_route route,
    const char *body,size_t len,bool gzip,nv_sender_done done,void *arg){
    return nv_sender_submit_hint(s,credential,route,body,len,gzip,false,done,arg);
}
bool nv_sender_submit_hint(struct nv_sender *s,const struct nv_credential *credential,enum nv_route route,
    const char *body,size_t len,bool gzip,bool hint,nv_sender_done done,void *arg){
    return submit(s,credential,route,body,-1,len,0,gzip,hint,done,arg);
}
bool nv_sender_submit_file(struct nv_sender *s,const struct nv_credential *credential,int fd,
    size_t len,uint32_t crc,bool gzip,bool hint,nv_sender_done done,void *arg){
    if(fd<0)return false;
    return submit(s,credential,NV_ROUTE_TELEMETRY,NULL,fd,len,crc,gzip,hint,done,arg);
}
static bool submit(struct nv_sender *s,const struct nv_credential *credential,enum nv_route route,
    const char *body,int fd,size_t len,uint32_t crc,bool gzip,bool hint,nv_sender_done done,void *arg){
    if(!s||!s->exe||!nv_sender_idle(s)||!credential||(fd<0&&!body)||!len||len>NV_BATCH_BYTES||!done)return false;
    uint32_t id=s->sequence==UINT32_MAX?1:s->sequence+1;
    struct nv_http_request r={.id=id,.route=(uint32_t)route,.length=(uint32_t)len,.gzip=gzip,.want_hint=hint,.file_body=fd>=0,.body_crc=crc,.credential=*credential};
    if(!nv_http_request_valid(&r)){nv_secret_clear(&r,sizeof r);return false;}
    if(!s->alive&&!spawn(s)){nv_secret_clear(&r,sizeof r);return false;}
    struct iovec iov[]={{&r,sizeof r},{(void *)body,len}};
    struct msghdr msg={.msg_iov=iov,.msg_iovlen=fd>=0?1u:2u};
    union {struct cmsghdr align;unsigned char bytes[CMSG_SPACE(sizeof(int))];} control={0};
    if(fd>=0){
        msg.msg_control=control.bytes;msg.msg_controllen=sizeof control.bytes;
        struct cmsghdr *c=CMSG_FIRSTHDR(&msg);
        c->cmsg_level=SOL_SOCKET;c->cmsg_type=SCM_RIGHTS;c->cmsg_len=CMSG_LEN(sizeof fd);
        memcpy(CMSG_DATA(c),&fd,sizeof fd);
    }
    size_t sent=sizeof r+(fd>=0?0:len);
    ssize_t n;do{n=sendmsg(s->io.fd,&msg,MSG_DONTWAIT|MSG_NOSIGNAL);}while(n<0&&errno==EINTR);
    nv_secret_clear(&r,sizeof r);
    if(n!=(ssize_t)sent){stop(s,NV_HTTP_LOCAL);return false;}
    s->sequence=id;s->request_id=id;s->busy=true;s->done=done;s->arg=arg;
    // From this point the request may have reached the server. Even a
    // local timer registration failure must report ambiguous completion.
    if(uloop_timeout_set(&s->deadline,NV_HTTP_TIMEOUT_MS))stop(s,NV_HTTP_LOCAL);
    return true;
}
