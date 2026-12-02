#define _GNU_SOURCE
#include "process-cpu.h"
#include "clock.h"
#include "readers.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static bool token(const char **p,const char *end,const char **start,size_t *len){
    while(*p<end&&(**p==' '||**p=='\t'))++*p;
    *start=*p;
    while(*p<end&&**p!=' '&&**p!='\t'&&**p!='\n')++*p;
    *len=(size_t)(*p-*start);return *len!=0;
}
static bool safe_name(const char *s,size_t n){
    if(!n||n>64)return false;
    unsigned dots=0;
    for(size_t i=0;i<n;i++){
        char c=s[i];
        if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='_'||c=='.'||c=='-'||c=='/'))return false;
        if(c=='.'&&++dots>=3)return false;
    }
    char name[65];memcpy(name,s,n);name[n]=0;
    return !strcasestr(name,"sb_secret_")&&!strcasestr(name,"nxd_")&&!strcasestr(name,"nxe_")&&!strstr(name,"eyJ");
}
bool nv_task_parse(const char *text,size_t len,uint32_t pid,struct nv_task *out){
    if(!text||!out||!pid||!len||len>2048||memchr(text,0,len))return false;
    const char *end=text+len,*open=memchr(text,' ',len),*close=NULL;
    uint64_t found;
    if(!open||open+1>=end||open[1]!='('||!nv_decimal_u64(text,(size_t)(open-text),&found)||found!=pid)return false;
    // comm can itself contain spaces, newlines and closing parentheses.
    for(const char *p=end;p>open+2;){--p;if(*p==')'&&p+1<end&&p[1]==' '){close=p;break;}}
    if(!close)return false;
    const char *p=close+2,*start;size_t n;
    uint64_t user=0,system=0,birth=0;
    for(unsigned field=3;field<=22;field++){
        if(!token(&p,end,&start,&n))return false;
        if(field==3&&n!=1)return false;
        if(field==14&&!nv_decimal_u64(start,n,&user))return false;
        if(field==15&&!nv_decimal_u64(start,n,&system))return false;
        if(field==22&&!nv_decimal_u64(start,n,&birth))return false;
    }
    if(UINT64_MAX-user<system)return false;
    struct nv_task result={.pid=pid,.start=birth,.ticks=user+system};
    size_t name_len=(size_t)(close-(open+2));
    if(safe_name(open+2,name_len))memcpy(result.name,open+2,name_len);
    else memcpy(result.name,"task",5);
    *out=result;return true;
}
static bool total(const char *text,size_t len,uint64_t *out){
    const char *end=memchr(text,'\n',len);
    if(!end||end-text<4||memcmp(text,"cpu ",4))return false;
    const char *p=text+4,*start;size_t n;uint64_t sum=0;
    for(unsigned i=0;i<8;i++){
        uint64_t v;
        if(!token(&p,end,&start,&n)||!nv_decimal_u64(start,n,&v)||UINT64_MAX-sum<v)return false;
        sum+=v;
    }
    *out=sum;return sum>0;
}
static int by_pid(const void *a,const void *b){
    uint32_t x=((const struct nv_task *)a)->pid,y=((const struct nv_task *)b)->pid;
    return (x>y)-(x<y);
}
bool nv_capture_tasks(int procfd,struct nv_tasks *out){
    if(!out)return false;
    memset(out,0,sizeof *out);
    // Only read the aggregate line, not a potentially enormous /proc/stat.
    char buf[2048];size_t n=0;
    int stat=openat(procfd,"stat",O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(stat>=0){
        ssize_t z;do{z=read(stat,buf,sizeof buf);}while(z<0&&errno==EINTR);
        close(stat);
        if(z>0)out->valid=total(buf,(size_t)z,&out->total);
    }
    if(!out->valid)return nv_boot_ms(&out->source_ms);
    int fd=openat(procfd,".",O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    DIR *dir=fd>=0?fdopendir(fd):NULL;
    if(!dir){if(fd>=0)close(fd);out->valid=false;return nv_boot_ms(&out->source_ms);}
    size_t bytes=0,entries=0;
    for(;;){
        errno=0;struct dirent *e=readdir(dir);
        if(!e){if(errno)out->limited=true;break;}
        if(++entries>4096){out->limited=true;break;}
        uint64_t pid;
        if(!nv_decimal_u64(e->d_name,strlen(e->d_name),&pid)||!pid||pid>UINT32_MAX)continue;
        if(out->count>=NV_TASK_MAX||bytes>=262144){out->limited=true;break;}
        int task=openat(procfd,e->d_name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
        if(task<0)continue;
        bool ok=nv_read_at(task,"stat",buf,sizeof buf,&n);close(task);
        if(!ok)continue;
        if(n>262144-bytes){out->limited=true;break;}
        bytes+=n;
        if(nv_task_parse(buf,n,(uint32_t)pid,&out->row[out->count]))out->count++;
    }
    closedir(dir);
    qsort(out->row,out->count,sizeof out->row[0],by_pid);
    return nv_boot_ms(&out->source_ms);
}
static bool valid(const struct nv_tasks *s){
    if(!s||s->count>NV_TASK_MAX||s->source_ms>NV_SOURCE_TIME_MAX)return false;
    for(size_t i=0;i<s->count;i++){
        const struct nv_task *r=&s->row[i];size_t n=strnlen(r->name,sizeof r->name);
        if(!r->pid||!safe_name(r->name,n)||(i&&s->row[i-1].pid>=r->pid))return false;
    }
    return true;
}
bool nv_tasks_measure(const struct nv_tasks *old,const struct nv_tasks *now,struct nv_task_cpu *out){
    if(!out||!valid(now)||(old&&!valid(old)))return false;
    struct nv_task_cpu m={.status=NV_TASK_BASELINE,.scanned=now->count,.limited=now->limited||(old&&old->limited)};
    if(!now->valid||!old||!old->valid||!old->total||now->total<=old->total||now->source_ms<=old->source_ms){*out=m;return true;}
    m.status=NV_TASK_NO_COMPARABLE;
    uint64_t elapsed=now->total-old->total;size_t j=0;
    for(size_t i=0;i<now->count;i++){
        const struct nv_task *r=&now->row[i];
        while(j<old->count&&old->row[j].pid<r->pid)j++;
        if(j==old->count)break;
        const struct nv_task *prev=&old->row[j];
        if(prev->pid!=r->pid||prev->start!=r->start||prev->ticks>r->ticks)continue;
        uint64_t delta=r->ticks-prev->ticks;
        if(delta>elapsed)continue;
        m.matched++;
        if(!delta)continue;
        m.active++;
        double rate=floor(100000.0*(double)delta/(double)elapsed+0.5)/1000.0;
        char pid[16];(void)snprintf(pid,sizeof pid,"%u",r->pid);
        size_t at=0;
        for(;at<m.reported;at++){
            char other[16];(void)snprintf(other,sizeof other,"%u",m.top[at].pid);
            if(rate>m.top[at].pct||(rate==m.top[at].pct&&strcmp(pid,other)>0))break;
        }
        if(at>=NV_TASK_TOP)continue;
        if(m.reported<NV_TASK_TOP)m.reported++;
        for(size_t k=m.reported-1;k>at;k--)m.top[k]=m.top[k-1];
        m.top[at].pid=r->pid;m.top[at].pct=rate;memcpy(m.top[at].name,r->name,sizeof r->name);
    }
    if(m.matched)m.status=NV_TASK_OBSERVED;
    *out=m;return true;
}
