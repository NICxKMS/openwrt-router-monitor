#define _GNU_SOURCE
#include "runtime.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <stdio.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <unistd.h>

/* Explicit, versioned local RAM snapshot (not a wire format). Fixed
 * little-endian integers, no native struct padding or unchecked casts.
 * CRC detects accidental corruption, not malicious modification. */
#define ROW_FIELDS 12u
#define SNAP_BYTES (8u+72u+4u*8u+NV_PERIODIC_COUNT*ROW_FIELDS*8u+4u)
#define TMPFS_TYPE 0x01021994L
#define STATE "scheduler-state"
#define TEMP "scheduler-state.new"
#define REV_MAX UINT64_C(9999999999999)
static const unsigned char magic[8]={'N','I','C','X','S','C','H',1};
static uint32_t crc(const unsigned char *p,size_t len){
    uint32_t v=UINT32_MAX;
    for(size_t i=0;i<len;i++){
        v^=p[i];
        for(unsigned j=0;j<8;j++)v=(v>>1)^((v&1)?UINT32_C(0xedb88320):0);
    }
    return ~v;
}
static void put(unsigned char **p,uint64_t v){
    for(unsigned i=0;i<8;i++){*(*p)++=(unsigned char)(v&255);v>>=8;}
}
static uint64_t get(const unsigned char **p){
    uint64_t v=0;
    for(unsigned i=0;i<8;i++)v|=(uint64_t)*(*p)++<<(i*8);
    return v;
}
static bool state_ok(const struct nv_runtime_state *s){
    if(!s->revision||s->revision>REV_MAX||s->watermark>NV_WIRE_TIME_MAX||
       (s->uncertain&~NV_PERIODIC_MASK))return false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        const struct nv_runtime_row *a=&s->row[i];
        if(!nv_validate(i+1,&a->policy)||a->seq>NV_MAX_TIME||
           a->active_revision>s->revision||(a->active_revision&&(!a->seq||a->active_slot>s->watermark))||
           (!a->active_revision&&a->active_slot)||a->sealed>a->publication||
           a->publication>NV_MAX_TIME||a->skipped>NV_COVERAGE_MAX||a->failed>NV_COVERAGE_MAX)return false;
    }
    return true;
}
static void encode(const struct nv_runtime *r,const struct nv_runtime_state *s,unsigned char out[SNAP_BYTES]){
    unsigned char *p=out;
    memcpy(p,magic,8);p+=8;memcpy(p,r->boot,36);p+=36;memcpy(p,r->producer,36);p+=36;
    put(&p,s->revision);put(&p,s->watermark);put(&p,s->session_gap);put(&p,s->uncertain);
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        const struct nv_runtime_row *a=&s->row[i];
        put(&p,a->policy.enabled);put(&p,(unsigned)a->policy.mode);put(&p,a->policy.publish_s);
        put(&p,a->policy.sample_s);put(&p,a->policy.points);
        put(&p,a->seq);put(&p,a->active_revision);put(&p,a->active_slot);
        put(&p,a->publication);put(&p,a->sealed);put(&p,a->skipped);put(&p,a->failed);
    }
    uint32_t check=crc(out,SNAP_BYTES-4);
    for(unsigned i=0;i<4;i++)*p++=(unsigned char)(check>>(i*8));
}
static bool decode(const struct nv_runtime *r,const unsigned char in[SNAP_BYTES],struct nv_runtime_state *s){
    uint32_t check=0;
    for(unsigned i=0;i<4;i++)check|=(uint32_t)in[SNAP_BYTES-4+i]<<(i*8);
    if(check!=crc(in,SNAP_BYTES-4)||memcmp(in,magic,8)||
       memcmp(in+8,r->boot,36)||memcmp(in+44,r->producer,36))return false;
    const unsigned char *p=in+80;
    struct nv_runtime_state v={0};
    v.revision=get(&p);v.watermark=get(&p);
    uint64_t gap=get(&p),unknown=get(&p);
    if(gap>1||unknown>NV_PERIODIC_MASK)return false;
    v.session_gap=gap!=0;v.uncertain=(uint32_t)unknown;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_runtime_row *a=&v.row[i];
        uint64_t enabled=get(&p),mode=get(&p),pub=get(&p),sample=get(&p),points=get(&p);
        if(enabled>1||mode>1||pub>UINT32_MAX||sample>UINT32_MAX||points>UINT32_MAX)return false;
        a->policy=(struct nv_policy){enabled!=0,(enum nv_mode)mode,(uint32_t)pub,(uint32_t)sample,(uint32_t)points};
        a->seq=get(&p);a->active_revision=get(&p);a->active_slot=get(&p);
        a->publication=get(&p);a->sealed=get(&p);
        uint64_t skip=get(&p),fail=get(&p);
        if(skip>NV_COVERAGE_MAX||fail>NV_COVERAGE_MAX)return false;
        a->skipped=(uint32_t)skip;a->failed=(uint32_t)fail;
    }
    if(!state_ok(&v))return false;
    *s=v;return true;
}
static bool private_dir(int fd){
    struct stat s;struct statfs fs;
    return !fstat(fd,&s)&&S_ISDIR(s.st_mode)&&s.st_uid==geteuid()&&
        (s.st_mode&0777)==0700&&!fstatfs(fd,&fs)&&fs.f_type==TMPFS_TYPE;
}
static bool private_file(int fd){
    struct stat s;
    return !fstat(fd,&s)&&S_ISREG(s.st_mode)&&s.st_uid==geteuid()&&
        (s.st_mode&0777)==0600&&s.st_nlink==1;
}
static bool snapshot_extent(int fd){
    struct stat st;long p=sysconf(_SC_PAGESIZE);
    if(p<4096||p>65536||fstat(fd,&st)||!private_file(fd)||st.st_size!=SNAP_BYTES||st.st_blocks<0)return false;
    size_t page=(size_t)p;
    return (uint64_t)st.st_blocks<=((SNAP_BYTES/page+(SNAP_BYTES%page!=0))*page)/512u;
}
static bool empty_lock(int fd){
    struct stat st;return private_file(fd)&&!fstat(fd,&st)&&!st.st_size&&!st.st_blocks;
}
static bool io_all(int fd,unsigned char *p,size_t len,bool writing){
    while(len){
        ssize_t n=writing?write(fd,p,len):read(fd,p,len);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)return false;
        p+=n;len-=(size_t)n;
    }
    return true;
}
static bool load(struct nv_runtime *r,bool *exists){
    *exists=false;
    int fd=openat(r->dirfd,STATE,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return errno==ENOENT;
    unsigned char buf[SNAP_BYTES],tail;
    bool ok=snapshot_extent(fd)&&io_all(fd,buf,sizeof buf,false);
    if(ok){
        ssize_t n;do{n=read(fd,&tail,1);}while(n<0&&errno==EINTR);
        ok=n==0&&decode(r,buf,&r->state);
    }
    close(fd);*exists=ok;return ok;
}
static bool store(struct nv_runtime *r,const struct nv_runtime_state *s){
    if(!private_dir(r->dirfd)||!state_ok(s))return false;
    unsigned char buf[SNAP_BYTES];encode(r,s,buf);
    if(unlinkat(r->dirfd,TEMP,0)&&errno!=ENOENT)return false;
    int fd=openat(r->dirfd,TEMP,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(fd<0)return false;
    bool ok=!fchmod(fd,0600)&&io_all(fd,buf,sizeof buf,true)&&snapshot_extent(fd);
    if(close(fd))ok=false;
    if(ok&&!renameat(r->dirfd,TEMP,r->dirfd,STATE)){r->state=*s;return true;}
    (void)unlinkat(r->dirfd,TEMP,0);return false;
}
static bool same(const struct nv_policy *a,const struct nv_policy *b){
    return a->enabled==b->enabled&&a->mode==b->mode&&a->publish_s==b->publish_s&&
        a->sample_s==b->sample_s&&a->points==b->points;
}
static uint32_t sat(uint32_t old,uint64_t delta){
    return delta>NV_COVERAGE_MAX-old?NV_COVERAGE_MAX:old+(uint32_t)delta;
}
static bool ready(const struct nv_runtime *r){return r&&r->dirfd>=0&&r->lockfd>=0;}
void nv_runtime_close(struct nv_runtime *r){
    if(!r)return;
    if(r->lockfd>=0)close(r->lockfd);
    if(r->dirfd>=0)close(r->dirfd);
    r->dirfd=-1;r->lockfd=-1;
}
bool nv_runtime_open(struct nv_runtime *r,int dirfd,const char *boot,const char *producer,
    const struct nv_policy policies[NV_PERIODIC_COUNT],uint64_t now,bool create){
    if(!r)return false;
    *r=(struct nv_runtime){.dirfd=-1,.lockfd=-1};
    if(!nv_uuid(boot)||!nv_uuid(producer)||now>NV_WIRE_TIME_MAX||!private_dir(dirfd))return false;
    r->dirfd=fcntl(dirfd,F_DUPFD_CLOEXEC,3);
    if(r->dirfd<0)return false;
    r->lockfd=openat(r->dirfd,"scheduler.lock",O_RDWR|O_CREAT|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK,0600);
    if(r->lockfd<0||!empty_lock(r->lockfd)||flock(r->lockfd,LOCK_EX|LOCK_NB))goto bad;
    memcpy(r->boot,boot,37);memcpy(r->producer,producer,37);
    bool exists;
    if(!load(r,&exists)||exists==create||(!exists&&!policies)||now<r->state.watermark)goto bad;
    struct nv_runtime_state s=r->state;
    bool changed=!exists;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_runtime_row *a=&s.row[i];
        if(policies){
            if(!nv_validate(i+1,&policies[i]))goto bad;
            if(!exists||!same(&a->policy,&policies[i])){a->policy=policies[i];changed=true;}
        }
        if(a->active_revision)s.uncertain|=UINT32_C(1)<<i;
        // Queue state can outlive a session. Force a seal opportunity
        // for previously attempted streams, including disabled ones.
        if(exists&&a->seq){
            if(a->publication==NV_MAX_TIME)goto bad;
            a->publication++;
        }
        a->active_revision=0;a->active_slot=0;
        // Same-producer restart: do not invent downtime slots, or
        // repeat the open slot that may already have been attempted.
        uint64_t start=now;
        if(exists){if(now==NV_WIRE_TIME_MAX)goto bad;start=now+1;}
        if(exists){
            if(!nv_init(&r->schedule[i],i+1,&a->policy,start))goto bad;
            // Only collection skips the potentially attempted open slot.
            // Publication tracks actual now, including boundary-1 recovery.
            r->schedule[i].last_publication_window=now/((uint64_t)a->policy.publish_s*1000);
        }else if(!nv_init_open(&r->schedule[i],i+1,&a->policy,start))goto bad;
        r->schedule[i].last_now=now;
        // The restart offset skips only collection, not publication boundaries.
        r->schedule[i].last_publication_window=now/((uint64_t)a->policy.publish_s*1000);
    }
    if(changed){if(s.revision>=REV_MAX)goto bad;s.revision++;}
    s.session_gap=exists;s.watermark=now;
    if(!store(r,&s))goto bad;
    return true;
bad:
    nv_runtime_close(r);return false;
}
uint32_t nv_runtime_active(const struct nv_runtime *r){
    uint32_t bits=0;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)if(r->state.row[i].active_revision)bits|=UINT32_C(1)<<i;
    return bits;
}
uint32_t nv_runtime_pending(const struct nv_runtime *r){
    uint32_t bits=0;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)if(r->state.row[i].sealed<r->state.row[i].publication)bits|=UINT32_C(1)<<i;
    return bits;
}
bool nv_runtime_dispatch(struct nv_runtime *r,uint64_t now,bool pressure,struct nv_work *out){
    return nv_runtime_dispatch_external(r,now,false,pressure,out);
}
bool nv_runtime_dispatch_external(struct nv_runtime *r,uint64_t now,bool slow_busy,bool pressure,struct nv_work *out){
    return nv_runtime_dispatch_guard(r,now,slow_busy,pressure,false,out);
}
bool nv_runtime_dispatch_guard(struct nv_runtime *r,uint64_t now,bool slow_busy,bool pressure,bool emergency,struct nv_work *out){
    if(!ready(r)||!out||now<r->state.watermark||now>NV_WIRE_TIME_MAX)return false;
    struct nv_schedule next[NV_PERIODIC_COUNT];
    struct nv_work w={0};
    uint32_t active=nv_runtime_active(r);
    if(!nv_plan_dispatch_guard(r->schedule,now,active,slow_busy,pressure,emergency,next,&w.dispatch))return false;
    struct nv_runtime_state s=r->state;bool changed=false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        struct nv_runtime_row *a=&s.row[i];const struct nv_tick *t=&w.dispatch.stream[i];
        if(t->skipped){a->skipped=sat(a->skipped,t->skipped);changed=true;}
        if(t->elapsed_publication_windows){
            if(a->publication==NV_MAX_TIME)return false;
            a->publication++;changed=true;
        }
        if(t->collect_at!=NV_NONE){
            if(a->active_revision||a->seq==NV_MAX_TIME)return false;
            a->seq++;a->active_revision=s.revision;a->active_slot=t->collect_at;
            w.jobs[i]=(struct nv_job){i+1,a->seq,s.revision,t->collect_at};changed=true;
        }
    }
    if(changed){s.watermark=now;if(!store(r,&s))return false;}
    memcpy(r->schedule,next,sizeof next);*out=w;return true;
}
bool nv_runtime_reload(struct nv_runtime *r,const struct nv_policy p[NV_PERIODIC_COUNT],uint64_t now){
    if(!ready(r)||!p||now<r->state.watermark||now>NV_WIRE_TIME_MAX)return false;
    struct nv_schedule next[NV_PERIODIC_COUNT];struct nv_retired retired[NV_PERIODIC_COUNT];
    if(!nv_plan_reload(r->schedule,p,now,next,retired))return false;
    struct nv_runtime_state s=r->state;bool changed=false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)if(retired[i].changed){
        struct nv_runtime_row *a=&s.row[i];a->policy=p[i];changed=true;
        a->skipped=sat(a->skipped,retired[i].skipped);
        // Seal any old-policy tail even when no full old window elapsed.
        if(a->publication==NV_MAX_TIME)return false;
        a->publication++;
    }
    if(!changed)return true;
    if(s.revision>=REV_MAX)return false;
    s.revision++;s.watermark=now;
    if(!store(r,&s))return false;
    memcpy(r->schedule,next,sizeof next);return true;
}
bool nv_runtime_complete(struct nv_runtime *r,const struct nv_job *job,bool published){
    if(!ready(r)||!job||!job->code||job->code>NV_PERIODIC_COUNT)return false;
    struct nv_runtime_state s=r->state;struct nv_runtime_row *a=&s.row[job->code-1];
    if(!a->active_revision||a->seq!=job->seq||a->active_revision!=job->revision||a->active_slot!=job->slot)return false;
    a->active_revision=0;a->active_slot=0;
    if(!published)a->failed=sat(a->failed,1);
    // A collector may finish after its policy was retired and sealed.
    // Request a subsequent seal for that immutable old-revision item.
    if(published&&job->revision!=s.revision){
        if(a->publication==NV_MAX_TIME)return false;
        a->publication++;
    }
    return store(r,&s);
}
bool nv_runtime_sealed(struct nv_runtime *r,unsigned code,uint64_t generation){
    if(!ready(r)||!code||code>NV_PERIODIC_COUNT)return false;
    struct nv_runtime_state s=r->state;struct nv_runtime_row *a=&s.row[code-1];
    if(generation>a->publication||generation<a->sealed)return false;
    if(generation==a->sealed)return true;
    a->sealed=generation;return store(r,&s);
}
