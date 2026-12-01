#define _GNU_SOURCE
#include "revision.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char boot[]="12345678-1234-4123-8123-123456789abc";
static const char producer[]="11111111-1111-4111-8111-111111111111";
static const char other[]="22222222-2222-4222-8222-222222222222";

int main(void) {
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)p[i]=nv_default(i+1);
    char path[]="/dev/shm/nicx-revision-test.XXXXXX";
    assert(mkdtemp(path));
    int d=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    assert(d>=0);
    struct nv_revision r,prior;
    assert(nv_revision_prepare(d,boot,producer,p,&r)&&r.prior==0&&r.revision==1&&r.changed);
    assert(nv_revision_commit(d,boot,producer,p,&r));
    prior=r;
    assert(!nv_revision_commit(d,boot,producer,p,&prior)); // stale plan
    struct stat a,b;assert(!fstatat(d,"policy-state",&a,0));
    assert(nv_revision_prepare(d,boot,producer,p,&r)&&r.prior==1&&r.revision==1&&!r.changed);
    assert(nv_revision_commit(d,boot,producer,p,&r));
    assert(!fstatat(d,"policy-state",&b,0)&&a.st_ino==b.st_ino);
    p[0].sample_s=15;
    assert(nv_revision_prepare(d,boot,producer,p,&r)&&r.prior==1&&r.revision==2&&r.changed);
    p[0].sample_s=16;
    assert(!nv_revision_commit(d,boot,producer,p,&r)); // altered candidate
    p[0].sample_s=15;
    // Crash before atomic rename: stale temporary ignored by prepare,
    // removed by sole writer during commit. Original state still valid.
    assert(!symlinkat("/dev/null",d,"policy-state.new"));
    assert(nv_revision_commit(d,boot,producer,p,&r));
    assert(nv_revision_prepare(d,boot,producer,p,&r)&&r.revision==2&&!r.changed);
    assert(!nv_revision_prepare(d,boot,other,p,&r));
    assert(!nv_revision_prepare(d,other,producer,p,&r));
    assert(!fchmodat(d,"policy-state",0644,0));
    assert(!nv_revision_prepare(d,boot,producer,p,&r));
    assert(!unlinkat(d,"policy-state",0));
    int fd=openat(d,"policy-state",O_WRONLY|O_CREAT|O_EXCL,0600);
    assert(fd>=0&&write(fd,"invalid",7)==7&&!close(fd));
    assert(!nv_revision_prepare(d,boot,producer,p,&r));
    assert(!unlinkat(d,"policy-state",0));
    assert(!symlinkat("/dev/null",d,"policy-state"));
    assert(!nv_revision_prepare(d,boot,producer,p,&r));
    assert(!unlinkat(d,"policy-state",0));
    assert(!fchmod(d,0755));
    assert(!nv_revision_prepare(d,boot,producer,p,&r));
    assert(!fchmod(d,0700));
    assert(!close(d)&&!rmdir(path));
    int outside=open(".",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(outside>=0);
    assert(!nv_revision_prepare(outside,boot,producer,p,&r));
    assert(!close(outside));
    puts("PASS RAM-only atomic policy revision, restart, corruption, stale plan and scope fencing");
    return 0;
}
