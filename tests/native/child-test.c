#define _GNU_SOURCE
#include "child.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static struct nv_child child;
static struct uloop_timeout watchdog, cancellation;
static unsigned completed;
static bool success;
static size_t expect_len=4;
static struct nv_job job={.code=3,.seq=1,.revision=1,.slot=0};
static void done(void *arg,const struct nv_job *actual,bool ok,const void *data,size_t len){
    (void)arg;
    assert(actual->code==job.code&&actual->seq==job.seq&&!nv_child_busy(&child));
    completed++;success=ok;
    if(ok){assert(len==expect_len);if(len==4)assert(!memcmp(data,"abcd",4));else for(size_t i=0;i<len;i++)assert(((const char *)data)[i]=='0');}
    else assert(!data&&!len);
    uloop_end();
}
static void cancel(struct uloop_timeout *t){(void)t;assert(nv_child_cancel(&child,&job));}
static void expired(struct uloop_timeout *t){(void)t;assert(!"child watchdog");}
static void run(char *cmd,bool expected,bool kill_child){
    char *argv[]={"/bin/sh","-c",cmd,NULL};
    unsigned before=completed;
    assert(nv_child_start(&child,"/bin/sh",argv,&job,expect_len,done,NULL));
    assert(!child.data&&child.used==0&&fcntl(child.io.fd,F_GETPIPE_SZ)==4096);
    struct nv_job stale=job;stale.seq++;
    assert(!nv_child_cancel(&child,&stale));
    assert(!nv_child_start(&child,"/bin/sh",argv,&job,expect_len,done,NULL));
    assert(!uloop_timeout_set(&watchdog,2000));
    if(kill_child)assert(!uloop_timeout_set(&cancellation,50));
    assert(uloop_run()>=0);
    assert(completed==before+1&&success==expected&&!nv_child_busy(&child));
    assert(!uloop_timeout_cancel(&watchdog));
    job.seq++;
}
int main(void){
    // Shell commands are fixed test fixtures; production uses native exec.
    nv_child_init(&child);assert(!uloop_init());watchdog.cb=expired;cancellation.cb=cancel;
    run("printf abcd",true,false);
    run("printf abc",false,false);
    run("printf abcde",false,false);
    run("printf abcd; exit 1",false,false);
    run("while :; do :; done",false,true);
    expect_len=40000;
    run("printf '%040000d' 0",true,false);
    run("printf '%040001d' 0",false,false);
    uloop_done();
    puts("PASS bounded exec child exact reply, oversized/short/error, timeout and stale-token fencing");
    return 0;
}
