#define _GNU_SOURCE
/* Test-only offset for all saturation processes sharing the boot clock.
 * Absolute BOOTTIME timer deadlines are translated back to kernel time.
 * Production executables never link this file. */
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/timerfd.h>
#define FIXTURE_OFFSET ((time_t)7200)
static int shifted(void){
    const char *v=getenv("NICX_FIXTURE_BOOT_OFFSET");
    return v&&!strcmp(v,"1");
}
int __real_clock_gettime(clockid_t,struct timespec *);
int __wrap_clock_gettime(clockid_t clock,struct timespec *ts){
    int rc=__real_clock_gettime(clock,ts);
    if(!rc&&clock==CLOCK_BOOTTIME&&shifted())ts->tv_sec+=FIXTURE_OFFSET;
    return rc;
}
int __real_timerfd_settime(int,int,const struct itimerspec *,struct itimerspec *);
int __wrap_timerfd_settime(int fd,int flags,const struct itimerspec *value,struct itimerspec *old){
    struct itimerspec adjusted=*value;
    if(shifted()&&(flags&TFD_TIMER_ABSTIME)&&(adjusted.it_value.tv_sec||adjusted.it_value.tv_nsec)){
        if(adjusted.it_value.tv_sec<FIXTURE_OFFSET)adjusted.it_value=(struct timespec){.tv_nsec=1};
        else{
            adjusted.it_value.tv_sec-=FIXTURE_OFFSET;
            if(!adjusted.it_value.tv_sec&&!adjusted.it_value.tv_nsec)adjusted.it_value.tv_nsec=1;
        }
    }
    return __real_timerfd_settime(fd,flags,&adjusted,old);
}
#ifdef NV_FIXTURE_CLOCK_TEST
#include <assert.h>
#include <poll.h>
#include <unistd.h>
#include <stdio.h>
int main(void){
    struct timespec real,virtual;
    assert(!unsetenv("NICX_FIXTURE_BOOT_OFFSET"));
    assert(!__real_clock_gettime(CLOCK_BOOTTIME,&real)&&!clock_gettime(CLOCK_BOOTTIME,&virtual));
    assert(virtual.tv_sec-real.tv_sec<=1);
    assert(!setenv("NICX_FIXTURE_BOOT_OFFSET","1",1));
    assert(!__real_clock_gettime(CLOCK_BOOTTIME,&real)&&!clock_gettime(CLOCK_BOOTTIME,&virtual));
    assert(virtual.tv_sec-real.tv_sec>=FIXTURE_OFFSET&&virtual.tv_sec-real.tv_sec<=FIXTURE_OFFSET+1);
    int fd=timerfd_create(CLOCK_BOOTTIME,TFD_CLOEXEC);assert(fd>=0);
    struct itimerspec when={.it_value=virtual};
    when.it_value.tv_nsec+=10000000L;
    if(when.it_value.tv_nsec>=1000000000L){when.it_value.tv_sec++;when.it_value.tv_nsec-=1000000000L;}
    assert(!timerfd_settime(fd,TFD_TIMER_ABSTIME,&when,NULL));
    struct pollfd ready={.fd=fd,.events=POLLIN};
    assert(poll(&ready,1,1000)==1&&(ready.revents&POLLIN));
    assert(!close(fd));
    puts("PASS fixture boot clock offset and absolute timer translation");
}
#endif
