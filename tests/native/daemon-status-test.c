#define _GNU_SOURCE
/* Exercise the unchanged production static status_write implementation.
 * Unused lifecycle functions are discarded by function-section linking.
 * This is NOT evidence of a running target daemon, network or credentials. */
#include "../../openwrt/nicx-telemetry/src/daemon.c"
#include <assert.h>
#include <stdlib.h>

static const char dev[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char prod[]="22222222-2222-4222-8222-222222222222";
static void emit(int dir){
    int fd=openat(dir,"status.json",O_RDONLY|O_NOFOLLOW|O_CLOEXEC);assert(fd>=0);
    char text[8192];ssize_t n=read(fd,text,sizeof text);assert(n>0&&(size_t)n<sizeof text&&!close(fd));
    assert(fwrite(text,1,(size_t)n,stdout)==(size_t)n);
}
int main(void){
    char path[]="/dev/shm/nicx-daemon-status.XXXXXX";assert(mkdtemp(path));
    int dir=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(dir>=0);
    assert(!mkdirat(dir,"runtime",0700)&&!mkdirat(dir,"spool",0700));
    int rt=openat(dir,"runtime",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    int sp=openat(dir,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(rt>=0&&sp>=0);
    struct daemon_state *d=calloc(1,sizeof *d);assert(d);
    d->root=dir;d->scope.nsfd=dir;
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=nv_default(i+1);p[i].enabled=i==0||i==1;}
    uint64_t now;assert(nv_boot_ms(&now));
    assert(nv_runtime_open(&d->scope.runtime,rt,boot,prod,p,now,true));
    assert(nv_spool_open(&d->scope.spool,sp,dev,boot,prod,true));
    d->upload.permitted=true;
    d->driver.loop.attempt[0]=(struct nv_attempt_health){.known=true,.published=true,.lag_ms=0,.duration_ms=12,.finished_ms=now};
    d->scope.runtime.state.row[1].skipped=2;
    assert(status_write(d,true));emit(dir);
    assert(status_write(d,false));emit(dir);
    nv_spool_close(&d->scope.spool);nv_runtime_close(&d->scope.runtime);
    assert(!unlinkat(dir,"status.json",0));
    assert(!unlinkat(rt,"scheduler-state",0)&&!unlinkat(rt,"scheduler.lock",0));
    assert(!unlinkat(sp,"spool-state",0)&&!unlinkat(sp,"spool.lock",0));
    assert(!close(rt)&&!close(sp));
    assert(!unlinkat(dir,"runtime",AT_REMOVEDIR)&&!unlinkat(dir,"spool",AT_REMOVEDIR)&&!close(dir)&&!rmdir(path));
    free(d);return 0;
}
