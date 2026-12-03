#define _GNU_SOURCE
#include "schedule.h"
#include "clock.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <stdlib.h>
#include <inttypes.h>

static void scheduling(void) {
    struct nv_schedule current[NV_PERIODIC_COUNT], next[NV_PERIODIC_COUNT];
    struct nv_policy p[NV_PERIODIC_COUNT];
    struct nv_retired retired[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        p[i]=nv_default(i+1);
        assert(nv_init_open(&current[i],i+1,&p[i],5500));
    }
    struct nv_tick t;
    assert(nv_tick(&current[0],5500,false,&t)&&t.collect_at==0&&t.skipped==0);
    // No fake observations or duplicate attempts at unchanged clock.
    assert(nv_tick(&current[0],5500,false,&t)&&t.collect_at==NV_NONE);
    assert(nv_tick(&current[1],5500,false,&t)&&t.collect_at==0);
    // Close old CPU slots at 10s ... 50s. The slot at 60s belongs to
    // the new policy, and the publication of the preceding window is due.
    p[0]=(struct nv_policy){true,NV_COUNT,60,0,5};
    assert(nv_plan_reload(current,p,60000,next,retired));
    assert(retired[0].changed&&retired[0].skipped==5);
    assert(retired[0].publication_at==60000&&retired[0].publication_windows==1);
    assert(!retired[1].changed&&retired[1].skipped==0&&retired[1].publication_at==NV_NONE);
    assert(next[1].next_ordinal==current[1].next_ordinal);
    assert(nv_tick(&next[0],60000,false,&t)&&t.collect_at==60000&&t.skipped==0);
    assert(nv_tick(&next[1],60000,false,&t)&&t.collect_at==60000&&t.skipped==5);
    memcpy(current,next,sizeof current);
    // A change at an already attempted boundary cannot cause a second read.
    p[0].points=6;
    assert(nv_plan_reload(current,p,60000,next,retired));
    assert(retired[0].changed&&retired[0].skipped==0);
    assert(nv_tick(&next[0],60000,false,&t)&&t.collect_at==NV_NONE);
    assert(nv_tick(&next[0],70000,false,&t)&&t.collect_at==70000);
    memcpy(current,next,sizeof current);
    p[0].enabled=false;
    assert(nv_plan_reload(current,p,80000,next,retired));
    assert(retired[0].skipped==0);
    assert(nv_tick(&next[0],90000,false,&t)&&t.collect_at==NV_NONE);
    memcpy(current,next,sizeof current);
    p[0].enabled=true;
    assert(nv_plan_reload(current,p,120000,next,retired));
    assert(retired[0].skipped==0&&retired[0].publication_windows==0);
    assert(nv_tick(&next[0],120000,false,&t)&&t.collect_at==120000);
    struct nv_schedule before[NV_PERIODIC_COUNT];
    struct nv_retired old_retired[NV_PERIODIC_COUNT];
    memcpy(before,next,sizeof before);memcpy(old_retired,retired,sizeof old_retired);
    p[16].sample_s=1;
    assert(!nv_plan_reload(current,p,120000,next,retired));
    assert(!memcmp(before,next,sizeof before)&&!memcmp(old_retired,retired,sizeof old_retired));
    p[16]=nv_default(17);
    assert(!nv_plan_reload(current,p,1,next,retired));
    assert(!memcmp(before,next,sizeof before)&&!memcmp(old_retired,retired,sizeof old_retired));
}

static const char boot[]="12345678-1234-4123-8123-123456789abc";
static const char proof[]="12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 10000 1800000000\n";
static const char epoch[]="11111111-1111-4111-8111-111111111111";

// Only this fixture controls time; production clock acquisition is unchanged.
static bool fixed_clock;
static uint64_t fixed_ms;
static time_t fixed_wall;
int __real_clock_gettime(clockid_t clock,struct timespec *ts);
int __wrap_clock_gettime(clockid_t clock,struct timespec *ts){
    if(!fixed_clock)return __real_clock_gettime(clock,ts);
    if(clock==CLOCK_REALTIME)*ts=(struct timespec){.tv_sec=fixed_wall};
    else if(clock==CLOCK_BOOTTIME)*ts=(struct timespec){.tv_sec=(time_t)(fixed_ms/1000),.tv_nsec=(long)(fixed_ms%1000)*1000000L};
    else return __real_clock_gettime(clock,ts);
    return 0;
}
static void clock_tests(void) {
    struct nv_clock c;
    assert(nv_clock_evaluate(proof,proof,boot,20000,20001,20003,1800000010,&c));
    assert(c.sync_ms==10000&&c.wall_s==1800000010&&!strcmp(c.epoch,epoch));
    assert(!strcmp(c.observed_at,"2027-01-15T08:00:10Z"));
    assert(nv_clock_evaluate(proof,proof,boot,20000,20000,20000,1800000012,&c));
    assert(!nv_clock_evaluate(proof,proof,boot,20000,20000,20000,1800000013,&c));
    assert(!c.epoch[0]&&!c.observed_at[0]);
    assert(!nv_clock_evaluate(proof,proof,boot,20000,19999,20000,1800000010,&c));
    assert(!nv_clock_evaluate(proof,proof,boot,20000,20001,21001,1800000010,&c));
    assert(!nv_clock_evaluate(proof,proof,boot,20000,20001,20000,1800000010,&c));
    assert(!nv_clock_evaluate(proof,proof,boot,9999,10000,10000,1800000000,&c));
    assert(!nv_clock_evaluate(proof,proof,boot,1810001,1810001,1810001,1800001800,&c));
    assert(!nv_clock_evaluate(proof,proof,epoch,20000,20000,20000,1800000010,&c));
    assert(!nv_clock_evaluate(proof,"",boot,20000,20000,20000,1800000010,&c));
    const char *bad[]={
        "", "no proof\n",
        "12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 010000 1800000000\n",
        "12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 10000 1800000000 extra\n",
        "12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 10000 1800000000",
        "12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 10000 1800000000\n\n",
        "12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 99999999999999999999 1800000000\n",
        "12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-111111111111 10000 1735689600\n",
        "12345678-1234-4123-8123-123456789abc 11111111-1111-4111-8111-11111111111z 10000 1800000000\n"
    };
    for(size_t i=0;i<sizeof bad/sizeof *bad;i++)assert(!nv_clock_evaluate(bad[i],bad[i],boot,20000,20000,20000,1800000010,&c));
    char path[]="/tmp/nicx-clock-test.XXXXXX";
    int fd=mkstemp(path);
    assert(fd>=0);
    uint64_t now;struct timespec wall;
    fixed_clock=true;fixed_ms=20000;fixed_wall=1800000010;
    assert(nv_boot_ms(&now)&&!clock_gettime(CLOCK_REALTIME,&wall));
    char buf[128];int n=snprintf(buf,sizeof buf,"%s %s %" PRIu64 " %" PRIu64 "\n",boot,epoch,now,(uint64_t)wall.tv_sec);
    assert(n>0&&(size_t)n<sizeof buf&&write(fd,buf,(size_t)n)==n);
    assert(!close(fd));
    assert(nv_clock_at(path,boot,now,&c)&&c.source_ms==now&&!strcmp(c.epoch,epoch));
    fixed_ms+=1001;assert(!nv_clock_at(path,boot,now,&c));
    fixed_ms=now;
    assert(nv_clock_at(path,boot,now,&c));
    assert(!chmod(path,0666));
    assert(!nv_clock_at(path,boot,now,&c));
    assert(!unlink(path));
    assert(!mkfifo(path,0600));
    assert(!nv_clock_at(path,boot,now,&c));
    assert(!unlink(path));
    assert(!symlink("/dev/null",path));
    assert(!nv_clock_at(path,boot,now,&c));
    assert(!unlink(path));
    fixed_clock=false;
}
int main(void){
    scheduling();clock_tests();
    puts("PASS native transactional policy boundary/open slot/clock provenance");
    return 0;
}
