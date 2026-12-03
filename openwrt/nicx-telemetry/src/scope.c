#define _GNU_SOURCE
#include "scope.h"
#include "clock.h"
#include <errno.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <unistd.h>

#define TMPFS_TYPE 0x01021994L
#define ACTIVE "active"
#define STAGE "initializing"
#define MANIFEST "scope"
static bool private_dir(int fd){
    struct stat st;struct statfs fs;
    return !fstat(fd,&st)&&S_ISDIR(st.st_mode)&&st.st_uid==geteuid()&&(st.st_mode&0777)==0700&&
        !fstatfs(fd,&fs)&&fs.f_type==TMPFS_TYPE;
}
static bool private_file(int fd){
    struct stat st;
    return !fstat(fd,&st)&&S_ISREG(st.st_mode)&&st.st_uid==geteuid()&&(st.st_mode&0777)==0600&&st.st_nlink==1;
}
static int directory(int parent,const char *name,bool create){
    if(create&&mkdirat(parent,name,0700)&&errno!=EEXIST)return -1;
    int fd=openat(parent,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(fd>=0&&!private_dir(fd)){close(fd);fd=-1;errno=EPERM;}
    return fd;
}
static bool remove_private(int parent,const char *name){
    int fd=openat(parent,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0)return errno==ENOENT;
    bool ok=private_file(fd);close(fd);
    return ok&&!unlinkat(parent,name,0);
}
static bool remove_init_dir(int parent,const char *name,const char *const *files,size_t n){
    int fd=directory(parent,name,false);
    if(fd<0)return errno==ENOENT;
    bool ok=true;
    for(size_t i=0;i<n&&ok;i++)ok=remove_private(fd,files[i]);
    close(fd);
    // rmdir refuses an unknown entry; never recursively delete.
    return ok&&!unlinkat(parent,name,AT_REMOVEDIR);
}
static bool discard_unpublished(int parent){
    int fd=directory(parent,STAGE,false);
    if(fd<0)return errno==ENOENT;
    static const char *const rt[]={"scheduler-state","scheduler-state.new","scheduler.lock"};
    static const char *const sp[]={"spool-state","spool-state.new","spool.lock"};
    // The unpublished directory cannot have been exposed to the sender.
    // Only initial journal files may be removed; any payload is unexpected.
    bool ok=remove_init_dir(fd,"runtime",rt,sizeof rt/sizeof rt[0])&&
        remove_init_dir(fd,"spool",sp,sizeof sp/sizeof sp[0])&&remove_private(fd,MANIFEST);
    close(fd);return ok&&!unlinkat(parent,STAGE,AT_REMOVEDIR);
}
static bool manifest_write(int fd,const char *origin,const char *device,const char *boot,const char *producer){
    char text[512];
    int n=snprintf(text,sizeof text,"nicx-native-v2\n%s\n%s\n%s\n%s\n",origin,device,boot,producer);
    if(n<0||(size_t)n>=sizeof text)return false;
    int f=openat(fd,MANIFEST,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(f<0)return false;
    bool ok=!fchmod(f,0600);size_t done=0;
    while(ok&&done<(size_t)n){
        ssize_t z=write(f,text+done,(size_t)n-done);
        if(z<0&&errno==EINTR)continue;
        if(z<=0)ok=false;else done+=(size_t)z;
    }
    if(close(f))ok=false;
    return ok;
}
static bool manifest_read(int fd,const char *origin,const char *device,const char *boot,char producer[37]){
    int f=openat(fd,MANIFEST,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(f<0)return false;
    char text[512],prefix[512];size_t used=0;bool ok=private_file(f);
    while(ok&&used<sizeof text){
        ssize_t n=read(f,text+used,sizeof text-used);
        if(n<0&&errno==EINTR)continue;
        if(n<0){ok=false;break;}
        if(!n)break;
        used+=(size_t)n;
    }
    close(f);
    int p=snprintf(prefix,sizeof prefix,"nicx-native-v2\n%s\n%s\n%s\n",origin,device,boot);
    if(!ok||p<0||(size_t)p>=sizeof prefix||used!=(size_t)p+37||
       memcmp(text,prefix,(size_t)p)||text[used-1]!='\n')return false;
    memcpy(producer,text+(size_t)p,36);producer[36]=0;
    return nv_uuid(producer);
}
void nv_scope_close(struct nv_scope *s){
    if(!s)return;
    nv_spool_close(&s->spool);nv_runtime_close(&s->runtime);
    if(s->activefd>=0)close(s->activefd);
    if(s->nsfd>=0)close(s->nsfd);
    if(s->lockfd>=0)close(s->lockfd);
    if(s->rootfd>=0)close(s->rootfd);
    s->activefd=s->nsfd=s->lockfd=s->rootfd=-1;
}
bool nv_scope_open(struct nv_scope *s,int root,const char *origin,const char *device,const char *boot,
    const struct nv_policy policies[NV_PERIODIC_COUNT],uint64_t now){
    if(!s)return false;
    *s=(struct nv_scope){.rootfd=-1,.lockfd=-1,.nsfd=-1,.activefd=-1,
        .runtime={.dirfd=-1,.lockfd=-1},.spool={.dirfd=-1,.lockfd=-1}};
    if(!private_dir(root)||!nv_origin_valid(origin)||!nv_uuid(device)||!nv_uuid(boot)||!policies||(now!=UINT64_MAX&&now>NV_WIRE_TIME_MAX))return false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)if(!nv_validate(i+1,&policies[i]))return false;
    s->rootfd=fcntl(root,F_DUPFD_CLOEXEC,3);
    if(s->rootfd<0)return false;
    s->lockfd=openat(root,"agent.lock",O_RDWR|O_CREAT|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC,0600);
    if(s->lockfd<0||!private_file(s->lockfd)||flock(s->lockfd,LOCK_EX|LOCK_NB))goto bad;
    if(now==UINT64_MAX&&!nv_boot_ms(&now))goto bad;
    s->nsfd=directory(root,"native-v2",true);
    if(s->nsfd<0)goto bad;
    s->activefd=directory(s->nsfd,ACTIVE,false);
    bool create=s->activefd<0;
    if(create&&errno!=ENOENT)goto bad;
    char producer[37];
    if(create){
        if(!discard_unpublished(s->nsfd)||!nv_random_uuid(producer)||mkdirat(s->nsfd,STAGE,0700))goto bad;
        s->activefd=directory(s->nsfd,STAGE,false);
        if(s->activefd<0||!manifest_write(s->activefd,origin,device,boot,producer))goto bad;
    }else if(!manifest_read(s->activefd,origin,device,boot,producer))goto bad;
    int rt=directory(s->activefd,"runtime",create),sp=directory(s->activefd,"spool",create);
    bool ok=rt>=0&&sp>=0&&nv_spool_open(&s->spool,sp,device,boot,producer,create)&&
        nv_runtime_open(&s->runtime,rt,boot,producer,policies,now,create);
    if(rt>=0)close(rt);
    if(sp>=0)close(sp);
    if(!ok)goto bad;
    // A crash before this rename cannot have sent anything. Once active,
    // both validated journals share the same producer and never reset.
    if(create&&renameat(s->nsfd,STAGE,s->nsfd,ACTIVE))goto bad;
    memcpy(s->origin,origin,strlen(origin)+1);return true;
bad:
    nv_scope_close(s);return false;
}

/* Count allocated pages, not logical lengths. Bounded read-only walk of
 * the private native namespace; unsafe links/owners and excessive entries fail closed. */
static bool measure_dir(int fd,unsigned depth,unsigned *entries,uint64_t *total){
    if(depth>3||!private_dir(fd))return false;
    int copy=openat(fd,".",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    if(copy<0)return false;
    DIR *d=fdopendir(copy);if(!d){close(copy);return false;}
    bool ok=true;
    struct stat st;
    if(fstat(fd,&st)||st.st_blocks<0)ok=false;
    if(ok)*total+=(uint64_t)st.st_blocks*512;
    while(ok){
        errno=0;struct dirent *e=readdir(d);
        if(!e){ok=errno==0;break;}
        if(!strcmp(e->d_name,".")||!strcmp(e->d_name,".."))continue;
        if(++*entries>NV_SPOOL_ITEMS+32||fstatat(fd,e->d_name,&st,AT_SYMLINK_NOFOLLOW)||st.st_uid!=geteuid()||st.st_blocks<0){ok=false;break;}
        if(S_ISDIR(st.st_mode)){
            int child=directory(fd,e->d_name,false);
            if(child<0){ok=false;break;}
            ok=measure_dir(child,depth+1,entries,total);
            close(child);
        }else if(S_ISREG(st.st_mode)&&(st.st_mode&0777)==0600&&st.st_nlink==1){
            uint64_t blocks=(uint64_t)st.st_blocks;
            if(blocks>UINT64_MAX/512||*total>UINT64_MAX-blocks*512){ok=false;break;}
            *total+=blocks*512;
        }else ok=false;
    }
    closedir(d);return ok;
}
bool nv_scope_allocated(const struct nv_scope *s,uint64_t *bytes){
    if(!s||s->nsfd<0||!bytes)return false;
    uint64_t total=0;unsigned entries=0;
    if(!measure_dir(s->nsfd,0,&entries,&total))return false;
    *bytes=total;return true;
}
