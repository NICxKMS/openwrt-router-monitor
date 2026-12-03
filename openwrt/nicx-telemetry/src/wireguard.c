#define _GNU_SOURCE
#include "wireguard.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>
#ifndef NV_WG_TEST_PATH
#define NV_WG_TEST_PATH "/usr/bin/wg"
#endif

bool nv_wg_parse(const char *data,size_t len,uint64_t now,struct nv_wg *out){
    if(!data||!out||len>16384||memchr(data,0,len))return false;
    struct nv_wg r={.status=NV_WG_OBSERVED,.time_valid=now>0};
    char keys[256][44];uint64_t latest=0;
    for(size_t off=0;off<len;){
        const char *p=data+off,*end=memchr(p,'\n',len-off);
        size_t n=end?(size_t)(end-p):len-off;
        if(n<46||r.peers>=256||p[43]!='='||(p[44]!=' '&&p[44]!='\t'))return false;
        for(unsigned i=0;i<43;i++){
            char c=p[i];
            if(!((c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||c=='+'||c=='/'))return false;
        }
        for(unsigned i=0;i<r.peers;i++)if(!memcmp(keys[i],p,44))return false;
        memcpy(keys[r.peers++],p,44);
        size_t i=44;while(i<n&&(p[i]==' '||p[i]=='\t'))i++;
        if(i==n||n-i>12)return false;
        uint64_t stamp=0;
        for(;i<n;i++){if(p[i]<'0'||p[i]>'9')return false;stamp=stamp*10+(unsigned)(p[i]-'0');}
        if(stamp){
            r.ever++;
            if(stamp>latest)latest=stamp;
            if(stamp>now)r.time_valid=false;
            else if(now-stamp<=180)r.recent++;
        }
        off+=n+(end?1u:0u);
    }
    if(r.time_valid&&r.ever)r.youngest=now-latest;
    if(!r.time_valid)r.recent=0;
    *out=r;return true;
}
static bool safe_device(const char *s){
    if(!s||!*s||strnlen(s,16)>=16||!strcmp(s,"all")||!strcmp(s,"interfaces")||s[0]=='-'||!strcmp(s,".")||!strcmp(s,".."))return false;
    for(;*s;s++)if(!((*s>='A'&&*s<='Z')||(*s>='a'&&*s<='z')||(*s>='0'&&*s<='9')||*s=='_'||*s=='.'||*s=='-'||*s==':'))return false;
    return true;
}
void nv_wg_capture(const char *device,const char *proof,const char *boot,struct nv_wg *out){
    if(!out)return;
    *out=(struct nv_wg){0};
    if(!safe_device(device)||access(NV_WG_TEST_PATH,X_OK))return;
    out->status=NV_WG_FAILED;
    int f[2];if(pipe2(f,O_CLOEXEC|O_NONBLOCK))return;
    pid_t parent=getpid(),pid=fork();
    if(pid==0){
        if(prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent)_exit(126);
        close(f[0]);int flags=fcntl(f[1],F_GETFL);
        int null=open("/dev/null",O_RDWR|O_CLOEXEC);
        if(flags<0||fcntl(f[1],F_SETFL,flags&~O_NONBLOCK)||null<0||dup2(null,0)<0||dup2(null,2)<0||dup2(f[1],1)<0)_exit(126);
        close(f[1]);close(null);
        char *const args[]={NV_WG_TEST_PATH,"show",(char *)device,"latest-handshakes",NULL};
        char *const env[]={"PATH=/usr/bin:/bin","LC_ALL=C",NULL};
        execve(args[0],args,env);_exit(127);
    }
    close(f[1]);if(pid<0){close(f[0]);return;}
    char data[16385];size_t len=0;uint64_t start,now;
    bool done=false,ok=nv_boot_ms(&start);
    while(ok&&!done&&len<sizeof data){
        if(!nv_boot_ms(&now)||now-start>=650){ok=false;break;}
        struct pollfd p={.fd=f[0],.events=POLLIN};
        int n=poll(&p,1,(int)(650-(now-start)));
        if(n<0&&errno==EINTR)continue;
        if(n<=0){ok=false;break;}
        ssize_t z=read(f[0],data+len,sizeof data-len);
        if(z<0&&(errno==EINTR||errno==EAGAIN))continue;
        if(z<0){ok=false;break;}
        if(!z)done=true;else len+=(size_t)z;
    }
    close(f[0]);
    int status=0;pid_t reaped=0;
    while(ok&&done&&reaped==0){
        reaped=waitpid(pid,&status,WNOHANG);
        if(reaped<0&&errno==EINTR){reaped=0;continue;}
        if(reaped!=0)break;
        if(!nv_boot_ms(&now)||now-start>=650){ok=false;break;}
        (void)poll(NULL,0,5);
    }
    if(reaped!=pid){if(reaped<0&&errno==ECHILD)return;(void)kill(pid,SIGKILL);while(waitpid(pid,&status,0)<0&&errno==EINTR){}return;}
    if(!ok||!done||!WIFEXITED(status)||WEXITSTATUS(status)||len>16384)return;
    struct nv_clock clock;
    uint64_t wall=proof&&boot&&nv_boot_ms(&now)&&nv_clock_at(proof,boot,now,&clock)?clock.wall_s:0;
    (void)nv_wg_parse(data,len,wall,out);
}
