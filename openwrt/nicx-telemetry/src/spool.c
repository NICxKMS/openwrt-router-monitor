#define _GNU_SOURCE
#include "spool.h"
#include "clock.h"
#include "core.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <json-c/json.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <unistd.h>

#define TMPFS_TYPE 0x01021994L
#define INDEX "spool-state"
#define INDEX_NEW "spool-state.new"
#define BODY "pending-body"
#define HEADER_BYTES (8u+108u+72u+8u*(11u+NV_STREAM_COUNT+4u+NV_STREAM_COUNT*NV_LOSS_REASONS)+NV_STRUCT_KINDS*(24u+NV_DIGEST_BYTES))
#define INDEX_BYTES (HEADER_BYTES+NV_SPOOL_ITEMS*10u*8u+4u)
static const unsigned char magic[8]={'N','I','C','X','S','P','L',3};
static uint32_t checksum_update(uint32_t v,const void *data,size_t len){
    const unsigned char *p=data;
    for(size_t i=0;i<len;i++){
        v^=p[i];for(unsigned j=0;j<8;j++)v=(v>>1)^((v&1)?UINT32_C(0xedb88320):0);
    }
    return v;
}
static uint32_t checksum(const void *data,size_t len){return ~checksum_update(UINT32_MAX,data,len);}
static void put(unsigned char **p,uint64_t v){for(unsigned i=0;i<8;i++){*(*p)++=(unsigned char)v;v>>=8;}}
static uint64_t get(const unsigned char **p){uint64_t v=0;for(unsigned i=0;i<8;i++)v|=(uint64_t)*(*p)++<<(8*i);return v;}
static bool read32(const unsigned char **p,uint32_t *out){uint64_t n=get(p);if(n>UINT32_MAX)return false;*out=(uint32_t)n;return true;}
static bool private_dir(int fd){
    struct stat st;struct statfs fs;
    return !fstat(fd,&st)&&S_ISDIR(st.st_mode)&&st.st_uid==geteuid()&&(st.st_mode&0777)==0700&&
        !fstatfs(fd,&fs)&&fs.f_type==TMPFS_TYPE;
}
static bool private_file(int fd,struct stat *st){
    return !fstat(fd,st)&&S_ISREG(st->st_mode)&&st->st_uid==geteuid()&&(st->st_mode&0777)==0600&&st->st_nlink==1;
}
static bool all(int fd,void *data,size_t n,bool writing){
    unsigned char *p=data;
    while(n){ssize_t got=writing?write(fd,p,n):read(fd,p,n);if(got<0&&errno==EINTR)continue;if(got<=0)return false;p+=got;n-=(size_t)got;}
    return true;
}
static bool name(char out[32],unsigned code,uint64_t seq){
    int n=snprintf(out,32,"i%02u-%016" PRIu64,code,seq);
    return n==20;
}
static size_t allocated(size_t page,size_t n){return (n/page+(n%page!=0))*page;}
static uint32_t sat(uint32_t n,uint32_t delta){return delta>NV_LOSS_MAX-n?NV_LOSS_MAX:n+delta;}
static int priority(unsigned code){
    switch(nv_stream(code)->priority){
        case NV_ACCOUNTING:return 4;case NV_CRITICAL:return 5;case NV_CORE:return 3;case NV_NORMAL:return 2;case NV_OPTIONAL:return 1;
    }
    return 0;
}
static bool ready(const struct nv_spool *q){return q&&q->dirfd>=0&&q->lockfd>=0&&!q->poisoned;}
static bool same_id(const struct nv_spool_item *a,const struct nv_spool_item *b){return a->code==b->code&&a->seq==b->seq;}
static bool indexed(const struct nv_spool_state *s,unsigned code,uint64_t seq);
static bool state_ok(const struct nv_spool *q,const struct nv_spool_state *s){
    if(s->count>NV_SPOOL_ITEMS||s->sent_ms>NV_WIRE_TIME_MAX||
       (s->withdraw_mask&~NV_PRIVATE_MASK)||s->isolation_limit>NV_SPOOL_ITEMS||s->quarantine_streak>3||
       (s->review_required&&(!s->recover_poison||s->quarantine_streak!=3))||
       (s->last_batch[0]&&!nv_uuid(s->last_batch)))return false;
    if(s->pending){
        if(!nv_uuid(s->batch)||!s->batch_length||s->batch_length>NV_BATCH_BYTES||!strcmp(s->batch,s->last_batch))return false;
    }else if(s->batch[0]||s->batch_length||s->batch_check||s->sent_ms||s->withdraw_mask||s->recover_poison||s->review_required)return false;
    size_t bytes=0,ordinary=0;unsigned caps[NV_STREAM_COUNT]={0};bool isolated=false;
    for(unsigned i=0;i<NV_STREAM_COUNT;i++){
        if(s->highwater[i]>NV_MAX_TIME)return false;
        for(unsigned j=0;j<NV_LOSS_REASONS;j++)if(s->loss[i][j]>NV_LOSS_MAX)return false;
    }
    for(unsigned i=0;i<4;i++)if(s->reserved[i]>NV_MAX_TIME||s->reserved[i]<s->highwater[NV_PERIODIC_COUNT+i])return false;
    for(size_t i=0;i<s->count;i++){
        const struct nv_spool_item *a=&s->item[i];
        const struct nv_definition *d=nv_stream(a->code);
        if(!d||!a->seq||a->seq>s->highwater[a->code-1]||!a->revision||a->revision>NV_MAX_TIME||
           a->source>NV_WIRE_TIME_MAX||a->due<a->source||a->due>NV_WIRE_TIME_MAX||
           !a->length||a->length>a->cost||a->cost>d->max_bytes||a->allocated!=allocated(q->page,a->length))return false;
        if(a->isolated)isolated=true;
        if(a->pinned&&(!s->pending||a->source>s->sent_ms||a->due>s->sent_ms||++caps[a->code-1]>d->max_points))return false;
        for(size_t j=0;j<i;j++)if(same_id(a,&s->item[j]))return false;
        bytes+=a->allocated;if(priority(a->code)<4)ordinary+=a->allocated;
    }
    for(unsigned i=0;i<NV_STRUCT_KINDS;i++){
        const struct nv_struct_witness *w=&s->structural[i];
        if(!w->seq){
            const unsigned char empty[NV_DIGEST_BYTES]={0};
            if(w->source||w->accepted||memcmp(w->digest,empty,sizeof empty))return false;
        }else if(w->seq>s->highwater[17]||w->source>NV_WIRE_TIME_MAX||(!w->accepted&&!indexed(s,18,w->seq)))return false;
        for(unsigned j=0;w->seq&&j<i;j++)if(s->structural[j].seq==w->seq)return false;
    }
    return isolated==(s->isolation_limit!=0)&&bytes<=NV_SPOOL_BYTES&&ordinary<=NV_SPOOL_BYTES-NV_SPOOL_RESERVE;
}
static void encode(const struct nv_spool *q,const struct nv_spool_state *s,unsigned char data[INDEX_BYTES]){
    memset(data,0,INDEX_BYTES);unsigned char *p=data;
    memcpy(p,magic,8);p+=8;
    memcpy(p,q->device,36);p+=36;memcpy(p,q->boot,36);p+=36;memcpy(p,q->producer,36);p+=36;
    memcpy(p,s->batch,36);p+=36;memcpy(p,s->last_batch,36);p+=36;
    put(&p,s->count);put(&p,s->pending);put(&p,s->batch_length);put(&p,s->batch_check);put(&p,s->sent_ms);put(&p,q->page);
    put(&p,s->withdraw_mask);put(&p,s->isolation_limit);put(&p,s->quarantine_streak);
    put(&p,s->recover_poison);put(&p,s->review_required);
    for(unsigned i=0;i<NV_STREAM_COUNT;i++)put(&p,s->highwater[i]);
    for(unsigned i=0;i<4;i++)put(&p,s->reserved[i]);
    for(unsigned i=0;i<NV_STREAM_COUNT;i++)for(unsigned j=0;j<NV_LOSS_REASONS;j++)put(&p,s->loss[i][j]);
    for(unsigned i=0;i<NV_STRUCT_KINDS;i++){
        const struct nv_struct_witness *w=&s->structural[i];
        put(&p,w->seq);put(&p,w->source);put(&p,w->accepted);
        memcpy(p,w->digest,NV_DIGEST_BYTES);p+=NV_DIGEST_BYTES;
    }
    for(size_t i=0;i<s->count;i++){
        const struct nv_spool_item *a=&s->item[i];
        put(&p,a->code);put(&p,a->seq);put(&p,a->revision);put(&p,a->source);put(&p,a->due);
        put(&p,a->length);put(&p,a->cost);put(&p,a->check);put(&p,a->allocated);put(&p,(a->pinned?1u:0u)|(a->isolated?2u:0u));
    }
    uint32_t crc=checksum(data,INDEX_BYTES-4);
    for(unsigned i=0;i<4;i++)data[INDEX_BYTES-4+i]=(unsigned char)(crc>>(i*8));
}
static bool decode(const struct nv_spool *q,const unsigned char data[INDEX_BYTES],struct nv_spool_state *s){
    uint32_t crc=0;for(unsigned i=0;i<4;i++)crc|=(uint32_t)data[INDEX_BYTES-4+i]<<(i*8);
    if(crc!=checksum(data,INDEX_BYTES-4)||memcmp(data,magic,8)||memcmp(data+8,q->device,36)||
       memcmp(data+44,q->boot,36)||memcmp(data+80,q->producer,36))return false;
    struct nv_spool_state v={0};const unsigned char *p=data+116;
    memcpy(v.batch,p,36);p+=36;memcpy(v.last_batch,p,36);p+=36;
    uint64_t count=get(&p),pending=get(&p);
    if(count>NV_SPOOL_ITEMS||pending>1||!read32(&p,&v.batch_length)||!read32(&p,&v.batch_check))return false;
    v.count=(size_t)count;v.pending=pending!=0;v.sent_ms=get(&p);
    if(get(&p)!=q->page||!read32(&p,&v.withdraw_mask)||!read32(&p,&v.isolation_limit)||!read32(&p,&v.quarantine_streak))return false;
    uint64_t poison=get(&p),review=get(&p);
    if(poison>1||review>1)return false;
    v.recover_poison=poison!=0;v.review_required=review!=0;
    for(unsigned i=0;i<NV_STREAM_COUNT;i++)v.highwater[i]=get(&p);
    for(unsigned i=0;i<4;i++)v.reserved[i]=get(&p);
    for(unsigned i=0;i<NV_STREAM_COUNT;i++)for(unsigned j=0;j<NV_LOSS_REASONS;j++)if(!read32(&p,&v.loss[i][j]))return false;
    for(unsigned i=0;i<NV_STRUCT_KINDS;i++){
        struct nv_struct_witness *w=&v.structural[i];
        w->seq=get(&p);w->source=get(&p);uint64_t accepted=get(&p);
        if(accepted>1)return false;
        w->accepted=accepted!=0;
        memcpy(w->digest,p,NV_DIGEST_BYTES);p+=NV_DIGEST_BYTES;
    }
    for(size_t i=0;i<v.count;i++){
        struct nv_spool_item *a=&v.item[i];
        uint64_t code=get(&p);if(code<1||code>NV_STREAM_COUNT)return false;a->code=(unsigned)code;
        a->seq=get(&p);a->revision=get(&p);a->source=get(&p);a->due=get(&p);
        if(!read32(&p,&a->length)||!read32(&p,&a->cost)||!read32(&p,&a->check)||!read32(&p,&a->allocated))return false;
        uint64_t flags=get(&p);if(flags>3)return false;a->pinned=(flags&1)!=0;a->isolated=(flags&2)!=0;
    }
    // Earlier unreleased indexes stored only the pinned bit. If a split
    // was in progress, conservatively isolate every remaining old row.
    if(v.isolation_limit){
        bool marked=false;for(size_t i=0;i<v.count;i++)marked|=v.item[i].isolated;
        if(!marked)for(size_t i=0;i<v.count;i++)v.item[i].isolated=true;
    }
    if(!state_ok(q,&v))return false;
    *s=v;return true;
}
static bool file_extent(int fd,size_t page,size_t len){
    struct stat st;
    return private_file(fd,&st)&&st.st_size>=0&&(uint64_t)st.st_size==len&&
        st.st_blocks>=0&&(uint64_t)st.st_blocks<=allocated(page,len)/512u;
}
static bool read_file(int dir,size_t page,const char *file,void *data,size_t len,uint32_t expected,bool check){
    int fd=openat(dir,file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0)return false;
    bool ok=file_extent(fd,page,len)&&all(fd,data,len,false);
    if(ok&&check)ok=checksum(data,len)==expected;
    close(fd);return ok;
}
/* Reconciliation never needs a second resident payload or pending envelope.
 * Verify length, allocation and CRC on the same open descriptor. */
static bool verify_fd(int fd,size_t len,uint32_t expected,size_t limit){
    struct stat st;
    bool ok=private_file(fd,&st)&&st.st_size>=0&&(uint64_t)st.st_size==len&&
        st.st_blocks>=0&&(uint64_t)st.st_blocks<=limit/512u;
    unsigned char scratch[4096];uint32_t crc=UINT32_MAX;
    while(ok&&len){
        size_t n=len<sizeof scratch?len:sizeof scratch;
        ok=all(fd,scratch,n,false);
        if(ok){crc=checksum_update(crc,scratch,n);len-=n;}
    }
    return ok&&~crc==expected;
}
static bool verify_file(int dir,const char *file,size_t len,uint32_t expected,size_t limit){
    int fd=openat(dir,file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0)return false;
    bool ok=verify_fd(fd,len,expected,limit);close(fd);return ok;
}
static bool write_new(int dir,size_t page,const char *file,const void *data,size_t len){
    int fd=openat(dir,file,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(fd<0)return false;
    bool ok=!fchmod(fd,0600)&&all(fd,(void *)data,len,true)&&file_extent(fd,page,len);
    if(close(fd))ok=false;
    if(!ok)(void)unlinkat(dir,file,0);
    return ok;
}
static bool commit(struct nv_spool *q,const struct nv_spool_state *s){
    if(!ready(q)||!private_dir(q->dirfd)||!state_ok(q,s))return false;
    unsigned char data[INDEX_BYTES];encode(q,s,data);
    if(unlinkat(q->dirfd,INDEX_NEW,0)&&errno!=ENOENT)return false;
    if(!write_new(q->dirfd,q->page,INDEX_NEW,data,sizeof data))return false;
    if(renameat(q->dirfd,INDEX_NEW,q->dirfd,INDEX)){
        (void)unlinkat(q->dirfd,INDEX_NEW,0);return false;
    }
    q->state=*s;return true;
}
static bool item_name(const char *s,unsigned *code,uint64_t *seq){
    if(strlen(s)!=20||s[0]!='i'||s[3]!='-'||s[1]<'0'||s[1]>'9'||s[2]<'0'||s[2]>'9')return false;
    unsigned c=(unsigned)(s[1]-'0')*10+(unsigned)(s[2]-'0');
    if(!nv_stream(c))return false;
    uint64_t n=0;
    for(unsigned i=4;i<20;i++){if(s[i]<'0'||s[i]>'9')return false;n=n*10+(uint64_t)(s[i]-'0');}
    if(!n||n>NV_MAX_TIME)return false;
    *code=c;*seq=n;return true;
}
static bool indexed(const struct nv_spool_state *s,unsigned code,uint64_t seq){
    for(size_t i=0;i<s->count;i++)if(s->item[i].code==code&&s->item[i].seq==seq)return true;
    return false;
}
static bool known_private(int dir,const char *file){
    struct stat st;
    return !fstatat(dir,file,&st,AT_SYMLINK_NOFOLLOW)&&S_ISREG(st.st_mode)&&
        st.st_uid==geteuid()&&(st.st_mode&0777)==0600&&st.st_nlink==1;
}
/* Bounded namespace scan, no arbitrary deletion. Unknown entries fail
 * closed; only known unpublished or retired files may be removed. */
static bool reconcile(struct nv_spool *q){
    int fd=openat(q->dirfd,".",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    if(fd<0)return false;
    DIR *d=fdopendir(fd);if(!d){close(fd);return false;}
    bool ok=true;unsigned seen=0;struct dirent *e;
    for(;;){
        errno=0;e=readdir(d);
        if(!e){if(errno)ok=false;break;}
        const char *n=e->d_name;
        if(!strcmp(n,".")||!strcmp(n,".."))continue;
        if(++seen>NV_SPOOL_ITEMS+8){ok=false;break;}
        if(!known_private(q->dirfd,n)){ok=false;break;}
        if(!strcmp(n,INDEX)||!strcmp(n,"spool.lock"))continue;
        bool discard=!strcmp(n,INDEX_NEW)||(!q->state.pending&&!strcmp(n,BODY));
        if(!discard){
            if(!strcmp(n,BODY))continue;
            unsigned code;uint64_t seq;
            if(!item_name(n,&code,&seq)){ok=false;break;}
            discard=!indexed(&q->state,code,seq);
        }
        if(discard&&unlinkat(q->dirfd,n,0)){ok=false;break;}
    }
    closedir(d);
    if(!ok)return false;
    // Validate every indexed payload and the immutable pending body.
    for(size_t i=0;i<q->state.count;i++){
        const struct nv_spool_item *a=&q->state.item[i];char n[32];
        if(!name(n,a->code,a->seq)||!verify_file(q->dirfd,n,a->length,a->check,a->allocated))return false;
    }
    if(q->state.pending)
        ok=verify_file(q->dirfd,BODY,q->state.batch_length,q->state.batch_check,
            allocated(q->page,q->state.batch_length));
    return ok;
}
void nv_spool_close(struct nv_spool *q){
    if(!q)return;
    if(q->lockfd>=0)close(q->lockfd);
    if(q->dirfd>=0)close(q->dirfd);
    q->dirfd=q->lockfd=-1;
}
bool nv_spool_open(struct nv_spool *q,int dir,const char *device,const char *boot,const char *producer,bool create){
    if(!q)return false;
    *q=(struct nv_spool){.dirfd=-1,.lockfd=-1};
    if(!private_dir(dir)||!nv_uuid(device)||!nv_uuid(boot)||!nv_uuid(producer))return false;
    long page=sysconf(_SC_PAGESIZE);
    if(page<4096||page>65536)return false;
    q->page=(size_t)page;q->dirfd=fcntl(dir,F_DUPFD_CLOEXEC,3);
    if(q->dirfd<0)return false;
    q->lockfd=openat(q->dirfd,"spool.lock",O_CREAT|O_RDWR|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK,0600);
    struct stat st;
    if(q->lockfd<0||!private_file(q->lockfd,&st)||st.st_size||st.st_blocks||flock(q->lockfd,LOCK_EX|LOCK_NB))goto bad;
    memcpy(q->device,device,37);memcpy(q->boot,boot,37);memcpy(q->producer,producer,37);
    if(create){
        // Fresh namespace must not contain old payload, state or pending.
        int fd=openat(q->dirfd,".",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(fd<0)goto bad;
        DIR *d=fdopendir(fd);if(!d){close(fd);goto bad;}
        bool empty=true;struct dirent *e;
        for(;;){
            errno=0;e=readdir(d);
            if(!e){if(errno)empty=false;break;}
            if(strcmp(e->d_name,".")&&strcmp(e->d_name,"..")&&strcmp(e->d_name,"spool.lock")){empty=false;break;}
        }
        closedir(d);
        if(!empty||!commit(q,&q->state))goto bad;
    }else{
        unsigned char data[INDEX_BYTES];
        if(!read_file(q->dirfd,q->page,INDEX,data,sizeof data,0,false)||!decode(q,data,&q->state))goto bad;
    }
    if(!reconcile(q))goto bad;
    return true;
bad:
    nv_spool_close(q);return false;
}
size_t nv_spool_allocated(const struct nv_spool *q){
    if(!ready(q))return 0;
    size_t total=0;for(size_t i=0;i<q->state.count;i++)total+=q->state.item[i].allocated;
    return total;
}

static bool json_uint(struct json_object *o,const char *key,uint64_t max,uint64_t *value){
    struct json_object *v;
    if(!json_object_object_get_ex(o,key,&v)||!v||json_object_get_type(v)!=json_type_int)return false;
    const char *s=json_object_get_string(v);
    return s&&nv_decimal_u64(s,strlen(s),value)&&*value<=max;
}
static bool json_string(struct json_object *o,const char *key,const char *expect){
    struct json_object *v;
    if(!json_object_object_get_ex(o,key,&v)||!v||json_object_get_type(v)!=json_type_string)return false;
    return (size_t)json_object_get_string_len(v)==strlen(expect)&&!strcmp(json_object_get_string(v),expect);
}
/* Local producer only. Require canonical compact JSON, finite bounded
 * depth and no exponent numbers. The typed serializers and shared
 * schema tests own complete collector-specific validation. */
static bool canonical_value(struct json_object *o,unsigned depth){
    if(depth>8)return false;
    if(!o)return true;
    switch(json_object_get_type(o)){
        case json_type_object:{
            json_object_object_foreach(o,k,v){
                if(strlen(k)>128||!strcmp(k,"__proto__")||!strcmp(k,"constructor")||!strcmp(k,"prototype")||
                   !canonical_value(v,depth+1))return false;
            }
            break;
        }
        case json_type_array:
            for(size_t i=0;i<json_object_array_length(o);i++)if(!canonical_value(json_object_array_get_idx(o,i),depth+1))return false;
            break;
        case json_type_double:{
            double v=json_object_get_double(o);const char *s=json_object_to_json_string_ext(o,JSON_C_TO_STRING_PLAIN);
            if(!isfinite(v)||fabs(v)>(double)NV_JSON_INT_MAX||!s||strchr(s,'e')||strchr(s,'E'))return false;
            break;
        }
        case json_type_int:{
            int64_t v=json_object_get_int64(o);
            if(v< -(int64_t)NV_JSON_INT_MAX||json_object_get_uint64(o)>NV_JSON_INT_MAX)return false;
            break;
        }
        default:break;
    }
    return true;
}
static bool observation(unsigned code,uint64_t seq,uint64_t revision,uint64_t source,const char *data,size_t len,uint32_t *cost){
    const struct nv_definition *d=nv_stream(code);
    if(!d||!data||!len||len>d->max_bytes||memchr(data,0,len))return false;
    struct json_tokener *t=json_tokener_new_ex(12);if(!t)return false;
    json_tokener_set_flags(t,JSON_TOKENER_STRICT|JSON_TOKENER_VALIDATE_UTF8);
    struct json_object *o=json_tokener_parse_ex(t,data,(int)len);
    bool ok=json_tokener_get_error(t)==json_tokener_success&&json_tokener_get_parse_end(t)==len&&o&&
        json_object_get_type(o)==json_type_object&&canonical_value(o,0);
    uint64_t n;
    if(ok)ok=json_string(o,"stream",d->name)&&json_uint(o,"seq",NV_MAX_TIME,&n)&&n==seq&&
        json_uint(o,"policy_revision",NV_MAX_TIME,&n)&&n==revision&&
        json_uint(o,"source_ms",NV_WIRE_TIME_MAX,&n)&&n==source;
    if(ok){
        size_t count;const char *plain=json_object_to_json_string_length(o,JSON_C_TO_STRING_PLAIN,&count);
        // Canonical equality rejects duplicate object keys and trailing
        // junk; produced JSON is already compact json-c serialization.
        ok=plain&&count==len&&!memcmp(data,plain,len);
    }
    if(ok){
        // Conservative JSONB upper bound (also counts punctuation inside strings).
        size_t bytes=len;
        for(size_t i=0;i<len;i++)if(data[i]==':'||data[i]==',')bytes++;
        ok=bytes<=d->max_bytes;
        if(ok)*cost=(uint32_t)bytes;
    }
    if(o)json_object_put(o);
    json_tokener_free(t);return ok;
}
static void remove_row(struct nv_spool_state *s,size_t i){
    if(s->item[i].code==18)for(unsigned j=0;j<NV_STRUCT_KINDS;j++){
        struct nv_struct_witness *w=&s->structural[j];
        if(w->seq==s->item[i].seq&&!w->accepted)*w=(struct nv_struct_witness){0};
    }

    if(i+1<s->count)memmove(&s->item[i],&s->item[i+1],(s->count-i-1)*sizeof s->item[0]);
    s->count--;
    if(s->isolation_limit){
        for(size_t j=0;j<s->count;j++)if(s->item[j].isolated)return;
        s->isolation_limit=0;
    }
}
static size_t usage(const struct nv_spool_state *s,bool ordinary){
    size_t total=0;
    for(size_t i=0;i<s->count;i++)if(!ordinary||priority(s->item[i].code)<4)total+=s->item[i].allocated;
    return total;
}
static bool delete_retired(struct nv_spool *q,const struct nv_spool_state *old){
    for(size_t i=0;i<old->count;i++){
        const struct nv_spool_item *a=&old->item[i];
        if(indexed(&q->state,a->code,a->seq))continue;
        char file[32];
        if(!name(file,a->code,a->seq)||unlinkat(q->dirfd,file,0)){q->poisoned=true;return false;}
    }
    return true;
}
bool nv_spool_reserve_event(struct nv_spool *q,unsigned code,uint64_t *seq){
    if(!ready(q)||!seq||code<=NV_PERIODIC_COUNT||code>NV_STREAM_COUNT)return false;
    unsigned i=code-NV_PERIODIC_COUNT-1;
    struct nv_spool_state s=q->state;
    if(s.reserved[i]>=NV_MAX_TIME)return false;
    s.reserved[i]++;
    if(!commit(q,&s))return false;
    *seq=s.reserved[i];return true;
}
static enum nv_spool_result put_item(struct nv_spool *q,unsigned code,uint64_t seq,uint64_t revision,
    uint64_t source,uint64_t due,const char *json,size_t len,unsigned kind,const unsigned char *digest){
    if(digest&&(kind>=NV_STRUCT_KINDS||code!=18))return NV_SPOOL_ERROR;
    if(!ready(q)||!nv_stream(code)||!seq||seq>NV_MAX_TIME||seq<=q->state.highwater[code-1]||
       !revision||revision>NV_MAX_TIME||source>NV_WIRE_TIME_MAX||due<source||due>NV_WIRE_TIME_MAX||
       (code>NV_PERIODIC_COUNT&&seq!=q->state.reserved[code-NV_PERIODIC_COUNT-1]))return NV_SPOOL_ERROR;
    if(q->state.withdraw_mask&(1u<<(code-1)))return NV_SPOOL_FULL;
    uint32_t cost;
    if(!observation(code,seq,revision,source,json,len,&cost))return NV_SPOOL_ERROR;
    size_t bytes=allocated(q->page,len);
    struct nv_spool_state s=q->state;
    int incoming=priority(code);
    // Do not evict higher-priority or pinned items; preserve separate
    // accounting/critical headroom. Oldest source then stable ID.
    while(s.count==NV_SPOOL_ITEMS||usage(&s,false)+bytes>NV_SPOOL_BYTES||
          (incoming<4&&usage(&s,true)+bytes>NV_SPOOL_BYTES-NV_SPOOL_RESERVE)){
        bool ordinary=incoming<4&&usage(&s,true)+bytes>NV_SPOOL_BYTES-NV_SPOOL_RESERVE;
        size_t best=s.count;
        for(size_t i=0;i<s.count;i++){
            const struct nv_spool_item *a=&s.item[i];
            if(a->pinned||priority(a->code)>incoming||(ordinary&&priority(a->code)>=4))continue;
            if(best==s.count||priority(a->code)<priority(s.item[best].code)||
               (priority(a->code)==priority(s.item[best].code)&&a->source<s.item[best].source))best=i;
        }
        if(best==s.count)return NV_SPOOL_FULL;
        unsigned victim=s.item[best].code;
        s.loss[victim-1][NV_EVICTED]=sat(s.loss[victim-1][NV_EVICTED],1);
        remove_row(&s,best);
    }
    // Stage at most one payload in replacement headroom. Until the new
    // index commits, every old row and its payload remain intact.
    struct nv_spool_state old=q->state;bool evicted=s.count!=old.count;
    char file[32];
    if(!name(file,code,seq)||!write_new(q->dirfd,q->page,file,json,len)){q->poisoned=true;return NV_SPOOL_ERROR;}
    s.item[s.count++]=(struct nv_spool_item){.code=code,.seq=seq,.revision=revision,.source=source,.due=due,
        .length=(uint32_t)len,.cost=cost,.check=checksum(json,len),.allocated=(uint32_t)bytes};
    s.highwater[code-1]=seq;
    if(digest){
        s.structural[kind]=(struct nv_struct_witness){.seq=seq,.source=source};
        memcpy(s.structural[kind].digest,digest,NV_DIGEST_BYTES);
    }

    if(!commit(q,&s)){
        if(unlinkat(q->dirfd,file,0))q->poisoned=true;
        return NV_SPOOL_ERROR;
    }
    if(evicted&&!delete_retired(q,&old))return NV_SPOOL_ERROR;
    return NV_SPOOL_STORED;
}
enum nv_spool_result nv_spool_put(struct nv_spool *q,unsigned code,uint64_t seq,uint64_t revision,
    uint64_t source,uint64_t due,const char *json,size_t len){
    return put_item(q,code,seq,revision,source,due,json,len,0,NULL);
}
bool nv_spool_structural_needed(const struct nv_spool *q,unsigned kind,const unsigned char digest[NV_DIGEST_BYTES],uint64_t now){
    if(!ready(q)||kind>=NV_STRUCT_KINDS||!digest||now>NV_WIRE_TIME_MAX)return false;
    const struct nv_struct_witness *w=&q->state.structural[kind];
    return !w->seq||memcmp(w->digest,digest,NV_DIGEST_BYTES)||now<w->source||now-w->source>=1800000||
        (!w->accepted&&!indexed(&q->state,18,w->seq));
}
enum nv_spool_result nv_spool_put_structural(struct nv_spool *q,unsigned kind,const unsigned char digest[NV_DIGEST_BYTES],
    uint64_t seq,uint64_t revision,uint64_t source,const char *json,size_t len){
    if(!digest||kind>=NV_STRUCT_KINDS)return NV_SPOOL_ERROR;
    return put_item(q,18,seq,revision,source,source,json,len,kind,digest);
}
bool nv_spool_fail_event(struct nv_spool *q,unsigned code,uint64_t seq,enum nv_loss_reason reason){
    if(!ready(q)||code<=NV_PERIODIC_COUNT||code>NV_STREAM_COUNT||
       (reason!=NV_FAILED&&reason!=NV_PRIVACY)||!seq||seq!=q->state.reserved[code-NV_PERIODIC_COUNT-1]||
       seq<=q->state.highwater[code-1])return false;
    struct nv_spool_state s=q->state;
    s.highwater[code-1]=seq;
    s.loss[code-1][reason]=sat(s.loss[code-1][reason],1);
    return commit(q,&s);
}
static void pick(struct nv_spool_state *s,size_t i,uint64_t now,unsigned limit,
    unsigned counts[NV_STREAM_COUNT],unsigned *n,size_t *cost,size_t selected[NV_SPOOL_ITEMS]){
    struct nv_spool_item *a=&s->item[i];
    if(a->pinned||(s->isolation_limit&&!a->isolated)||a->due>now||a->source>now||*n>=limit||
       counts[a->code-1]>=nv_stream(a->code)->max_points||*cost+a->cost+2>NV_BATCH_BYTES)return;
    a->pinned=true;counts[a->code-1]++;selected[(*n)++]=i;*cost+=a->cost+2;
}
/* Stream the immutable envelope directly into the unpublished body.
 * Until the index rename, recovery regards this file as an orphan.
 * Never allocate a second 80 KB envelope merely to build the first. */
static bool append_body(int fd,void *data,size_t n,size_t *len,uint32_t *crc){
    if(*len>NV_BATCH_BYTES||n>NV_BATCH_BYTES-*len||!all(fd,data,n,true))return false;
    *crc=checksum_update(*crc,data,n);*len+=n;return true;
}
static bool append_item(const struct nv_spool *q,int body,const struct nv_spool_item *a,size_t *len,uint32_t *crc){
    char file[32];
    if(!name(file,a->code,a->seq)||*len>NV_BATCH_BYTES||a->length>NV_BATCH_BYTES-*len)return false;
    int fd=openat(q->dirfd,file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0)return false;
    bool ok=file_extent(fd,q->page,a->length);
    unsigned char scratch[4096];size_t remaining=a->length;uint32_t item_crc=UINT32_MAX;
    while(ok&&remaining){
        size_t n=remaining<sizeof scratch?remaining:sizeof scratch;
        ok=all(fd,scratch,n,false);
        if(ok){item_crc=checksum_update(item_crc,scratch,n);ok=append_body(body,scratch,n,len,crc);}
        remaining-=n;
    }
    close(fd);return ok&&~item_crc==a->check;
}
enum nv_spool_result nv_spool_seal(struct nv_spool *q,const char *batch,uint64_t now,bool heartbeat,unsigned limit){
    if(!ready(q)||!nv_uuid(batch)||now>NV_WIRE_TIME_MAX||!limit||limit>128)return NV_SPOOL_ERROR;
    if(q->state.review_required)return NV_SPOOL_FULL;
    if(q->state.pending)return NV_SPOOL_STORED;
    if(q->state.isolation_limit&&limit>q->state.isolation_limit)limit=q->state.isolation_limit;
    if(!strcmp(batch,q->state.last_batch))return NV_SPOOL_ERROR;
    struct nv_spool_state s=q->state;
    unsigned counts[NV_STREAM_COUNT]={0},n=0;size_t cost=512,selected[NV_SPOOL_ITEMS];
    // Accounting first, then critical, one per other family, then
    // priority fill. Index insertion order is chronological.
    for(size_t i=0;i<s.count;i++)if(s.item[i].code==3)pick(&s,i,now,limit,counts,&n,&cost,selected);
    for(size_t i=0;i<s.count;i++)if(s.item[i].code==20)pick(&s,i,now,limit,counts,&n,&cost,selected);
    for(size_t i=0;i<s.count;i++)if(!counts[s.item[i].code-1]&&priority(s.item[i].code)<4)pick(&s,i,now,limit,counts,&n,&cost,selected);
    for(int pr=3;pr>=1;pr--)for(size_t i=0;i<s.count;i++)if(priority(s.item[i].code)==pr)pick(&s,i,now,limit,counts,&n,&cost,selected);
    if(!n&&!heartbeat)return NV_SPOOL_FULL;
    char header[512],separator=',',tail[]={']','}'};
    int written=snprintf(header,sizeof header,"{\"schema_version\":2,\"device_id\":\"%s\",\"boot_id\":\"%s\",\"producer_id\":\"%s\",\"batch_id\":\"%s\",\"sent_uptime_ms\":%" PRIu64 ",\"items\":[",q->device,q->boot,q->producer,batch,now);
    if(written<=0||(size_t)written>=sizeof header)return NV_SPOOL_ERROR;
    int fd=openat(q->dirfd,BODY,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(fd<0){q->poisoned=true;return NV_SPOOL_ERROR;}
    size_t len=0;uint32_t crc=UINT32_MAX;
    bool ok=!fchmod(fd,0600)&&append_body(fd,header,(size_t)written,&len,&crc);
    for(unsigned j=0;j<n&&ok;j++){
        if(j)ok=append_body(fd,&separator,1,&len,&crc);
        if(ok)ok=append_item(q,fd,&s.item[selected[j]],&len,&crc);
    }
    if(ok)ok=append_body(fd,tail,sizeof tail,&len,&crc)&&file_extent(fd,q->page,len);
    if(close(fd))ok=false;
    if(!ok){
        // Any short read, checksum mismatch or failed write leaves the
        // old committed index authoritative; no item was sent.
        (void)unlinkat(q->dirfd,BODY,0);q->poisoned=true;return NV_SPOOL_ERROR;
    }
    s.pending=true;memcpy(s.batch,batch,37);s.sent_ms=now;
    s.batch_length=(uint32_t)len;s.batch_check=~crc;
    if(!commit(q,&s)){if(unlinkat(q->dirfd,BODY,0))q->poisoned=true;return NV_SPOOL_ERROR;}
    return NV_SPOOL_STORED;
}
int nv_spool_open_pending(struct nv_spool *q){
    if(!ready(q)||!q->state.pending)return -1;
    int fd=openat(q->dirfd,BODY,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0)return -1;
    if(!verify_fd(fd,q->state.batch_length,q->state.batch_check,allocated(q->page,q->state.batch_length))||
       lseek(fd,0,SEEK_SET)!=0){close(fd);return -1;}
    return fd;
}
bool nv_spool_read_pending(struct nv_spool *q,char *out,size_t cap,size_t *len){
    if(!ready(q)||!q->state.pending||!out||!len||cap<q->state.batch_length)return false;
    if(!read_file(q->dirfd,q->page,BODY,out,q->state.batch_length,q->state.batch_check,true))return false;
    *len=q->state.batch_length;return true;
}

/* Strict bounded receipt grammar. Server outputs ASCII fixed keys,
 * UUIDs and dispositions, no escapes. Reject duplicate/unknown keys,
 * fractional/exponent integers, trailing bytes and partial identities. */
struct parser {const char *p,*end;};
static void whitespace(struct parser *p){while(p->p<p->end&&(*p->p==' '||*p->p=='\t'||*p->p=='\r'||*p->p=='\n'))p->p++;}
static bool consume(struct parser *p,char ch){whitespace(p);if(p->p==p->end||*p->p!=ch)return false;p->p++;return true;}
static bool string(struct parser *p,char *out,size_t cap){
    if(!consume(p,'"'))return false;
    size_t n=0;
    while(p->p<p->end&&*p->p!='"'){
        unsigned char ch=(unsigned char)*p->p++;
        if(ch<32||ch>126||ch=='\\'||n+1>=cap)return false;
        out[n++]=(char)ch;
    }
    if(p->p==p->end)return false;
    p->p++;out[n]=0;return true;
}
static bool integer_token(struct parser *p,uint64_t *out){
    whitespace(p);const char *start=p->p;
    while(p->p<p->end&&*p->p>='0'&&*p->p<='9')p->p++;
    return nv_decimal_u64(start,(size_t)(p->p-start),out)&&*out<=NV_MAX_TIME;
}
static bool literal(struct parser *p,const char *s){
    whitespace(p);size_t n=strlen(s);
    if((size_t)(p->end-p->p)<n||memcmp(p->p,s,n))return false;
    p->p+=n;return true;
}
static unsigned stream(const char *s){
    for(unsigned i=1;i<=NV_STREAM_COUNT;i++)if(!strcmp(s,nv_stream(i)->name))return i;
    return 0;
}
static bool row(struct parser *p,const struct nv_spool_state *s,unsigned char disposition[NV_SPOOL_ITEMS]){
    if(!consume(p,'{'))return false;
    unsigned fields=0,code=0,status=0,reason=0;uint64_t seq=0;
    do{
        char key[32],value[32];unsigned bit=0;
        if(!string(p,key,sizeof key)||!consume(p,':'))return false;
        if(!strcmp(key,"stream")){bit=1;if(!string(p,value,sizeof value)||(code=stream(value))==0)return false;}
        else if(!strcmp(key,"seq")){bit=2;if(!integer_token(p,&seq))return false;}
        else if(!strcmp(key,"status")){
            bit=4;if(!string(p,value,sizeof value))return false;
            status=!strcmp(value,"stored")?1u:!strcmp(value,"duplicate")?2u:!strcmp(value,"rejected")?3u:0u;
            if(!status)return false;
        }else if(!strcmp(key,"reason")){
            bit=8;if(!string(p,value,sizeof value))return false;
            const char *const names[]={"admission_time","pruned_identity","traffic_overlap","capacity_priority","diagnostic_request"};
            for(unsigned i=0;i<5;i++)if(!strcmp(value,names[i]))reason=i+1;
            if(!reason)return false;
        }else return false;
        if(fields&bit)return false;
        fields|=bit;
    }while(consume(p,','));
    if(!consume(p,'}')||(fields&7)!=7||(status==3)!=(reason!=0)||
       (code==3&&reason==4)||(code!=21&&reason==5))return false;
    for(size_t i=0;i<s->count;i++)if(s->item[i].pinned&&s->item[i].code==code&&s->item[i].seq==seq){
        if(disposition[i])return false;
        disposition[i]=(unsigned char)status;return true;
    }
    return false;
}
static bool reply(const struct nv_spool *q,const char *data,size_t len,bool abandoned,unsigned char dispositions[NV_SPOOL_ITEMS]){
    if(!q->state.pending||!data||!len||len>NV_RECEIPT_BYTES||memchr(data,0,len))return false;
    struct parser p={data,data+len};unsigned fields=0;
    if(!consume(&p,'{'))return false;
    do{
        char key[32],value[40];unsigned bit=0;uint64_t n;
        if(!string(&p,key,sizeof key)||!consume(&p,':'))return false;
        if(!strcmp(key,"schema_version")){bit=1;if(!integer_token(&p,&n)||n!=2)return false;}
        else if(!strcmp(key,"device_id")){bit=2;if(!string(&p,value,sizeof value)||strcmp(value,q->device))return false;}
        else if(!strcmp(key,"batch_id")){bit=4;if(!string(&p,value,sizeof value)||strcmp(value,q->state.batch))return false;}
        else if(!abandoned&&!strcmp(key,"items")){
            bit=8;if(!consume(&p,'['))return false;
            if(!consume(&p,']')){
                unsigned rows=0;
                do{if(++rows>128||!row(&p,&q->state,dispositions))return false;}while(consume(&p,','));
                if(!consume(&p,']'))return false;
            }
        }else if(abandoned&&!strcmp(key,"abandoned")){bit=8;if(!literal(&p,"true"))return false;}
        else return false;
        if(fields&bit)return false;
        fields|=bit;
    }while(consume(&p,','));
    if(!consume(&p,'}')||fields!=15)return false;
    whitespace(&p);if(p.p!=p.end)return false;
    if(!abandoned)for(size_t i=0;i<q->state.count;i++)if(q->state.item[i].pinned!=(dispositions[i]!=0))return false;
    return true;
}
static void clear_pending(struct nv_spool_state *s){
    memcpy(s->last_batch,s->batch,37);memset(s->batch,0,37);
    s->pending=false;s->batch_length=s->batch_check=0;s->sent_ms=0;
    s->withdraw_mask=0;s->recover_poison=false;s->review_required=false;
}
static void purge_rows(struct nv_spool_state *s,uint32_t mask,enum nv_loss_reason reason){
    for(size_t i=s->count;i>0;i--){
        unsigned code=s->item[i-1].code;
        if(!(mask&(1u<<(code-1))))continue;
        s->loss[code-1][reason]=sat(s->loss[code-1][reason],1);
        remove_row(s,i-1);
    }
}
bool nv_spool_receipt(struct nv_spool *q,const char *json,size_t len){
    unsigned char disposition[NV_SPOOL_ITEMS]={0};
    if(!ready(q)||!reply(q,json,len,false,disposition))return false;
    struct nv_spool_state old=q->state,s=old;
    for(size_t i=old.count;i>0;i--){
        if(!disposition[i-1])continue;
        if(disposition[i-1]==3){
            unsigned code=old.item[i-1].code;
            s.loss[code-1][NV_REJECTED]=sat(s.loss[code-1][NV_REJECTED],1);
        }
        if(disposition[i-1]!=3&&old.item[i-1].code==18)
            for(unsigned j=0;j<NV_STRUCT_KINDS;j++)if(s.structural[j].seq==old.item[i-1].seq)s.structural[j].accepted=true;
        remove_row(&s,i-1);
    }
    purge_rows(&s,s.withdraw_mask,NV_PRIVACY);
    // A clean subset does not prove the remaining fenced observations.
    // Try each remaining member alone before allowing fresh mixed batches.
    if(s.isolation_limit)s.isolation_limit=1;
    s.quarantine_streak=0;
    clear_pending(&s);
    // One commit settles exact identities, counters and pending state.
    // Crash after commit leaves only unindexed files; no double counting.
    if(!commit(q,&s))return false;
    if(!delete_retired(q,&old)||unlinkat(q->dirfd,BODY,0)){q->poisoned=true;return false;}
    return true;
}
bool nv_spool_abandoned(struct nv_spool *q,const char *json,size_t len){
    unsigned char ignored[NV_SPOOL_ITEMS]={0};
    if(!ready(q)||q->state.recover_poison||q->state.withdraw_mask||!reply(q,json,len,true,ignored))return false;
    struct nv_spool_state s=q->state;
    for(size_t i=0;i<s.count;i++)s.item[i].pinned=false;
    clear_pending(&s);
    if(!commit(q,&s))return false;
    if(unlinkat(q->dirfd,BODY,0)){q->poisoned=true;return false;}
    return true;
}

bool nv_spool_privacy_purge(struct nv_spool *q,uint32_t mask){
    if(!ready(q)||(mask&~((1u<<NV_STREAM_COUNT)-1)))return false;
    // An ambiguous pending body is never edited. Caller must obtain
    // a receipt or explicit noncommit fence before withdrawing its data.
    for(size_t i=0;i<q->state.count;i++)
        if(q->state.item[i].pinned&&(mask&(1u<<(q->state.item[i].code-1))))return false;
    struct nv_spool_state old=q->state,s=old;
    for(size_t i=old.count;i>0;i--){
        unsigned code=old.item[i-1].code;
        if(!(mask&(1u<<(code-1))))continue;
        s.loss[code-1][NV_PRIVACY]=sat(s.loss[code-1][NV_PRIVACY],1);
        remove_row(&s,i-1);
    }
    if(s.count==old.count)return true;
    return commit(q,&s)&&delete_retired(q,&old);
}

bool nv_spool_release_retired(struct nv_spool *q,uint32_t mask,uint64_t revision,uint64_t now){
    if(!ready(q)||(mask&~((1u<<NV_PERIODIC_COUNT)-1))||!revision||revision>NV_MAX_TIME||now>NV_WIRE_TIME_MAX)return false;
    struct nv_spool_state s=q->state;bool changed=false;
    for(size_t i=0;i<s.count;i++){
        struct nv_spool_item *a=&s.item[i];
        if(!a->pinned&&(mask&(1u<<(a->code-1)))&&a->revision<revision&&a->source<=now&&a->due>now){
            a->due=now;changed=true;
        }
    }
    return !changed||commit(q,&s);
}

uint32_t nv_spool_pinned_mask(const struct nv_spool *q){
    if(!ready(q))return 0;
    uint32_t mask=0;
    for(size_t i=0;i<q->state.count;i++)if(q->state.item[i].pinned)mask|=1u<<(q->state.item[i].code-1);
    return mask;
}
bool nv_spool_request_recovery(struct nv_spool *q,bool poison,uint32_t withdraw){
    if(!ready(q)||!q->state.pending||(withdraw&~NV_PRIVATE_MASK)||(!poison&&!withdraw))return false;
    struct nv_spool_state s=q->state;
    // Withdrawal is sticky across restarts and later opt-ins until the
    // ambiguous batch is settled; never turn it into a poison discard.
    s.withdraw_mask|=withdraw;
    if(poison)s.recover_poison=true;
    if(s.withdraw_mask==q->state.withdraw_mask&&s.recover_poison==q->state.recover_poison)return true;
    return commit(q,&s);
}
enum nv_fence_result nv_spool_resolve_fence(struct nv_spool *q,const char *json,size_t len){
    unsigned char ignored[NV_SPOOL_ITEMS]={0};
    if(!ready(q)||(!q->state.recover_poison&&!q->state.withdraw_mask)||
       !reply(q,json,len,true,ignored))return NV_FENCE_INVALID;
    struct nv_spool_state old=q->state,s=old;
    size_t pinned=0,index=0;
    for(size_t i=0;i<s.count;i++)if(s.item[i].pinned){pinned++;index=i;}
    if(s.withdraw_mask){
        // A fence proves none of this batch committed. Remove only
        // withdrawn streams, including any unpinned waiting copies.
        for(size_t i=0;i<s.count;i++)s.item[i].pinned=false;
        purge_rows(&s,s.withdraw_mask,NV_PRIVACY);
    }else if(pinned>1){
        s.isolation_limit=(uint32_t)((pinned+1)/2);
        for(size_t i=0;i<s.count;i++){
            if(s.item[i].pinned)s.item[i].isolated=true;
            s.item[i].pinned=false;
        }
    }else{
        if(s.quarantine_streak>=3){
            // Stop on repeated fenced singleton failures. Preserve all
            // evidence for explicit local repair; no automatic reset.
            s.review_required=true;
            return commit(q,&s)?NV_FENCE_REVIEW:NV_FENCE_INVALID;
        }
        s.quarantine_streak++;
        if(s.isolation_limit)s.isolation_limit=1;
        if(pinned){
            unsigned code=s.item[index].code;
            s.loss[code-1][NV_QUARANTINED]=sat(s.loss[code-1][NV_QUARANTINED],1);
            remove_row(&s,index);
        }
    }
    clear_pending(&s);
    if(!commit(q,&s))return NV_FENCE_INVALID;
    if(!delete_retired(q,&old)||unlinkat(q->dirfd,BODY,0)){q->poisoned=true;return NV_FENCE_INVALID;}
    return NV_FENCE_SETTLED;
}

bool nv_spool_withdraw(struct nv_spool *q,uint32_t mask){
    if(!ready(q)||(mask&~NV_PRIVATE_MASK))return false;
    struct nv_spool_state old=q->state,s=old;
    s.withdraw_mask|=nv_spool_pinned_mask(q)&mask;
    for(size_t i=s.count;i>0;i--){
        const struct nv_spool_item *a=&s.item[i-1];
        if(a->pinned||!(mask&(1u<<(a->code-1))))continue;
        s.loss[a->code-1][NV_PRIVACY]=sat(s.loss[a->code-1][NV_PRIVACY],1);
        remove_row(&s,i-1);
    }
    if(s.count==old.count&&s.withdraw_mask==old.withdraw_mask)return true;
    return commit(q,&s)&&delete_retired(q,&old);
}

bool nv_spool_audit(struct nv_spool *q){
    if(!ready(q))return false;
    unsigned char stored[INDEX_BYTES],expected[INDEX_BYTES];
    encode(q,&q->state,expected);
    if(!read_file(q->dirfd,q->page,INDEX,stored,sizeof stored,0,false)||memcmp(stored,expected,sizeof stored)||!reconcile(q)){
        q->poisoned=true;return false;
    }
    return true;
}
