#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static struct nv_memory_reply m;
static struct nv_cgroups old;
int main(int argc,char **argv){
    assert(argc==3);
    int proc=open(argv[1],O_RDONLY|O_DIRECTORY|O_CLOEXEC),cg=open(argv[2],O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(proc>=0&&cg>=0);
    m.roots.count=4;
    m.roots.row[0]=(struct nv_service_root){.pid=42,.start=100,.name="nicx-telemetry"};
    m.roots.row[1]=(struct nv_service_root){.pid=43,.start=101,.name="nicx-telemetry"};
    m.roots.row[2]=(struct nv_service_root){.pid=44,.start=999,.name="other"};
    m.roots.row[3]=(struct nv_service_root){.pid=45,.start=103,.name="dnsmasq"};
    assert(nv_capture_cgroups(proc,cg,&m.roots,42,&m.cgroups));
    assert(nv_cgroups_ok(&m.cgroups));
    assert(m.cgroups.cores==2&&m.cgroups.discovered==3&&m.cgroups.count==2&&m.cgroups.agent_verified);
    assert(m.cgroups.row[0].verified==1&&m.cgroups.row[0].state==NV_CG_ACTIVE&&m.cgroups.row[0].v[3]==123456);
    assert(m.cgroups.row[1].state==NV_CG_PARTIAL);
    old=m.cgroups;
    for(unsigned i=0;i<m.cgroups.count;i++){
        old.row[i].source_ms=1000;m.cgroups.row[i].source_ms=2000;
        old.row[i].v[0]=1000000;m.cgroups.row[i].v[0]=1500000;
    }
    old.source_ms=1000;m.cgroups.source_ms=2000;m.memory.source_ms=2001;
    struct nv_meta meta={.seq=1,.revision=1,.source_ms=2001};
    char out[16385];size_t n;
    assert(nv_wire_task_memory_cgroups(&meta,&m,&old,out,sizeof out,&n));puts(out);
    old.row[0].ino++;
    assert(nv_wire_task_memory_cgroups(&meta,&m,&old,out,sizeof out,&n));puts(out);
    assert(nv_wire_task_memory_cgroups(&meta,&m,&old,out,900,&n));puts(out);
    close(proc);close(cg);return 0;
}
