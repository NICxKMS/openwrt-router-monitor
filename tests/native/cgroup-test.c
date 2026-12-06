#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static struct nv_memory_reply m;
static struct nv_cgroups old;
static int fixture_proc;
static bool migrate;
bool __real_nv_read_at(int dirfd,const char *name,char *buffer,size_t capacity,size_t *used);
static void membership(const char *text){
    int fd=openat(fixture_proc,"43/cgroup",O_WRONLY|O_TRUNC|O_CLOEXEC);
    assert(fd>=0&&write(fd,text,strlen(text))==(ssize_t)strlen(text)&&!close(fd));
}
bool __wrap_nv_read_at(int dirfd,const char *name,char *buffer,size_t capacity,size_t *used){
    bool result=__real_nv_read_at(dirfd,name,buffer,capacity,used);
    if(migrate&&!strcmp(name,"memory.events")){
        migrate=false;
        membership("0::/services/nicx-telemetry/instance1\n");
    }
    return result;
}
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
    fixture_proc=proc;
    membership("0::/services/nicx-telemetry/instance2\n");
    assert(nv_capture_cgroups(proc,cg,&m.roots,42,&m.cgroups));
    assert(m.cgroups.row[0].verified==2&&m.cgroups.row[0].state==NV_CG_ACTIVE);
    migrate=true;
    assert(nv_capture_cgroups(proc,cg,&m.roots,42,&m.cgroups)&&!migrate);
    assert(m.cgroups.count==1&&!m.cgroups.agent_verified&&!strcmp(m.cgroups.row[0].name,"dnsmasq"));
    assert(nv_capture_cgroups(proc,cg,&m.roots,42,&m.cgroups));
    assert(m.cgroups.count==2&&m.cgroups.row[0].verified==1);
    old=m.cgroups;
    for(unsigned i=0;i<m.cgroups.count;i++){
        old.row[i].cpu_ms=1000;m.cgroups.row[i].cpu_ms=2000;
        old.row[i].source_ms=1700;m.cgroups.row[i].source_ms=2100;
        old.row[i].v[0]=1000000;m.cgroups.row[i].v[0]=1500000;
    }
    old.source_ms=1700;m.cgroups.source_ms=2100;m.memory.source_ms=2101;
    struct nv_meta meta={.seq=1,.revision=1,.source_ms=2101};
    char out[16385];size_t n;
    assert(nv_wire_task_memory_cgroups(&meta,&m,&old,out,sizeof out,&n));puts(out);
    old.row[0].ino++;
    assert(nv_wire_task_memory_cgroups(&meta,&m,&old,out,sizeof out,&n));puts(out);
    assert(nv_wire_task_memory_cgroups(&meta,&m,&old,out,900,&n));puts(out);
    // A malformed individual core makes online topology incomplete. Never
    // divide charged service CPU by the surviving subset count.
    const char partial[]="cpu 1 0 0 1 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0 0 0\ncpu1 bad 0 0 1 0 0 0 0 0 0\n";
    int statfile=openat(proc,"stat",O_WRONLY|O_TRUNC|O_CLOEXEC);assert(statfile>=0);
    assert(write(statfile,partial,sizeof partial-1)==(ssize_t)(sizeof partial-1)&&!close(statfile));
    assert(nv_capture_cgroups(proc,cg,&m.roots,42,&m.cgroups));
    assert(m.cgroups.cores==0&&m.cgroups.count>0&&nv_cgroups_ok(&m.cgroups));
    m.memory.source_ms=m.cgroups.source_ms;meta.source_ms=m.memory.source_ms;meta.seq++;
    assert(nv_wire_task_memory_cgroups(&meta,&m,&old,out,sizeof out,&n));puts(out);
    close(proc);close(cg);return 0;
}
