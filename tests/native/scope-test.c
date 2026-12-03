#define _GNU_SOURCE
#include "scope.h"
#include "clock.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <unistd.h>

static const char origin[]="https://fixture.invalid";
static const char device[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static int fixture_root=-1;
static uint64_t fixture_now;
static unsigned sampled;
bool __wrap_nv_boot_ms(uint64_t *out){
    int lock=openat(fixture_root,"agent.lock",O_RDONLY|O_CLOEXEC);
    assert(lock>=0&&flock(lock,LOCK_EX|LOCK_NB)<0);
    assert(!close(lock));sampled++;*out=fixture_now;return true;
}
static void cleanup_scope(int parent,const char *name,bool pending){
    int fd=openat(parent,name,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    int rt=openat(fd,"runtime",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    int sp=openat(fd,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(rt>=0&&sp>=0);
    if(pending)assert(!unlinkat(sp,"pending-body",0)&&!unlinkat(sp,"i20-0000000000000001",0));
    assert(!unlinkat(rt,"scheduler-state",0)&&!unlinkat(rt,"scheduler.lock",0));
    assert(!unlinkat(sp,"spool-state",0)&&!unlinkat(sp,"spool.lock",0));
    assert(!close(rt)&&!close(sp));
    assert(!unlinkat(fd,"runtime",AT_REMOVEDIR)&&!unlinkat(fd,"spool",AT_REMOVEDIR)&&!unlinkat(fd,"scope",0)&&!close(fd));
    assert(!unlinkat(parent,name,AT_REMOVEDIR));
}
static void successor(void){
    char path[]="/dev/shm/nicx-successor.XXXXXX";assert(mkdtemp(path));
    int root=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(root>=0);
    const char next[]="12345678-1234-4123-8123-123456789abd";
    const char batch[]="33333333-3333-4333-8333-333333333333";
    const char event[]="{\"stream\":\"critical\",\"seq\":1,\"policy_revision\":1,\"source_ms\":10000,\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"severity\":3,\"service\":\"kernel\",\"message\":\"predecessor-only\"}}";
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)p[i]=nv_default(i+1);
    struct nv_scope s;assert(nv_scope_open(&s,root,origin,device,boot,p,10000));
    char old[37];memcpy(old,s.spool.producer,sizeof old);
    uint64_t seq;assert(nv_spool_reserve_event(&s.spool,20,&seq)&&seq==1);
    assert(nv_spool_put(&s.spool,20,seq,1,10000,10000,event,sizeof event-1)==NV_SPOOL_STORED);
    assert(nv_spool_seal(&s.spool,batch,10000,false,128)==NV_SPOOL_STORED);
    char before[2048],after[2048];size_t len,got;
    assert(nv_spool_read_pending(&s.spool,before,sizeof before,&len));
    nv_scope_close(&s);
    assert(!nv_scope_open(&s,root,origin,next,boot,p,11000));
    // Same atomic retirement boundary as the confirmed management RPC.
    int ns=openat(root,"native-v2",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(ns>=0);
    assert(!mkdirat(root,"credential-work",0700));
    int work=openat(root,"credential-work",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(work>=0);
    assert(!renameat(ns,"active",work,"retired-native-scope"));
    assert(nv_scope_open(&s,root,origin,next,boot,p,11000));
    assert(strcmp(old,s.spool.producer)&&!strcmp(s.spool.device,next));
    assert(!s.spool.state.pending&&!s.spool.state.count&&s.spool.state.reserved[20-NV_PERIODIC_COUNT-1]==0);
    assert(s.runtime.state.row[0].seq==0);
    const char fresh[]="{\"stream\":\"critical\",\"seq\":1,\"policy_revision\":1,\"source_ms\":11000,\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"severity\":3,\"service\":\"kernel\",\"message\":\"successor-only\"}}";
    assert(nv_spool_reserve_event(&s.spool,20,&seq)&&seq==1);
    assert(nv_spool_put(&s.spool,20,seq,1,11000,11000,fresh,sizeof fresh-1)==NV_SPOOL_STORED);
    assert(nv_spool_seal(&s.spool,"44444444-4444-4444-8444-444444444444",11000,false,128)==NV_SPOOL_STORED);
    assert(nv_spool_read_pending(&s.spool,after,sizeof after-1,&got));after[got]=0;
    assert(strstr(after,next)&&strstr(after,s.spool.producer)&&strstr(after,"successor-only"));
    assert(!strstr(after,device)&&!strstr(after,old)&&!strstr(after,"predecessor-only"));
    nv_scope_close(&s);
    assert(!nv_scope_open(&s,root,origin,device,boot,p,12000));
    // A killed RPC may leave the retired directory until its next
    // cleanup. Old bytes are isolated, never visible to the new sender.
    int retired=openat(work,"retired-native-scope/spool/pending-body",O_RDONLY|O_CLOEXEC);assert(retired>=0);
    ssize_t n=read(retired,after,sizeof after);assert(n>0);got=(size_t)n;
    assert(got==len&&!memcmp(before,after,len)&&!close(retired));
    cleanup_scope(work,"retired-native-scope",true);
    cleanup_scope(ns,"active",true);
    assert(!close(work)&&!close(ns)&&!unlinkat(root,"credential-work",AT_REMOVEDIR)&&!unlinkat(root,"native-v2",AT_REMOVEDIR));
    assert(!unlinkat(root,"agent.lock",0)&&!close(root)&&!rmdir(path));
    puts("PASS confirmed successor retirement isolates predecessor pending and creates fresh producer/sequence");
}
int main(void){
    char path[]="/dev/shm/nicx-scope.XXXXXX";assert(mkdtemp(path));
    int root=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(root>=0);fixture_root=root;
    // A killed initializer left an unpublished namespace, with no
    // network-capable active scope.
    assert(!mkdirat(root,"native-v2",0700));
    int ns=openat(root,"native-v2",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(ns>=0);
    assert(!mkdirat(ns,"initializing",0700));
    int stage=openat(ns,"initializing",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(stage>=0);
    assert(!mkdirat(stage,"runtime",0700));
    int rt=openat(stage,"runtime",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(rt>=0);
    int fd=openat(rt,"scheduler-state.new",O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);
    assert(fd>=0&&write(fd,"partial",7)==7&&!close(fd)&&!close(rt)&&!close(stage));
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)p[i]=nv_default(i+1);
    struct nv_scope s,other;
    assert(nv_scope_open(&s,root,origin,device,boot,p,10000));
    assert(!nv_scope_open(&other,root,origin,device,boot,p,UINT64_MAX)&&sampled==0);
    assert(faccessat(ns,"initializing",F_OK,0)<0);
    char producer[37];memcpy(producer,s.spool.producer,37);assert(nv_uuid(producer));
    assert(!strcmp(producer,s.runtime.producer));
    struct nv_work w;assert(nv_runtime_dispatch(&s.runtime,10000,false,&w));
    assert(w.jobs[0].seq==1);
    uint64_t bytes;assert(nv_scope_allocated(&s,&bytes)&&bytes>0&&bytes<1024*1024);
    nv_scope_close(&s);
    assert(!nv_scope_open(&s,root,"https://other.invalid",device,boot,p,11000));
    assert(!nv_scope_open(&s,root,origin,device,"11111111-1111-4111-8111-111111111112",p,11000));
    assert(!nv_scope_open(&s,root,origin,device,boot,p,9999));
    fixture_now=9999;assert(!nv_scope_open(&s,root,origin,device,boot,p,UINT64_MAX)&&sampled==1);
    fixture_now=11000;assert(nv_scope_open(&s,root,origin,device,boot,p,UINT64_MAX)&&sampled==2);
    assert(!strcmp(s.spool.producer,producer)&&s.runtime.state.session_gap&&s.runtime.state.row[0].seq==1);
    assert(s.runtime.state.uncertain&1u);
    assert(!symlinkat("/etc/passwd",s.activefd,"unexpected"));
    assert(!nv_scope_allocated(&s,&bytes));
    assert(!unlinkat(s.activefd,"unexpected",0));
    int active=fcntl(s.activefd,F_DUPFD_CLOEXEC,3);assert(active>=0);
    nv_scope_close(&s);
    rt=openat(active,"runtime",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    int sp=openat(active,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(rt>=0&&sp>=0);
    // Missing published state is not repaired by reusing a producer.
    assert(!unlinkat(rt,"scheduler-state",0));
    assert(!nv_scope_open(&s,root,origin,device,boot,p,12000));
    assert(!unlinkat(rt,"scheduler.lock",0)&&!unlinkat(sp,"spool-state",0)&&!unlinkat(sp,"spool.lock",0));
    assert(!close(rt)&&!close(sp));
    assert(!unlinkat(active,"runtime",AT_REMOVEDIR)&&!unlinkat(active,"spool",AT_REMOVEDIR)&&!unlinkat(active,"scope",0)&&!close(active));
    assert(!unlinkat(ns,"active",AT_REMOVEDIR)&&!close(ns)&&!unlinkat(root,"native-v2",AT_REMOVEDIR));
    assert(!unlinkat(root,"agent.lock",0)&&!close(root)&&!rmdir(path));
    successor();
    puts("PASS native scope publication, shared agent lock, producer continuity, incomplete initialization recovery, binding and measured allocation");
    return 0;
}
