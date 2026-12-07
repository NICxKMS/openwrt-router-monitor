#define _GNU_SOURCE
#include "health.h"
#include "clock.h"
#include <assert.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* Source-shaped ledgers exercised through actual scheduler/spool snapshot
 * and actual C wire serializer. No live router/source inference. */
static const char device[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char producer[]="22222222-2222-4222-8222-222222222222";
static void empty_dir(int fd){
    DIR *dir=fdopendir(fd);assert(dir);
    struct dirent *e;
    while((e=readdir(dir)))if(strcmp(e->d_name,".")&&strcmp(e->d_name,".."))
        assert(!unlinkat(dirfd(dir),e->d_name,0));
    assert(!closedir(dir));
}
static void emit(struct nv_runtime *r,struct nv_spool *q,uint64_t now,uint64_t seq,bool known){
    struct nv_health h;
    assert(nv_health_snapshot(r,q,true,now,&h));
    h.reader.known=known;h.reader.uncertain=!known;
    if(known){h.reader.dropped=7;memcpy(h.reader.epoch,producer,sizeof producer);}
    struct nv_meta m={.seq=seq,.revision=r->state.revision,.source_ms=now};
    char text[8192];size_t len=0;
    assert(nv_wire_health(&m,&h,boot,text,sizeof text,&len));
    assert(fwrite(text,1,len,stdout)==len&&putchar('\n')!=EOF);
}
int main(void){
    char base[]="/dev/shm/nicx-health.XXXXXX";assert(mkdtemp(base));
    int dir=open(base,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(dir>=0);
    assert(!mkdirat(dir,"runtime",0700)&&!mkdirat(dir,"spool",0700));
    int rt=openat(dir,"runtime",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    int sp=openat(dir,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(rt>=0&&sp>=0);
    uint64_t now;assert(nv_boot_ms(&now));
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=nv_default(i+1);p[i].enabled=false;}
    struct nv_runtime r;struct nv_spool q;
    assert(nv_runtime_open(&r,rt,boot,producer,p,now,true));
    assert(nv_spool_open(&q,sp,device,boot,producer,true));
    r.state.row[0].skipped=2;r.state.row[1].failed=3;
    r.state.session_gap=true;r.state.uncertain=(1u<<0)|(1u<<7);
    for(unsigned i=0;i<NV_STREAM_COUNT;i++){
        q.state.loss[i][i%NV_LOSS_REASONS]=i+1;
    }
    struct nv_health h;assert(nv_health_snapshot(&r,&q,true,now,&h));
    for(unsigned i=0;i<NV_STREAM_COUNT;i++)assert(h.coverage[i][i%NV_LOSS_REASONS]==i+1+(i==0?2u:0u)+(i==1?3u:0u));
    assert(h.coverage[0][NV_SKIPPED]==3&&h.coverage[1][NV_FAILED]==5);
    assert(h.local_loss&&h.rejected&&h.skipped&&h.adaptive&&!h.queue_record_count&&!h.queue_age_known);
    emit(&r,&q,now,1,true);
    memset(q.state.loss,0,sizeof q.state.loss);
    r.state.row[0].skipped=r.state.row[1].failed=0;
    r.state.session_gap=false;r.state.uncertain=0;
    emit(&r,&q,now,2,false);
    nv_spool_close(&q);nv_runtime_close(&r);
    empty_dir(rt);empty_dir(sp);
    assert(!unlinkat(dir,"runtime",AT_REMOVEDIR)&&!unlinkat(dir,"spool",AT_REMOVEDIR)&&!close(dir)&&!rmdir(base));
    return 0;
}
