#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static struct nv_memory_reply r;
static struct nv_hardware h;
int main(void){
    r.memory.available=true;r.memory.source_ms=2001;r.memory.count=NV_MEM_TASKS;r.memory.observed=NV_MEM_TASKS;
    for(unsigned i=0;i<NV_MEM_TASKS;i++){
        struct nv_task_mem *p=&r.memory.row[i];p->pid=i+2;p->ppid=1;p->start=100+i;p->present=1;p->v[NV_TASK_RSS]=50000;
        (void)snprintf(p->name,sizeof p->name,"task-%03u",i);
    }
    r.cgroups.attempted=true;r.cgroups.source_ms=2000;r.cgroups.cores=4;
    r.cgroups.count=NV_CGROUP_ROWS;r.cgroups.discovered=NV_SERVICE_ROOTS;
    for(unsigned i=0;i<4;i++)r.cgroups.cpu[i]=(int32_t)i;
    for(unsigned i=0;i<NV_CGROUP_ROWS;i++){
        struct nv_cgroup_row *p=&r.cgroups.row[i];
        (void)snprintf(p->name,sizeof p->name,"service-%03u-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",i);
        p->source_ms=2000;p->dev=1;p->ino=i+1;p->present=(1u<<NV_CGROUP_FIELDS)-1;p->verified=2;p->memory_instances=2;p->state=NV_CG_ACTIVE;
        for(unsigned j=0;j<NV_CGROUP_FIELDS;j++)p->v[j]=NV_JSON_INT_MAX;
    }
    struct nv_meta m={1,1,2001,NULL};char out[16385];size_t n;
    assert(nv_wire_task_memory(&m,&r,out,sizeof out,&n)&&n<=16384);puts(out);
    h.source_ms=2000;h.memory_ms=2001;h.completed_ms=2001;
    h.memory.captured=true;h.memory.res_read=true;h.memory.alloc_read=true;h.memory.slab_read=true;
    h.memory.page_kb=(struct nv_value){true,4};
    h.memory.zones=NV_KMEM_ZONES;h.memory.buddies=NV_KMEM_ZONES;
    h.memory.reservations=NV_KMEM_RES;h.memory.slabs=h.memory.allocations=NV_KMEM_RANK;
    for(unsigned i=0;i<NV_KMEM_ZONES;i++){
        (void)snprintf(h.memory.zone[i].name,sizeof h.memory.zone[i].name,"%u_Normal",i);
        for(unsigned j=0;j<7;j++)h.memory.zone[i].field[j]=(struct nv_value){true,NV_JSON_INT_MAX};
        (void)snprintf(h.memory.buddy[i].name,sizeof h.memory.buddy[i].name,"%u_Normal",i);
        h.memory.buddy[i].orders=20;for(unsigned j=0;j<20;j++)h.memory.buddy[i].blocks[j]=NV_JSON_INT_MAX;
    }
    for(unsigned i=0;i<NV_KMEM_RES;i++){
        (void)snprintf(h.memory.reservation[i].name,sizeof h.memory.reservation[i].name,"reserved-area-%u",i);
        (void)snprintf(h.memory.reservation[i].id,sizeof h.memory.reservation[i].id,"reservation-%016x",i);
        h.memory.reservation[i].bytes=NV_JSON_INT_MAX;h.memory.reservation[i].no_map=true;
    }
    for(unsigned i=0;i<NV_KMEM_RANK;i++){
        (void)snprintf(h.memory.slab[i].name,sizeof h.memory.slab[i].name,"slab_%u",i);
        (void)snprintf(h.memory.alloc[i].name,sizeof h.memory.alloc[i].name,"drivers/net/fixture_%u.c:99",i);
        h.memory.slab[i].bytes=h.memory.slab[i].count=NV_JSON_INT_MAX;
        h.memory.alloc[i].bytes=NV_JSON_INT_MAX;h.memory.alloc[i].count=UINT64_MAX;
    }
    assert(nv_wire_hardware(&m,&h,NULL,out,sizeof out,&n)&&n<=12288);puts(out);
    return 0;
}
