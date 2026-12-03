#define _GNU_SOURCE
#include "process-memory.h"
#include "process-cpu.h"
#include "readers.h"
#include "clock.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <stdlib.h>

bool nv_mem_label(const char *s,size_t cap,bool package){
    if(!s)return false;
    size_t n=strnlen(s,cap);
    if(!n||n==cap)return false;
    unsigned dots=0;
    for(size_t i=0;i<n;i++){
        char c=s[i];
        if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||strchr("_.+@-",c)||(package&&c=='~')))return false;
        if(!package&&c=='.'&&++dots>=3)return false;
    }
    return !strcasestr(s,"nxd_")&&!strcasestr(s,"nxe_")&&!strcasestr(s,"sb_secret_")&&!strstr(s,"eyJ")&&!strstr(s,"::");
}
static bool value(const char *s,size_t n,bool kb,uint64_t *v){
    while(n&&(*s==' '||*s=='\t')){s++;n--;}
    while(n&&(s[n-1]==' '||s[n-1]=='\t'))n--;
    if(kb){if(n<3||memcmp(s+n-3," kB",3))return false;n-=3;while(n&&s[n-1]==' ')n--;}
    return nv_decimal_u64(s,n,v)&&*v<=NV_JSON_INT_MAX;
}
static bool field(const char *line,size_t len,const char *key,const char **s,size_t *n){
    size_t k=strlen(key);
    if(len<k||memcmp(line,key,k))return false;
    *s=line+k;*n=len-k;return true;
}
bool nv_mem_status(const char *s,size_t n,uint32_t pid,struct nv_task_mem *out){
    if(!s||!n||n>8192||memchr(s,0,n)||!out||!pid)return false;
    struct nv_task_mem row={.pid=pid};
    unsigned seen=0;
    for(size_t i=0;i<n;){
        const char *line=s+i,*end=memchr(line,'\n',n-i);
        if(!end)return false;
        size_t len=(size_t)(end-line),z=0;const char *v=NULL;uint64_t num;
        if(field(line,len,"Pid:",&v,&z)){
            if((seen&1)||!value(v,z,false,&num)||num!=pid)return false;
            seen|=1;
        }else if(field(line,len,"PPid:",&v,&z)){
            if((seen&2)||!value(v,z,false,&num)||num>UINT32_MAX)return false;
            seen|=2;row.ppid=(uint32_t)num;
        }else if(field(line,len,"Name:",&v,&z)){
            if(seen&4)return false;
            seen|=4;
            while(z&&(*v==' '||*v=='\t')){v++;z--;}
            if(z&&z<sizeof row.name)memcpy(row.name,v,z);
            if(!nv_mem_label(row.name,sizeof row.name,false))memcpy(row.name,"task",5);
        }else if(field(line,len,"VmRSS:",&v,&z)){
            if((seen&8)||!value(v,z,true,&num))return false;
            seen|=8;row.v[NV_TASK_RSS]=num;row.present|=1u<<NV_TASK_RSS;
        }
        i+=len+1;
    }
    if(seen!=15)return false; /* kernel threads have no VmRSS */
    *out=row;return true;
}
bool nv_mem_smaps(const char *s,size_t n,struct nv_task_mem *out){
    if(!s||!n||n>8192||memchr(s,0,n)||!out)return false;
    static const char *const names[]={"Pss:","Pss_Anon:","Pss_File:","Pss_Shmem:","SwapPss:","Private_Hugetlb:","Swap:","Private_Clean:","Private_Dirty:"};
    static const unsigned ids[]={NV_TASK_PSS,NV_TASK_ANON,NV_TASK_FILE,NV_TASK_SHMEM,NV_TASK_SWAP_PSS,NV_TASK_HUGE,NV_TASK_SWAP};
    uint64_t vals[9]={0};unsigned seen=0;
    for(size_t i=0;i<n;){
        const char *line=s+i,*end=memchr(line,'\n',n-i);
        if(!end)return false;
        size_t len=(size_t)(end-line);
        for(unsigned j=0;j<9;j++){
            const char *v;size_t z;
            if(!field(line,len,names[j],&v,&z))continue;
            if((seen&(1u<<j))||!value(v,z,true,&vals[j]))return false;
            seen|=1u<<j;break;
        }
        i+=len+1;
    }
    for(unsigned j=0;j<7;j++)if(seen&(1u<<j)){out->v[ids[j]]=vals[j];out->present|=1u<<ids[j];}
    if((seen&384)==384&&vals[7]<=NV_JSON_INT_MAX-vals[8]){
        out->v[NV_TASK_USS]=vals[7]+vals[8];out->present|=1u<<NV_TASK_USS;
    }
    return true;
}
static int taskdir(int procfd,uint32_t pid){
    char name[16];int n=snprintf(name,sizeof name,"%u",pid);
    if(n<=0||(size_t)n>=sizeof name)return -1;
    return openat(procfd,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
}
static bool identity(int fd,uint32_t pid,uint64_t *start){
    char text[2048];size_t n;struct nv_task row;
    if(!nv_read_at(fd,"stat",text,sizeof text,&n)||!nv_task_parse(text,n,pid,&row))return false;
    *start=row.start;return true;
}
bool nv_mem_identity(int procfd,uint32_t pid,uint64_t *start){
    int fd=taskdir(procfd,pid);
    if(fd<0)return false;
    bool ok=identity(fd,pid,start);close(fd);return ok;
}
static int cmp(const void *a,const void *b){
    uint32_t x=((const struct nv_task_mem *)a)->pid,y=((const struct nv_task_mem *)b)->pid;
    return (x>y)-(x<y);
}
bool nv_capture_task_memory(int procfd,bool pss,struct nv_mem_capture *out){
    if(!out)return false;
    memset(out,0,sizeof *out);
    int fd=openat(procfd,".",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    DIR *d=fd>=0?fdopendir(fd):NULL;
    if(!d){if(fd>=0)close(fd);return nv_boot_ms(&out->source_ms);}
    out->available=true;
    char text[8192];size_t entries=0;
    for(;;){
        errno=0;struct dirent *e=readdir(d);
        if(!e){if(errno)out->available=false;break;}
        if(++entries>4096){out->available=false;break;}
        uint64_t pid;
        if(!nv_decimal_u64(e->d_name,strlen(e->d_name),&pid)||!pid||pid>UINT32_MAX)continue;
        int t=taskdir(procfd,(uint32_t)pid);
        if(t<0)continue;
        struct nv_task_mem row;uint64_t start,end;size_t n;
        bool ok=identity(t,(uint32_t)pid,&start)&&nv_read_at(t,"status",text,sizeof text,&n)&&nv_mem_status(text,n,(uint32_t)pid,&row);
        if(ok){
            out->observed++;
            if(out->count<NV_MEM_TASKS){
                if(pss&&nv_read_at(t,"smaps_rollup",text,sizeof text,&n))(void)nv_mem_smaps(text,n,&row);
                if(identity(t,(uint32_t)pid,&end)&&start==end){row.start=start;out->row[out->count++]=row;}
            }
        }
        close(t);
    }
    closedir(d);qsort(out->row,out->count,sizeof out->row[0],cmp);
    return nv_boot_ms(&out->source_ms);
}
