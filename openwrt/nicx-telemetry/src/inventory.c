#define _GNU_SOURCE
#include "inventory.h"
#include "readers.h"
#include "pressure.h"
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <zlib.h>

static const char *const flags[NV_KERNEL_FLAGS]={"PROC_PAGE_MONITOR","PSI","MEMCG","SLUB_DEBUG","CPU_FREQ_STAT","TASKSTATS","TASK_DELAY_ACCT","SCHEDSTATS","MEM_ALLOC_PROFILING","IRQ_TIME_ACCOUNTING","NET_FLOW_LIMIT"};
/* These callers use compile-time paths, not UCI/remote input. The
 * intermediate proc/self link is intentional; final symlinks and special
 * files are refused. All reads have an explicit byte bound. */
static int file(int root,const char *path){
    int fd=openat(root,path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd>=0){struct stat st;if(fstat(fd,&st)||!S_ISREG(st.st_mode)){close(fd);errno=EINVAL;return -1;}}
    return fd;
}
static bool read_text(int root,const char *path,char *buf,size_t cap,size_t *len){
    int fd=file(root,path);if(fd<0)return false;
    size_t n=0;bool ok=false;
    while(n<cap){ssize_t r=read(fd,buf+n,cap-n);if(r<0&&errno==EINTR)continue;if(r<0)break;if(!r){ok=true;break;}n+=(size_t)r;}
    close(fd);
    if(!ok||n>=cap)return false;
    buf[n]=0;*len=n;return true;
}
static bool safe_text(const char *s,size_t n,bool version){
    if(!n)return false;
    for(size_t i=0;i<n;i++){
        unsigned char c=(unsigned char)s[i];
        if((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||(c&&strchr("_.+~-",(int)c)))continue;
        if(!version&&strchr(" /(),[]",(int)c)&&c!=0)continue;
        return false;
    }
    /* No credential-like text even if a local image was mislabelled. */
    static const char *const secret[]={"password","passwd","passphrase","token","secret","authorization","api_key","private_key","ssid","psk","ghp_","github_pat_","xoxb-","xoxp-","aiza"};
    for(size_t i=0;i<sizeof secret/sizeof *secret;i++)if(strcasestr(s,secret[i]))return false;
    return true;
}
static void copy_text(char *out,size_t cap,const char *s,size_t n,bool version){
    if(n>=cap)return;
    char tmp[257];if(n>=sizeof tmp)return;
    memcpy(tmp,s,n);tmp[n]=0;
    if(!safe_text(tmp,n,version))return;
    memcpy(out,tmp,n+1);
}
static void read_field(int root,const char *path,char *out,size_t cap,bool version){
    char buf[258];size_t n;
    if(!read_text(root,path,buf,sizeof buf,&n))return;
    if(n&&buf[n-1]=='\n')n--;
    copy_text(out,cap,buf,n,version);
}
static bool hex(const char *s,size_t n){
    for(size_t i=0;i<n;i++)if(!((s[i]>='0'&&s[i]<='9')||(s[i]>='a'&&s[i]<='f')))return false;
    return true;
}
static void release(int root,struct nv_inventory *out){
    char buf[8193];size_t n;
    if(!read_text(root,"etc/openwrt_release",buf,sizeof buf,&n)||memchr(buf,0,n))return;
    const char *const keys[]={"DISTRIB_RELEASE=","DISTRIB_REVISION=","DISTRIB_TARGET=","DISTRIB_DESCRIPTION="};
    char *const dest[]={out->version,out->revision,out->target,out->description};bool seen[4]={0};
    for(char *line=buf,*next;line;line=next){
        next=strchr(line,'\n');if(next)*next++=0;
        for(size_t i=0;i<4;i++){
            size_t k=strlen(keys[i]);if(strncmp(line,keys[i],k))continue;
            if(seen[i]){dest[i][0]=0;continue;}
            seen[i]=true;const char *s=line+k;size_t len=strlen(s);
            if(len>=2&&s[0]=='\''&&s[len-1]=='\'')copy_text(dest[i],257,s+1,len-2,false);
        }
    }
}
static void build(int root,struct nv_inventory *out){
    char buf[4097];size_t n;
    if(!read_text(root,"rom/etc/jidu6111-build",buf,sizeof buf,&n)||memchr(buf,0,n))return;
    bool seen[2]={0};
    for(char *line=buf,*next;line;line=next){
        next=strchr(line,'\n');if(next)*next++=0;
        const char *const keys[]={"source_commit=","build_id="};
        char *const dest[]={out->source_commit,out->build_id};
        const size_t sizes[]={40,32};
        for(size_t i=0;i<2;i++){
            size_t k=strlen(keys[i]);if(strncmp(line,keys[i],k))continue;
            if(seen[i]){dest[i][0]=0;continue;}
            seen[i]=true;const char *s=line+k;
            if(strlen(s)==sizes[i]&&hex(s,sizes[i]))memcpy(dest[i],s,sizes[i]+1);
        }
    }
}
static void flag_line(char *line,char result[NV_KERNEL_FLAGS],bool seen[NV_KERNEL_FLAGS],bool duplicate[NV_KERNEL_FLAGS]){
    for(size_t i=0;i<NV_KERNEL_FLAGS;i++){
        char yes[80],no[80];
        int a=snprintf(yes,sizeof yes,"CONFIG_%s=",flags[i]),b=snprintf(no,sizeof no,"# CONFIG_%s is not set",flags[i]);
        if(a<0||b<0||(size_t)a>=sizeof yes||(size_t)b>=sizeof no)continue;
        char value=0;
        if(!strncmp(line,yes,(size_t)a)&&strlen(line)==(size_t)a+1&&strchr("ymn",line[a]))value=line[a];
        else if(!strcmp(line,no))value='n';
        if(!value)continue;
        if(seen[i])duplicate[i]=true;
        seen[i]=true;result[i]=duplicate[i]?0:value;
    }
}
/* Decompress the fixed kernel file at startup only. Retain just eleven flags,
 * reject partial/corrupt streams and bound decompressed bytes and lines. */
static void kernel_flags(int root,char out[NV_KERNEL_FLAGS]){
    int fd=file(root,"proc/config.gz");if(fd<0)return;
    gzFile g=gzdopen(fd,"rb");if(!g){close(fd);return;}
    char result[NV_KERNEL_FLAGS]={0};bool seen[NV_KERNEL_FLAGS]={0},dup[NV_KERNEL_FLAGS]={0};
    char line[256];size_t used=0,total=0;bool overflow=false,ok=!gzdirect(g);
    unsigned char buf[4096];
    while(ok){
        int n=gzread(g,buf,(unsigned)sizeof buf);
        if(n<0){ok=false;break;}
        if(n==0){ok=gzeof(g)!=0;break;}
        if((size_t)n>524288u-total){ok=false;break;}total+=(size_t)n;
        for(int i=0;i<n;i++){
            if(buf[i]=='\n'){
                if(!overflow){line[used]=0;flag_line(line,result,seen,dup);}
                used=0;overflow=false;
            }else if(buf[i]==0)overflow=true;
            else if(used<sizeof line-1)line[used++]=(char)buf[i];
            else overflow=true;
        }
    }
    if(gzclose(g)!=Z_OK)ok=false;
    if(ok&&used==0&&!overflow)memcpy(out,result,sizeof result);
}
void nv_inventory_read(int root,struct nv_inventory *out){
    memset(out,0,sizeof *out);
    read_field(root,"usr/lib/nicx-telemetry/version",out->agent_version,sizeof out->agent_version,true);
    if(!out->agent_version[0])strcpy(out->agent_version,"unknown");
    read_field(root,"tmp/sysinfo/model",out->model,sizeof out->model,false);
    read_field(root,"proc/sys/kernel/osrelease",out->kernel,sizeof out->kernel,true);
    release(root,out);build(root,out);kernel_flags(root,out->flags);
    char dt[32];size_t n;
    if(read_text(root,"sys/firmware/devicetree/base/soc@0/wifi@c000000/status",dt,sizeof dt,&n)){
        if(n&&dt[n-1]==0)n--;
        if(n==4&&!memcmp(dt,"okay",4))strcpy(out->radio_profile,"dual-band");
        else if(n==8&&!memcmp(dt,"disabled",8))strcpy(out->radio_profile,"wcss-off");
    }
}
static enum nv_cap_state missing(char flag){
    return flag=='n'?NV_CAP_NOT_COMPILED:flag=='y'||flag=='m'?NV_CAP_UNAVAILABLE:NV_CAP_UNKNOWN;
}
static enum nv_cap_state interface(int root,const char *path,char flag){
    int fd=file(root,path);
    if(fd>=0){close(fd);return NV_CAP_EXPOSED;}
    return errno==EACCES||errno==EPERM?NV_CAP_PERMISSION:missing(flag);
}
static enum nv_cap_state toggle(int root,const char *path,char flag){
    enum nv_cap_state s=interface(root,path,flag);
    if(s!=NV_CAP_EXPOSED)return s;
    char buf[8];size_t n;
    if(!read_text(root,path,buf,sizeof buf,&n))return NV_CAP_TEMPORARY;
    if(n&&buf[n-1]=='\n')n--;
    if(n==1&&buf[0]=='0')return NV_CAP_INACTIVE;
    if(n==1&&buf[0]=='1')return NV_CAP_ACTIVE;
    return NV_CAP_UNKNOWN;
}
static bool word(const char *s,const char *key){
    size_t k=strlen(key);
    for(const char *p=s;*p;){
        p+=strspn(p," \t\n");size_t n=strcspn(p," \t\n");if(n==k&&!memcmp(p,key,k))return true;p+=n;
    }
    return false;
}
static bool pss_value(char *s){
    for(char *line=s,*next;line;line=next){
        next=strchr(line,'\n');if(next)*next++=0;
        if(strncmp(line,"Pss:",4))continue;
        const char *p=line+4;p+=strspn(p," \t");size_t n=strspn(p,"0123456789");
        uint64_t v;if(n&&nv_decimal_u64(p,n,&v)){p+=n;p+=strspn(p," \t");if(!strcmp(p,"kB"))return true;}
    }
    return false;
}
void nv_capabilities_read(int root,const struct nv_inventory *i,struct nv_capabilities *out){
    memset(out,0,sizeof *out);char buf[8193];size_t n;
    out->state[0]=interface(root,"proc/self/smaps_rollup",i->flags[0]);
    if(out->state[0]==NV_CAP_EXPOSED)out->state[0]=read_text(root,"proc/self/smaps_rollup",buf,sizeof buf,&n)&&!memchr(buf,0,n)&&pss_value(buf)?NV_CAP_ACTIVE:NV_CAP_TEMPORARY;
    out->state[1]=interface(root,"proc/pressure/cpu",i->flags[1]);
    if(out->state[1]==NV_CAP_EXPOSED){
        struct nv_pressure p={0};
        out->state[1]=read_text(root,"proc/pressure/cpu",buf,sizeof buf,&n)&&nv_pressure_psi(0,buf,n,&p)&&p.psi[0].total.present?NV_CAP_ACTIVE:NV_CAP_TEMPORARY;
    }
    out->state[2]=interface(root,"proc/slabinfo",i->flags[3]);
    enum nv_cap_state alloc=interface(root,"proc/allocinfo",i->flags[8]);
    enum nv_cap_state active=toggle(root,"proc/sys/vm/mem_profiling",i->flags[8]);
    out->state[3]=active==NV_CAP_INACTIVE?active:alloc==NV_CAP_EXPOSED?active:alloc;
    out->state[4]=toggle(root,"proc/sys/kernel/task_delayacct",i->flags[6]);
    out->state[5]=toggle(root,"proc/sys/kernel/sched_schedstats",i->flags[7]);
    out->state[6]=missing(i->flags[2]);
    if(read_text(root,"sys/fs/cgroup/cgroup.controllers",buf,sizeof buf,&n)&&!memchr(buf,0,n)){
        if(!word(buf,"memory"))out->state[6]=NV_CAP_UNAVAILABLE;
        else if(read_text(root,"sys/fs/cgroup/services/cgroup.subtree_control",buf,sizeof buf,&n)&&!memchr(buf,0,n))out->state[6]=word(buf,"memory")?NV_CAP_EXPOSED:NV_CAP_INACTIVE;
        else out->state[6]=NV_CAP_UNKNOWN;
    }
}
