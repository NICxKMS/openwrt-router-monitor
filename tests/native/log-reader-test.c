#define _GNU_SOURCE
#include "log-reader.h"
#include "clock.h"
#include <assert.h>
#include <dirent.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static struct nv_spool q;
static struct nv_log_reader r;
static struct uloop_timeout tick,watchdog;
static unsigned phase;
static uint64_t start;
static const char *helper;
static char first_epoch[37];
static void write_record(struct nv_log_event *e){
    const unsigned char *p=(const unsigned char *)e;
    size_t n=sizeof *e;
    while(n){ssize_t k=write(1,p,n);assert(k>0);p+=(size_t)k;n-=(size_t)k;}
}
static int child(const char *mode){
    if(!strcmp(mode,"/hang")){for(;;)pause();}
    struct nv_log_event e={.severity=NV_LOG_READY_RECORD};
    write_record(&e);
    const char *msg="netifd: interface link up";
    assert(nv_log_parse_event(1,5,false,msg,strlen(msg),&e)==NV_LOG_SAFE);write_record(&e);
    e=(struct nv_log_event){.id=2,.severity=NV_LOG_FILTERED_RECORD};write_record(&e);
    msg="Out of memory: Killed process 42";
    assert(nv_log_parse_event(3,3,true,msg,strlen(msg),&e)==NV_LOG_SAFE);write_record(&e);
    write_record(&e); // duplicate
    if(!strcmp(mode,"/exit"))return 0;
    for(;;)pause();
}
static void advance(struct uloop_timeout *t){
    uint64_t now;assert(nv_boot_ms(&now));
    switch(phase){
        case 0:
            if(!r.ready||r.buffer.count!=2)break;
            assert(r.buffer.rows[0].count==1&&r.buffer.rows[1].count==1);
            assert(r.buffer.uncertain&&r.buffer.dropped==0&&nv_uuid(r.epoch));
            memcpy(first_epoch,r.epoch,37);
            r.flush_at=now;
            assert(nv_log_reader_tick(&r,&q,1,now,true,5,helper,"/feed")&&q.state.count==2);
            assert(nv_spool_withdraw(&q,NV_LOG_MASK)&&q.state.count==0&&q.state.loss[18][NV_PRIVACY]==1&&q.state.loss[19][NV_PRIVACY]==1);
            assert(nv_log_reader_tick(&r,&q,1,now,false,5,helper,"/feed")&&!r.enabled);
            phase=1;break;
        case 1:
            if(r.active)break;
            assert(nv_log_reader_tick(&r,&q,1,now,false,5,helper,"/feed")&&!r.active);
            r.retry_at=now;assert(nv_log_reader_tick(&r,&q,2,now,true,5,helper,"/feed"));
            phase=2;break;
        case 2:
            if(!r.ready||r.buffer.count!=2)break;
            assert(strcmp(first_epoch,r.epoch));
            // Unexpected child failure; unfinished buffer is uncertain.
            assert(!kill(r.process.pid,SIGKILL));phase=3;break;
        case 3:
            if(r.active)break;
            assert(r.buffer.uncertain);
            r.retry_at=now;r.flush_at=now+10000;
            assert(nv_log_reader_tick(&r,&q,2,now,true,5,helper,"/hang"));
            r.ready_deadline=now;phase=4;break;
        case 4:
            assert(nv_log_reader_tick(&r,&q,2,now,true,5,helper,"/hang"));
            phase=5;break;
        case 5:
            if(r.active)break;
            assert(!r.ready&&!r.failed&&r.buffer.uncertain);
            r.retry_at=now;r.flush_at=now+10000;
            assert(nv_log_reader_tick(&r,&q,2,now,true,5,helper,"/exit"));
            phase=6;break;
        case 6:
            if(r.active)break;
            assert(r.buffer.count==2&&!r.failed);
            nv_log_reader_stop(&r);uloop_end();return;
        default:assert(false);
    }
    assert(!uloop_timeout_set(t,10));
}
static bool timed_out;
static void timeout_cb(struct uloop_timeout *t){(void)t;timed_out=true;nv_log_reader_stop(&r);uloop_end();}
int main(int argc,char **argv){
    if(argc==3&&!strcmp(argv[1],"log-feed"))return child(argv[2]);
    assert(argc==2);
    helper=argv[1];
    char path[]="/dev/shm/nicx-reader.XXXXXX";assert(mkdtemp(path));
    int dir=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(dir>=0);
    assert(nv_spool_open(&q,dir,"12345678-1234-4123-8123-123456789abc","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",true));
    assert(!uloop_init());nv_log_reader_init(&r);
    assert(nv_boot_ms(&start));
    assert(nv_log_reader_tick(&r,&q,1,start,false,5,helper,"/feed")&&!r.active);
    assert(nv_log_reader_tick(&r,&q,1,start,true,5,helper,"/feed")&&r.active);
    tick.cb=advance;watchdog.cb=timeout_cb;
    assert(!uloop_timeout_set(&tick,10)&&!uloop_timeout_set(&watchdog,5000));
    assert(uloop_run()>=0&&!timed_out&&phase==6&&!r.active);
    if(watchdog.pending)uloop_timeout_cancel(&watchdog);
    if(tick.pending)uloop_timeout_cancel(&tick);
    uloop_done();nv_spool_close(&q);close(dir);
    DIR *d=opendir(path);assert(d);
    struct dirent *de;
    while((de=readdir(d)))if(strcmp(de->d_name,".")&&strcmp(de->d_name,".."))assert(!unlinkat(dirfd(d),de->d_name,0));
    assert(!closedir(d)&&!rmdir(path));
    puts("PASS native reader start/consent/flush/withdrawal/restart/setup-timeout and reaping");
    return 0;
}
