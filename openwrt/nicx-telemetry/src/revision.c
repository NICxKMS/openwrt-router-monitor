#define _GNU_SOURCE
#include "revision.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <unistd.h>

#define STATE_NAME "policy-state"
#define TEMP_NAME "policy-state.new"
#define STATE_SIZE 1024
#define REV_MAX UINT64_C(9999999999999)
#define TMPFS_TYPE 0x01021994L

static bool ram_dir(int fd) {
    struct stat st;struct statfs fs;
    return !fstat(fd,&st)&&S_ISDIR(st.st_mode)&&st.st_uid==geteuid()&&
        (st.st_mode&0777)==0700&&!fstatfs(fd,&fs)&&fs.f_type==TMPFS_TYPE;
}
static bool uint_token(char **cursor,char delimiter,uint64_t max,uint64_t *out) {
    char *s=*cursor,*end;
    if(!s||*s<'0'||*s>'9'||(*s=='0'&&s[1]!=delimiter))return false;
    for(end=s;*end>='0'&&*end<='9';end++);
    if(*end!=delimiter)return false;
    uint64_t v=0;
    while(s<end){
        uint64_t d=(uint64_t)(*s++-'0');
        if(d>max||v>(max-d)/10)return false;
        v=v*10+d;
    }
    *cursor=end+1;*out=v;return true;
}
static bool body(const struct nv_policy p[NV_PERIODIC_COUNT],char out[STATE_SIZE],size_t *len) {
    if(!p)return false;
    size_t used=0;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        if(!nv_validate(i+1,&p[i]))return false;
        int n=snprintf(out+used,STATE_SIZE-used,"%u %u %" PRIu32 " %" PRIu32 " %" PRIu32 "\n",
            (unsigned)p[i].enabled,(unsigned)p[i].mode,p[i].publish_s,p[i].sample_s,p[i].points);
        if(n<0||(size_t)n>=STATE_SIZE-used)return false;
        used+=(size_t)n;
    }
    *len=used;return true;
}
static bool parse_body(char *s) {
    for(unsigned i=1;i<=NV_PERIODIC_COUNT;i++){
        uint64_t en,mode,pub,sample,pts;
        if(!uint_token(&s,' ',1,&en)||!uint_token(&s,' ',1,&mode)||
           !uint_token(&s,' ',UINT32_MAX,&pub)||!uint_token(&s,' ',UINT32_MAX,&sample)||
           !uint_token(&s,'\n',UINT32_MAX,&pts))return false;
        struct nv_policy p={en!=0,(enum nv_mode)mode,(uint32_t)pub,(uint32_t)sample,(uint32_t)pts};
        if(!nv_validate(i,&p))return false;
    }
    return *s=='\0';
}
static bool read_state(int dirfd,const char *boot,const char *producer,
    char state[STATE_SIZE],uint64_t *revision,char **policy) {
    *revision=0;*policy=NULL;
    int fd=openat(dirfd,STATE_NAME,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return errno==ENOENT;
    bool ok=false;size_t used=0;struct stat st;
    if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_uid!=geteuid()||
       (st.st_mode&0777)!=0600||st.st_nlink!=1||st.st_size<=0||st.st_size>=STATE_SIZE)goto done;
    while(used<STATE_SIZE){
        ssize_t n=read(fd,state+used,STATE_SIZE-used);
        if(n<0&&errno==EINTR)continue;
        if(n<0)goto done;
        if(!n)break;
        used+=(size_t)n;
    }
    if(used<77||used>=STATE_SIZE||memchr(state,0,used))goto done;
    state[used]='\0';
    if(memcmp(state,boot,36)||state[36]!=' '||memcmp(state+37,producer,36)||state[73]!=' ')goto done;
    char *cursor=state+74;
    uint64_t rev;
    if(!uint_token(&cursor,'\n',REV_MAX,&rev)||!rev||!parse_body(cursor))goto done;
    *revision=rev;*policy=cursor;ok=true;
done:
    close(fd);return ok;
}
bool nv_revision_prepare(int dirfd,const char *boot,const char *producer,
    const struct nv_policy p[NV_PERIODIC_COUNT],struct nv_revision *out) {
    if(!out||!nv_uuid(boot)||!nv_uuid(producer)||!ram_dir(dirfd))return false;
    char previous[STATE_SIZE],encoded[STATE_SIZE],*policy;size_t len;uint64_t revision;
    if(!body(p,encoded,&len)||!read_state(dirfd,boot,producer,previous,&revision,&policy))return false;
    bool changed=!policy||strlen(policy)!=len||memcmp(policy,encoded,len)!=0;
    if(changed&&revision==REV_MAX)return false;
    struct nv_revision result={.prior=revision,.revision=revision+(changed?1:0),.changed=changed};
    memcpy(result.policy,p,sizeof result.policy);
    *out=result;
    return true;
}
static bool write_all(int fd,const char *s,size_t left) {
    while(left){
        ssize_t n=write(fd,s,left);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)return false;
        s+=n;left-=(size_t)n;
    }
    return true;
}
bool nv_revision_commit(int dirfd,const char *boot,const char *producer,
    const struct nv_policy p[NV_PERIODIC_COUNT],const struct nv_revision *plan) {
    struct nv_revision current;
    if(!plan||!nv_revision_prepare(dirfd,boot,producer,p,&current)||
       current.prior!=plan->prior||current.revision!=plan->revision||current.changed!=plan->changed)return false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        const struct nv_policy *a=&current.policy[i],*b=&plan->policy[i];
        if(a->enabled!=b->enabled||a->mode!=b->mode||a->sample_s!=b->sample_s||
           a->publish_s!=b->publish_s||a->points!=b->points)return false;
    }
    if(!current.changed)return true;
    char encoded[STATE_SIZE],prefix[128];size_t len;
    if(!body(p,encoded,&len))return false;
    int n=snprintf(prefix,sizeof prefix,"%s %s %" PRIu64 "\n",boot,producer,current.revision);
    if(n<=0||(size_t)n>=sizeof prefix||(size_t)n+len>=STATE_SIZE)return false;
    // A killed sole writer may have left this unpublished file. It is
    // never authoritative. Remove only this fixed name in the verified
    // private RAM directory, never a path supplied by telemetry.
    if(unlinkat(dirfd,TEMP_NAME,0)&&errno!=ENOENT)return false;
    int fd=openat(dirfd,TEMP_NAME,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600);
    if(fd<0)return false;
    bool ok=!fchmod(fd,0600)&&write_all(fd,prefix,(size_t)n)&&write_all(fd,encoded,len);
    if(close(fd))ok=false;
    if(ok&&!renameat(dirfd,TEMP_NAME,dirfd,STATE_NAME))return true;
    (void)unlinkat(dirfd,TEMP_NAME,0);
    return false;
}
