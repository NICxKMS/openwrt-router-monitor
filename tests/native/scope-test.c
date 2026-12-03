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
    puts("PASS native scope publication, shared agent lock, producer continuity, incomplete initialization recovery, binding and measured allocation");
    return 0;
}
