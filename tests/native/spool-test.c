#define _GNU_SOURCE
#include "spool.h"
#include "core-wire.h"
#include <assert.h>
#include <fcntl.h>
#include <linux/falloc.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <signal.h>
#include <dirent.h>
#include <errno.h>
static bool fail_scan;
struct dirent *__real_readdir(DIR *d);
struct dirent *__wrap_readdir(DIR *d){if(fail_scan){errno=EIO;return NULL;}return __real_readdir(d);}

static const char device[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char producer[]="22222222-2222-4222-8222-222222222222";
static const char batch1[]="33333333-3333-4333-8333-333333333333";
static const char batch2[]="44444444-4444-4444-8444-444444444444";
static const char batch3[]="55555555-5555-4555-8555-555555555555";

static enum nv_spool_result memory(struct nv_spool *q,uint64_t seq,uint64_t source,uint64_t due){
    struct nv_memory m={.value={100,0},.present={true,true}};
    struct nv_meta meta={seq,1,source,NULL};char item[1025];size_t n;
    assert(nv_wire_memory(&meta,&m,item,sizeof item,&n));
    return nv_spool_put(q,2,seq,1,source,due,item,n);
}
static enum nv_spool_result critical(struct nv_spool *q,uint64_t source){
    char item[1024];uint64_t seq;
    assert(nv_spool_reserve_event(q,20,&seq));
    int n=snprintf(item,sizeof item,"{\"stream\":\"critical\",\"seq\":%" PRIu64 ",\"policy_revision\":1,\"source_ms\":%" PRIu64 ",\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"severity\":3,\"service\":\"kernel\",\"message\":\"fixture\"}}",seq,source);
    assert(n>0&&(size_t)n<sizeof item);
    return nv_spool_put(q,20,seq,1,source,source,item,(size_t)n);
}
static size_t receipt(char *out,size_t cap,const char *batch,const char *items){
    int n=snprintf(out,cap,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"items\":%s}",device,batch,items);
    assert(n>0&&(size_t)n<cap);return (size_t)n;
}
static size_t fence(char *out,size_t cap,const char *batch){
    int n=snprintf(out,cap,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"abandoned\":true}",device,batch);
    assert(n>0&&(size_t)n<cap);return (size_t)n;
}
int main(void){
    char path[]="/dev/shm/nicx-spool.XXXXXX";assert(mkdtemp(path));
    int d=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(d>=0);
    struct nv_spool q,other;
    assert(!nv_spool_open(&q,d,device,boot,producer,false));
    assert(nv_spool_open(&q,d,device,boot,producer,true));
    assert(!nv_spool_open(&other,d,device,boot,producer,false));
    assert(memory(&q,1,10000,60000)==NV_SPOOL_STORED);
    assert(memory(&q,1,10000,60000)==NV_SPOOL_ERROR);
    assert(memory(&q,2,20000,60000)==NV_SPOOL_STORED);
    assert(memory(&q,3,30000,120000)==NV_SPOOL_STORED);
    assert(critical(&q,15000)==NV_SPOOL_STORED);
    assert(nv_spool_seal(&q,batch1,14000,false,128)==NV_SPOOL_FULL);
    assert(nv_spool_seal(&q,batch1,60000,false,128)==NV_SPOOL_STORED);
    char body[NV_BATCH_BYTES],again[NV_BATCH_BYTES];size_t len,alen;
    assert(nv_spool_read_pending(&q,body,sizeof body,&len));
    int bodyfd=nv_spool_open_pending(&q);
    assert(bodyfd>=0&&(fcntl(bodyfd,F_GETFL)&O_ACCMODE)==O_RDONLY);
    assert(read(bodyfd,again,len)==(ssize_t)len&&!memcmp(body,again,len)&&!close(bodyfd));
    assert(nv_spool_seal(&q,batch2,200000,true,1)==NV_SPOOL_STORED);
    assert(nv_spool_read_pending(&q,again,sizeof again,&alen)&&len==alen&&!memcmp(body,again,len));
    // Real spool envelope will be validated by the shared TS batch schema.
    assert(fwrite(body,1,len,stdout)==len&&putchar('\n')!=EOF);
    char r[4096];size_t n;
    n=receipt(r,sizeof r,batch1,"[{\"stream\":\"memory\",\"seq\":1,\"status\":\"stored\"}]");
    assert(!nv_spool_receipt(&q,r,n)&&q.state.pending&&q.state.count==4);
    n=receipt(r,sizeof r,batch2,"[]");assert(!nv_spool_receipt(&q,r,n));
    n=receipt(r,sizeof r,batch1,"[{\"stream\":\"memory\",\"seq\":1,\"seq\":2,\"status\":\"stored\"},{\"stream\":\"memory\",\"seq\":2,\"status\":\"duplicate\"},{\"stream\":\"critical\",\"seq\":1,\"status\":\"stored\"}]");
    assert(!nv_spool_receipt(&q,r,n));
    n=receipt(r,sizeof r,batch1,"[{\"stream\":\"memory\",\"seq\":1,\"status\":\"stored\"},{\"stream\":\"memory\",\"seq\":1,\"status\":\"stored\"},{\"stream\":\"critical\",\"seq\":1,\"status\":\"stored\"}]");
    assert(!nv_spool_receipt(&q,r,n));
    n=receipt(r,sizeof r,batch1,"[{\"stream\":\"memory\",\"seq\":1,\"status\":\"stored\"},{\"stream\":\"memory\",\"seq\":2,\"status\":\"rejected\",\"reason\":\"diagnostic_request\"},{\"stream\":\"critical\",\"seq\":1,\"status\":\"stored\"}]");
    assert(!nv_spool_receipt(&q,r,n));
    nv_spool_close(&q);
    // A same-size corruption must fail startup reconciliation without deleting
    // the pending envelope; restoring the original byte permits exact replay.
    int pending=openat(d,"pending-body",O_RDWR|O_CLOEXEC);assert(pending>=0);
    unsigned char original;assert(pread(pending,&original,1,0)==1);
    unsigned char damaged=(unsigned char)(original^1u);
    assert(pwrite(pending,&damaged,1,0)==1);
    assert(!nv_spool_open(&q,d,device,boot,producer,false));
    assert(pwrite(pending,&original,1,0)==1&&!close(pending));
    // Even unchanged logical length/CRC must not hide preallocated tmpfs pages.
    int over=openat(d,"pending-body",O_RDWR|O_CLOEXEC);assert(over>=0);
    off_t page=(off_t)q.page,beyond=2*page;
    assert(!fallocate(over,FALLOC_FL_KEEP_SIZE,beyond,page));
    assert(!nv_spool_open(&q,d,device,boot,producer,false));
    assert(!fallocate(over,FALLOC_FL_PUNCH_HOLE|FALLOC_FL_KEEP_SIZE,beyond,page)&&!close(over));
    // A fresh connection must replay exact bytes, not rebuild the batch.
    assert(nv_spool_open(&q,d,device,boot,producer,false));
    assert(nv_spool_read_pending(&q,again,sizeof again,&alen)&&alen==len&&!memcmp(body,again,len));
    n=receipt(r,sizeof r,batch1,"[{\"stream\":\"critical\",\"seq\":1,\"status\":\"duplicate\"},{\"stream\":\"memory\",\"seq\":2,\"status\":\"rejected\",\"reason\":\"admission_time\"},{\"stream\":\"memory\",\"seq\":1,\"status\":\"stored\"}]");
    assert(nv_spool_receipt(&q,r,n)&&!q.state.pending&&q.state.count==1);
    assert(q.state.loss[1][NV_REJECTED]==1&&!nv_spool_receipt(&q,r,n));
    assert(nv_spool_seal(&q,batch2,120000,false,128)==NV_SPOOL_STORED);
    n=fence(r,sizeof r,batch1);assert(!nv_spool_abandoned(&q,r,n));
    n=fence(r,sizeof r,batch2);assert(nv_spool_abandoned(&q,r,n)&&q.state.count==1&&!q.state.pending);
    assert(nv_spool_seal(&q,batch2,120000,false,128)==NV_SPOOL_ERROR);
    assert(nv_spool_seal(&q,batch3,120000,false,1)==NV_SPOOL_STORED);
    // Pin oldest item and saturate ordinary allocation. Oldest unpinned
    // memory items are evicted with a durable exact ledger.
    size_t pages=(NV_SPOOL_BYTES-NV_SPOOL_RESERVE)/q.page;
    for(size_t i=0;i<pages+9;i++)assert(memory(&q,4+i,120001+i,180000)==NV_SPOOL_STORED);
    assert(q.state.count==pages&&q.state.loss[1][NV_EVICTED]==10);
    assert(q.state.item[0].seq==3&&q.state.item[0].pinned);
    size_t reserved=NV_SPOOL_RESERVE/q.page;
    for(size_t i=0;i<reserved;i++)assert(critical(&q,130000+i)==NV_SPOOL_STORED);
    assert(nv_spool_allocated(&q)==NV_SPOOL_BYTES);
    // Verify a corrupt unpinned item cannot publish a partially streamed body.
    // Existing pending bytes must remain readable under full queue pressure.
    assert(nv_spool_audit(&q)&&nv_spool_read_pending(&q,again,sizeof again,&alen));
    uint64_t replacement=4+pages+9;
    size_t old_count=q.state.count;uint32_t old_loss=q.state.loss[1][NV_EVICTED];
    assert(!mkdirat(d,"spool-state.new",0700));
    assert(memory(&q,replacement,140000,180000)==NV_SPOOL_ERROR);
    assert(q.state.count==old_count&&q.state.loss[1][NV_EVICTED]==old_loss);
    assert(!unlinkat(d,"spool-state.new",AT_REMOVEDIR));
    nv_spool_close(&q);assert(nv_spool_open(&q,d,device,boot,producer,false));
    assert(q.state.count==old_count&&q.state.loss[1][NV_EVICTED]==old_loss);
    assert(memory(&q,replacement,140000,180000)==NV_SPOOL_STORED);
    assert(q.state.loss[1][NV_EVICTED]==11&&q.state.item[0].pinned);
    // Interrupted event reservation cannot be reused.
    uint64_t first;assert(nv_spool_reserve_event(&q,19,&first)&&first==1);
    nv_spool_close(&q);
    pid_t pid=fork();assert(pid>=0);
    if(!pid){
        struct nv_spool child;uint64_t id;
        if(!nv_spool_open(&child,d,device,boot,producer,false)||!nv_spool_reserve_event(&child,19,&id)||id!=2)_exit(2);
        // Emulate interrupted write before publication of a new index.
        int fd=openat(d,"i19-0000000000000002",O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);
        if(fd<0||write(fd,"orphan",6)!=6||close(fd))_exit(3);
        kill(getpid(),SIGKILL);_exit(4);
    }
    int status;assert(waitpid(pid,&status,0)==pid&&WIFSIGNALED(status)&&WTERMSIG(status)==SIGKILL);
    assert(nv_spool_open(&q,d,device,boot,producer,false));
    assert(faccessat(d,"i19-0000000000000002",F_OK,0)<0);
    assert(nv_spool_reserve_event(&q,19,&first)&&first==3);
    assert(q.state.loss[1][NV_REJECTED]==1&&q.state.loss[1][NV_EVICTED]==11);
    n=receipt(r,sizeof r,batch3,"[{\"stream\":\"memory\",\"seq\":3,\"status\":\"stored\"}]");
    assert(nv_spool_receipt(&q,r,n));
    assert(q.state.count==pages+reserved-1);
    assert(nv_spool_privacy_purge(&q,1u<<19));
    assert(q.state.count==pages-1&&q.state.loss[19][NV_PRIVACY]==reserved);
    assert(nv_spool_privacy_purge(&q,1u<<19));
    assert(q.state.count==pages-1&&q.state.loss[19][NV_PRIVACY]==reserved);

    // Corrupt the first retained item after admission. Streaming seal must
    // never publish a partial batch or mutate the durable unpinned queue.
    char victim[32];assert(q.state.count>0);
    int vlen=snprintf(victim,sizeof victim,"i%02u-%016" PRIu64,q.state.item[0].code,q.state.item[0].seq);
    assert(vlen==20);
    int itemfd=openat(d,victim,O_RDWR|O_CLOEXEC);assert(itemfd>=0);
    unsigned char saved;assert(pread(itemfd,&saved,1,0)==1);
    unsigned char altered=(unsigned char)(saved^1u);assert(pwrite(itemfd,&altered,1,0)==1);
    size_t retained=q.state.count;
    assert(nv_spool_seal(&q,batch1,200000,false,128)==NV_SPOOL_ERROR);
    assert(q.poisoned&&!q.state.pending&&q.state.count==retained&&faccessat(d,"pending-body",F_OK,0)<0);
    assert(pwrite(itemfd,&saved,1,0)==1&&!close(itemfd));
    nv_spool_close(&q);assert(nv_spool_open(&q,d,device,boot,producer,false));
    assert(q.state.count==retained&&!q.state.pending);
    // Explicitly reject new producer creation on nonempty state.
    nv_spool_close(&q);assert(!nv_spool_open(&q,d,device,boot,producer,true));
    // A failed directory scan is not proof of an empty namespace.
    struct stat old_index,new_index;assert(!fstatat(d,"spool-state",&old_index,0));
    fail_scan=true;assert(!nv_spool_open(&q,d,device,boot,producer,true));fail_scan=false;
    assert(!fstatat(d,"spool-state",&new_index,0)&&old_index.st_ino==new_index.st_ino);
    assert(nv_spool_open(&q,d,device,boot,producer,false)&&q.state.count==pages-1);nv_spool_close(&q);
    // Corruption fails closed instead of deleting retained data.
    int fd=openat(d,"spool-state",O_RDWR|O_CLOEXEC);assert(fd>=0);
    unsigned char byte;assert(pread(fd,&byte,1,100)==1);byte^=1;assert(pwrite(fd,&byte,1,100)==1&&!close(fd));
    assert(!nv_spool_open(&q,d,device,boot,producer,false));
    // Test directory only: remove the fixed fixture's generated files.
    assert(!unlinkat(d,"spool-state",0)&&!unlinkat(d,"spool.lock",0));
    for(size_t i=0;i<pages+10;i++){
        char file[32];int z=snprintf(file,sizeof file,"i02-%016" PRIu64,(uint64_t)i+4);
        assert(z==20);(void)unlinkat(d,file,0);
    }
    for(size_t i=0;i<reserved;i++){
        char file[32];int z=snprintf(file,sizeof file,"i20-%016" PRIu64,(uint64_t)i+2);
        assert(z==20);assert(faccessat(d,file,F_OK,0)<0);
    }
    assert(!close(d)&&!rmdir(path));
    fprintf(stderr,"PASS immutable spool, strict exact receipts, fence/reseal, reserved eviction and process-death recovery\n");
    return 0;
}
