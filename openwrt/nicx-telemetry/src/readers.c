#define _GNU_SOURCE
#include "readers.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>

static bool basename_ok(const char *s) {
    if(!s||!*s||!strcmp(s,".")||!strcmp(s,".."))return false;
    for(;*s;s++)if(*s=='/'||*s=='\\')return false;
    return true;
}
bool nv_read_at(int dirfd,const char *name,char *buffer,size_t capacity,size_t *used) {
    if(!basename_ok(name)||!buffer||!capacity||capacity>NV_PROC_SCRATCH_MAX||!used)return false;
    int fd=openat(dirfd,name,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return false;
    struct stat st;bool ok=false;size_t n=0;
    // sysfs commonly advertises st_size=4096 for a short scalar.
    // Bound actual bytes read, not the pseudo-file's metadata size.
    if(fstat(fd,&st)||!S_ISREG(st.st_mode))goto done;
    while(n<capacity){
        ssize_t r=read(fd,buffer+n,capacity-n);
        if(r<0&&errno==EINTR)continue;
        if(r<0)goto done;
        if(!r){ok=true;break;}
        n+=(size_t)r;
    }
    if(n==capacity){
        char extra;ssize_t r;
        do{r=read(fd,&extra,1);}while(r<0&&errno==EINTR);
        ok=r==0;
    }
    if(ok)*used=n;
done:
    close(fd);return ok;
}
bool nv_capture_cpu(int procfd,char *scratch,size_t capacity,struct nv_cpu_capture *out){
    if(!out||!scratch||!capacity)return false;
    struct nv_cpu_capture c={0};
    size_t n;
    c.stat_valid=nv_read_at(procfd,"stat",scratch,capacity,&n)&&nv_cpu_parse(scratch,n,0,&c.stat);
    char load[256];
    c.load_valid=nv_read_at(procfd,"loadavg",load,sizeof load,&n)&&nv_load1_parse(load,n,&c.load1);
    if(!nv_boot_ms(&c.source_ms))return false;
    c.stat.source_ms=c.source_ms;
    *out=c;return true;
}
bool nv_capture_memory(int procfd,char *scratch,size_t capacity,uint64_t *source_ms,struct nv_memory *out,bool *valid){
    if(!scratch||!capacity||!source_ms||!out||!valid)return false;
    size_t n;struct nv_memory m={0};uint64_t now;
    bool ok=nv_read_at(procfd,"meminfo",scratch,capacity,&n)&&nv_memory_parse(scratch,n,&m);
    if(!nv_boot_ms(&now))return false;
    *source_ms=now;*out=m;*valid=ok;return true;
}
bool nv_capture_temperature(int zonefd,uint64_t *source_ms,double *value,bool *valid){
    if(!source_ms||!value||!valid)return false;
    char text[64];size_t n;double v=0;uint64_t now;
    bool ok=nv_read_at(zonefd,"temp",text,sizeof text,&n)&&nv_temperature_parse(text,n,&v);
    if(!nv_boot_ms(&now))return false;
    *source_ms=now;*value=v;*valid=ok;return true;
}
static bool uint_at(int dirfd,const char *name,uint64_t *value){
    char data[32];size_t n;
    if(!nv_read_at(dirfd,name,data,sizeof data,&n)||!n)return false;
    if(data[n-1]=='\n')n--;
    return nv_decimal_u64(data,n,value);
}
static bool iface_ok(const char name[16]){
    size_t n=strnlen(name,16);
    if(!n||n==16||!strcmp(name,".")||!strcmp(name,".."))return false;
    for(size_t i=0;i<n;i++){
        char c=name[i];
        if(!((c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||
             c=='_'||c=='.'||c==':'||c=='-'))return false;
    }
    return true;
}
static bool identity_at(int fd,struct nv_link *r){
    uint64_t v;
    if(!uint_at(fd,"ifindex",&v)||!v||v>INT32_MAX)return false;
    r->ifindex=(uint32_t)v;
    r->iflink_known=uint_at(fd,"iflink",&v)&&v>0&&v<=INT32_MAX;
    if(r->iflink_known)r->iflink=(uint32_t)v;
    r->carrier_known=uint_at(fd,"carrier_changes",&v);
    if(r->carrier_known)r->carrier_changes=v;
    return true;
}
static bool same_identity(const struct nv_link *a,const struct nv_link *b){
    return a->ifindex==b->ifindex&&a->iflink_known==b->iflink_known&&
        (!a->iflink_known||a->iflink==b->iflink)&&a->carrier_known==b->carrier_known&&
        (!a->carrier_known||a->carrier_changes==b->carrier_changes);
}
static bool read_link(int netfd,const struct nv_link_selection *s,struct nv_link *out){
    if(s->role<NV_WAN||s->role>NV_UPLINK3||!iface_ok(s->name))return false;
    // /sys/class/net entries are kernel-controlled symlinks. The trusted
    // class directory is supplied by the caller, not remote input.
    int fd=openat(netfd,s->name,O_RDONLY|O_CLOEXEC|O_DIRECTORY);
    if(fd<0)return false;
    struct nv_link row={.role=s->role},after={0};bool ok=false;
    memcpy(row.name,s->name,sizeof row.name);
    if(!identity_at(fd,&row))goto done;
    int stats=openat(fd,"statistics",O_RDONLY|O_CLOEXEC|O_DIRECTORY|O_NOFOLLOW);
    if(stats<0)goto done;
    ok=uint_at(stats,"rx_bytes",&row.rx)&&uint_at(stats,"tx_bytes",&row.tx);
    close(stats);
    if(!ok)goto done;
    // Reopen the named class entry to catch removal/replacement while
    // the original directory descriptor was still held.
    int check=openat(netfd,s->name,O_RDONLY|O_CLOEXEC|O_DIRECTORY);
    ok=check>=0&&identity_at(check,&after)&&same_identity(&row,&after);
    if(check>=0)close(check);
    if(ok)*out=row;
done:
    close(fd);return ok;
}
bool nv_capture_scoped_links(int netfd,const struct nv_link_selection *selected,size_t count,
    bool discovery_complete,const struct nv_uplink_config *config,struct nv_links *out){
    if(!out||count>NV_LINK_MAX||(count&&!selected)||!nv_uplink_config_valid(config))return false;
    struct nv_links result={.discovery_complete=discovery_complete,.uplinks=*config};
    struct nv_link rows[NV_LINK_MAX];bool usable[NV_LINK_MAX]={0},ambiguous[NV_LINK_MAX]={0};
    bool lan_unknown=false;
    // Reject ambiguous role/name mappings even if one of the reads fails.
    // Otherwise a transient failure during an aliased sweep could make a
    // shared physical interface appear authoritative for one role.
    for(size_t i=0;i<count;i++){
        if(!iface_ok(selected[i].name)||!nv_link_role_valid(config,selected[i].role))return false;
        for(size_t j=0;j<i;j++)if(selected[i].role==selected[j].role||!strcmp(selected[i].name,selected[j].name)){
            ambiguous[i]=ambiguous[j]=true;
            if(selected[i].role!=NV_LAN||selected[j].role!=NV_LAN)result.discovery_complete=false;
        }
    }
    // Still inspect known aliases' ifindex: they may also alias a third
    // interface name, which must not acquire authoritative accounting.
    for(size_t i=0;i<count;i++){
        usable[i]=read_link(netfd,&selected[i],&rows[i]);
        if(!usable[i]&&selected[i].role!=NV_LAN)result.discovery_complete=false;
        if(config->enabled&&!usable[i]&&selected[i].role==NV_LAN)lan_unknown=true;
    }
    for(size_t i=0;i<count;i++)if(usable[i])for(size_t j=0;j<i;j++)if(usable[j]&&rows[i].ifindex==rows[j].ifindex){
        ambiguous[i]=ambiguous[j]=true;
        if(rows[i].role!=NV_LAN||rows[j].role!=NV_LAN)result.discovery_complete=false;
    }
    // Dynamic billing excludes LAN. A known LAN alias is pruned above;
    // an unreadable selected LAN identity cannot exclude any alias.
    if(lan_unknown)result.discovery_complete=false;
    else for(size_t i=0;i<count;i++)if(usable[i]&&!ambiguous[i])result.rows[result.count++]=rows[i];
    if(!nv_boot_ms(&result.source_ms))return false;
    *out=result;return true;
}

bool nv_capture_links(int netfd,const struct nv_link_selection *selected,size_t count,
    bool discovery_complete,struct nv_links *out){
    const struct nv_uplink_config legacy={0};
    return nv_capture_scoped_links(netfd,selected,count,discovery_complete,&legacy,out);
}

bool nv_capture_conntrack(int netfilterfd,struct nv_offload offload,uint64_t *source_ms,struct nv_conntrack *out){
    if(!source_ms||!out||offload.software<NV_UNKNOWN||offload.software>NV_ON||
       offload.hardware<NV_UNKNOWN||offload.hardware>NV_ON)return false;
    struct nv_conntrack c={.offload=offload};
    c.count_valid=uint_at(netfilterfd,"nf_conntrack_count",&c.count)&&c.count<=NV_JSON_INT_MAX;
    c.max_valid=uint_at(netfilterfd,"nf_conntrack_max",&c.max)&&c.max<=NV_JSON_INT_MAX;
    uint64_t now;
    if(!nv_boot_ms(&now))return false;
    *source_ms=now;*out=c;return true;
}
static struct nv_volume capture_volume(int fd){
    struct nv_volume out={0};
    struct stat st;struct statvfs v;
    if(fd<0||fstat(fd,&st)||!S_ISDIR(st.st_mode)||fstatvfs(fd,&v))return out;
    (void)nv_volume_from_blocks((uint64_t)v.f_blocks,(uint64_t)v.f_bfree,
        (uint64_t)v.f_bavail,(uint64_t)(v.f_frsize?v.f_frsize:v.f_bsize),&out);
    return out;
}
bool nv_capture_filesystems(int overlayfd,int tmpfd,uint64_t *source_ms,struct nv_filesystems *out){
    if(!source_ms||!out)return false;
    struct nv_filesystems files={.overlay=capture_volume(overlayfd),.tmp=capture_volume(tmpfd)};
    uint64_t now;if(!nv_boot_ms(&now))return false;
    *source_ms=now;*out=files;return true;
}
