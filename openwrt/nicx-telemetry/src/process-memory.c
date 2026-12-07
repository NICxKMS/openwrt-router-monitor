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

/* cgroup v2 procd parents. Membership and identities are verified locally;
 * only aggregate counters and safe service names cross the wire. */
#include <sys/stat.h>
static bool cg_label(const char *s){return nv_mem_label(s,81,false)&&strcmp(s,".")&&strcmp(s,"..");}
static int cg_dir(int fd,const char *name){return fd<0?-1:openat(fd,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);}
static bool cg_membership(int proc,const struct nv_service_root *r,char leaf[81]){
    int fd=taskdir(proc,r->pid);if(fd<0)return false;
    char b[512];size_t n;uint64_t a,z;bool ok=false;
    if(identity(fd,r->pid,&a)&&a==r->start&&nv_read_at(fd,"cgroup",b,sizeof b,&n)&&
       identity(fd,r->pid,&z)&&a==z&&!memchr(b,0,n)&&n>14){
        const char prefix[]="0::/services/";size_t k=sizeof prefix-1,l=strlen(r->name);
        if(n>k+l+2&&!memcmp(b,prefix,k)&&!memcmp(b+k,r->name,l)&&b[k+l]=='/'&&b[n-1]=='\n'){
            size_t m=n-k-l-2;
            if(m&&m<81){memcpy(leaf,b+k+l+1,m);leaf[m]=0;ok=cg_label(leaf);}
        }
    }
    close(fd);return ok;
}
static bool cg_number(int fd,const char *file,uint64_t *v){
    char b[64];size_t n;
    return nv_read_at(fd,file,b,sizeof b,&n)&&n&&b[n-1]=='\n'&&value(b,n-1,false,v);
}
static bool cg_controller(int fd,const char *file,bool *active){
    char b[512];size_t n;
    if(!nv_read_at(fd,file,b,sizeof b,&n)||memchr(b,0,n))return false;
    *active=false;
    for(size_t i=0;i<n;){
        while(i<n&&strchr(" \t\n",b[i]))i++;
        size_t j=i;while(j<n&&!strchr(" \t\n",b[j]))j++;
        if(j-i==6&&!memcmp(b+i,"memory",6))*active=true;
        i=j;
    }
    return true;
}
static void cg_fields(int fd,const char *file,struct nv_cgroup_row *r,const char *const *keys,unsigned first,unsigned count){
    char b[8192];size_t n;
    if(!nv_read_at(fd,file,b,sizeof b,&n)||memchr(b,0,n))return;
    uint32_t seen=0,bad=0;
    for(size_t i=0;i<n;){
        const char *end=memchr(b+i,'\n',n-i);if(!end)break;
        size_t l=(size_t)(end-(b+i));
        for(unsigned k=0;k<count;k++){
            size_t z=strlen(keys[k]);if(l<=z||memcmp(b+i,keys[k],z)||b[i+z]!=' ')continue;
            uint32_t bit=1u<<(first+k);
            if((seen&bit)||!value(b+i+z+1,l-z-1,false,&r->v[first+k]))bad|=bit;
            seen|=bit;break;
        }
        i+=l+1;
    }
    r->present|=seen&~bad;
}
static bool cg_same(int fd,int parent,const char *name,struct stat *a){
    struct stat b,c;
    return !fstat(fd,&b)&&!fstatat(parent,name,&c,AT_SYMLINK_NOFOLLOW)&&S_ISDIR(c.st_mode)&&
        a->st_dev==b.st_dev&&a->st_ino==b.st_ino&&a->st_dev==c.st_dev&&a->st_ino==c.st_ino;
}
static int cg_cpu_cmp(const void *a,const void *b){
    int32_t x=*(const int32_t*)a,y=*(const int32_t*)b;return (x>y)-(x<y);
}
bool nv_capture_cgroups(int proc,int root,const struct nv_service_roots *roots,uint32_t agent,struct nv_cgroups *out){
    if(!out||!roots||roots->count>NV_SERVICE_ROOTS)return false;
    memset(out,0,sizeof *out);out->attempted=true;
    char statbuf[16384];size_t n;struct nv_cpu_snapshot cpu;
    // Never treat a surviving subset as the online CPU denominator for
    // service CPU percentages. Preserve unrelated service memory charges.
    if(nv_read_at(proc,"stat",statbuf,sizeof statbuf,&n)&&nv_cpu_parse(statbuf,n,0,&cpu)&&!cpu.incomplete){
        for(size_t i=0;i<cpu.count;i++)if(cpu.rows[i].id>=0)out->cpu[out->cores++]=cpu.rows[i].id;
        qsort(out->cpu,out->cores,sizeof out->cpu[0],cg_cpu_cmp);
    }
    int services=cg_dir(root,"services");
    bool has_mem=false,enabled=false;
    bool inactive=cg_controller(root,"cgroup.controllers",&has_mem)&&has_mem&&
        cg_controller(services,"cgroup.subtree_control",&enabled)&&!enabled;
    bool done[NV_SERVICE_ROOTS]={0};
    /* Alphabetical selection, except the monitoring daemon first. */
    for(size_t pass=0;pass<roots->count;pass++){
        size_t best=roots->count;
        for(size_t i=0;i<roots->count;i++){
            const char *name=roots->row[i].name;
            if(done[i]||!cg_label(name))continue;
            if(best==roots->count||(!strcmp(name,"nicx-telemetry")&&strcmp(roots->row[best].name,name))||
               (strcmp(roots->row[best].name,"nicx-telemetry")&&strcmp(name,roots->row[best].name)<0))best=i;
        }
        if(best==roots->count)break;
        const char *name=roots->row[best].name;out->discovered++;
        struct nv_cgroup_row row={0};memcpy(row.name,name,strlen(name)+1);
        int parent=cg_dir(services,name);struct stat id;
        bool ok=parent>=0&&!fstat(parent,&id);
        char leaves[NV_SERVICE_ROOTS][81];size_t unique=0;
        bool all=true,self=false;
        for(size_t i=0;i<roots->count;i++){
            const struct nv_service_root *r=&roots->row[i];
            if(strcmp(r->name,name))continue;
            done[i]=true;
            if(!ok)continue;
            char leaf[81];if(!cg_membership(proc,r,leaf)){all=false;continue;}
            if(agent&&r->pid==agent&&!strcmp(name,"nicx-telemetry"))self=true;
            size_t j=0;while(j<unique&&strcmp(leaves[j],leaf))j++;
            if(j<unique)continue;
            int inst=cg_dir(parent,leaf);if(inst<0){all=false;continue;}
            memcpy(leaves[unique++],leaf,strlen(leaf)+1);
            uint64_t v;if(cg_number(inst,"memory.current",&v))row.memory_instances++;
            close(inst);
        }
        row.verified=(uint32_t)unique;
        if(ok&&unique&&out->count<NV_CGROUP_ROWS){
            static const char *const cpu_keys[]={"usage_usec","user_usec","system_usec"};
            static const char *const mem_keys[]={"anon","file","kernel","slab"};
            static const char *const event_keys[]={"oom","oom_kill"};
            static const char *const mem_files[]={"memory.current","memory.peak","memory.swap.current"};
            cg_fields(parent,"cpu.stat",&row,cpu_keys,0,3);
            // Timestamp the counter sweep independently of later memory and
            // membership I/O. Retain non-CPU measurements if the clock fails.
            if((row.present&7)&&!nv_boot_ms(&row.cpu_ms))row.present&=~7u;
            for(unsigned j=0;j<3;j++)if(cg_number(parent,mem_files[j],&row.v[j+3]))row.present|=1u<<(j+3);
            cg_fields(parent,"memory.stat",&row,mem_keys,6,4);
            cg_fields(parent,"memory.events",&row,event_keys,10,2);
            bool subtree=false;
            row.state=(row.present&8)?(all&&row.memory_instances==row.verified&&cg_controller(parent,"cgroup.subtree_control",&subtree)&&subtree?NV_CG_ACTIVE:NV_CG_PARTIAL):
                inactive?NV_CG_INACTIVE:NV_CG_UNAVAILABLE;
            row.dev=(uint64_t)id.st_dev;row.ino=(uint64_t)id.st_ino;
            bool final_seen[NV_SERVICE_ROOTS]={0},changed=false;
            size_t final_count=0;
            for(size_t i=0;i<roots->count;i++)if(!strcmp(roots->row[i].name,name)){
                char leaf[81];if(!cg_membership(proc,&roots->row[i],leaf)){if(row.state==NV_CG_ACTIVE)row.state=NV_CG_PARTIAL;continue;}
                size_t j=0;while(j<unique&&strcmp(leaf,leaves[j]))j++;
                if(j==unique)changed=true;
                else if(!final_seen[j]){final_seen[j]=true;final_count++;}
            }
            // A changed leaf set cannot justify the earlier instance counts.
            // Omit the row rather than publish mismatched parent/leaf evidence.
            if(!changed&&final_count==unique&&cg_same(parent,services,name,&id)&&nv_boot_ms(&row.source_ms)&&row.present){
                out->row[out->count++]=row;
                if(self){
                    for(size_t i=0;i<roots->count;i++)if(roots->row[i].pid==agent&&!strcmp(roots->row[i].name,name)){
                        char leaf[81];out->agent_verified=cg_membership(proc,&roots->row[i],leaf);
                    }
                }
            }
        }
        if(parent>=0)close(parent);
    }
    if(services>=0)close(services);
    return nv_boot_ms(&out->source_ms);
}
bool nv_cgroups_ok(const struct nv_cgroups *c){
    if(!c||c->count>NV_CGROUP_ROWS||c->discovered>NV_SERVICE_ROOTS||c->count>c->discovered||c->cores>=NV_CPU_MAX||c->source_ms>NV_SOURCE_TIME_MAX)return false;
    if(!c->attempted)return !c->count&&!c->discovered&&!c->agent_verified;
    for(unsigned i=0;i<c->cores;i++)if(c->cpu[i]<0||(i&&c->cpu[i]<=c->cpu[i-1]))return false;
    bool agent=false;
    for(unsigned i=0;i<c->count;i++){
        const struct nv_cgroup_row *r=&c->row[i];
        if(!cg_label(r->name)||!r->verified||r->verified>NV_SERVICE_ROOTS||r->memory_instances>r->verified||
           !r->present||r->present>>NV_CGROUP_FIELDS||r->cpu_ms>r->source_ms||r->source_ms>c->source_ms||r->state>NV_CG_ACTIVE||
           ((r->state>=NV_CG_PARTIAL)!=((r->present&8)!=0)))return false;
        for(unsigned j=0;j<NV_CGROUP_FIELDS;j++)if((r->present&(1u<<j))&&r->v[j]>NV_JSON_INT_MAX)return false;
        for(unsigned j=0;j<i;j++)if(!strcmp(r->name,c->row[j].name))return false;
        if(!strcmp(r->name,"nicx-telemetry"))agent=true;
    }
    return !c->agent_verified||agent;
}
