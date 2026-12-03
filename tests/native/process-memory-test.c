#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static struct nv_memory_reply m;
static void emit(size_t cap){
    char out[16385];size_t n;
    struct nv_meta meta={.seq=1,.revision=1,.source_ms=m.memory.source_ms};
    assert(nv_wire_task_memory(&meta,&m,out,cap,&n));
    assert(fwrite(out,1,n,stdout)==n&&putchar('\n')!=EOF);
}
static void row(unsigned i,uint32_t pid,uint32_t parent,const char *name,uint64_t rss,uint64_t start){
    char b[512];int n=snprintf(b,sizeof b,"Name:\t%s\nPid:\t%u\nPPid:\t%u\nVmRSS:\t%llu kB\n",name,pid,parent,(unsigned long long)rss);
    assert(n>0&&(size_t)n<sizeof b&&nv_mem_status(b,(size_t)n,pid,&m.memory.row[i]));
    m.memory.row[i].start=start;
}
int main(void){
    const char smaps[]="Pss: 20 kB\nPss_Anon: 10 kB\nPss_File: 9 kB\nPss_Shmem: 1 kB\nPrivate_Clean: 2 kB\nPrivate_Dirty: 3 kB\nSwapPss: 0 kB\nPrivate_Hugetlb: 0 kB\nSwap: 4 kB\n";
    m.memory.available=true;m.memory.source_ms=1000;m.memory.count=4;m.memory.observed=5;
    row(0,2,1,"root",100,1);
    row(1,3,2,"child",80,2);
    row(2,4,2,"reused",40,0); /* parent born later: not attributed */
    row(3,5,3,"192.0.2.1",20,3);
    assert(!strcmp(m.memory.row[3].name,"task"));
    assert(nv_mem_smaps(smaps,sizeof smaps-1,&m.memory.row[0]));
    assert(m.memory.row[0].v[NV_TASK_USS]==5&&m.memory.row[0].v[NV_TASK_SWAP_PSS]==0);
    const char bad[]="Pss: 1 kB\nPss: 2 kB\n";
    assert(!nv_mem_smaps(bad,sizeof bad-1,&m.memory.row[1])&&m.memory.row[1].present==1);
    m.roots.count=1;m.roots.row[0]=(struct nv_service_root){.pid=2,.start=1,.name="dnsmasq"};
    char path[]="/tmp/nicx-memory-apk.XXXXXX";int fd=mkstemp(path);assert(fd>=0);
    const char apk[]="P:dnsmasq-full\nV:2.92.1.4-r1\nF:etc/init.d\nR:dnsmasq\n\nP:unrelated\nV:1-r1\nF:usr/bin\nR:dnsmasq\n\n";
    bool wrote=write(fd,apk,sizeof apk-1)==(ssize_t)(sizeof apk-1);
    bool closed=!close(fd);bool attributed=wrote&&closed&&nv_service_packages(path,&m.roots);
    bool removed=!unlink(path);
    assert(wrote&&closed&&attributed&&removed&&!strcmp(m.roots.row[0].package,"dnsmasq-full-2.92.1.4-r1"));
    emit(16385);emit(1100);
    m.roots.row[0].start=7;emit(16385);
    m.memory.available=false;emit(16385);
    m.memory.available=true;m.memory.count=256;m.memory.observed=260;m.roots.count=0;
    for(unsigned i=0;i<256;i++){
        char name[65];int n=snprintf(name,sizeof name,"worker%u-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",i);
        assert(n>0&&(size_t)n<sizeof name);
        row(i,i+2,1,name,1000+i,1);
    }
    emit(4096);
    return 0;
}
