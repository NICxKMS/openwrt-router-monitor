#define _GNU_SOURCE
#include "core-wire.h"
#include "kernel-memory.h"
#include "readers.h"
#include "wifi.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static bool identify(void *arg,const char *node,char id[29]){return nv_wifi_reservation_id(arg,node,id);}
int main(int argc,char **argv){
    assert(argc==4||argc==5);
    int proc=open(argv[1],O_RDONLY|O_DIRECTORY|O_CLOEXEC),block=open(argv[2],O_RDONLY|O_DIRECTORY|O_CLOEXEC),dt=open(argv[3],O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(proc>=0&&block>=0&&dt>=0);
    static struct nv_hardware h;
    static char scratch[NV_PROC_SCRATCH_MAX];
    char salt[65];memset(salt,'a',64);salt[64]=0;
    nv_kmem_capture(proc,block,dt,scratch,sizeof scratch,argc==4?identify:NULL,salt,&h.memory);
    assert(!close(proc)&&!close(block)&&!close(dt)&&nv_kmem_ok(&h.memory));
    h.source_ms=1000;h.memory_ms=h.completed_ms=1002;
    struct nv_meta m={1,1,1002,NULL};size_t n;char body[16385];
    assert(nv_wire_hardware(&m,&h,NULL,body,sizeof body,&n)&&n<=12288);
    puts(body);
    // Smaller wire budget forces reduced projection without another source sweep.
    assert(nv_wire_hardware(&m,&h,NULL,body,2500,&n));
    puts(body);
    return 0;
}
