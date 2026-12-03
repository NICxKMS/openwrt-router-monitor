#define _GNU_SOURCE
#include "core-wire.h"
#include "readers.h"
#include "pressure.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static char data[NV_PROC_SCRATCH_MAX],wire[16385];
static size_t read_input(const char *path){
    FILE *f=fopen(path,"rb");assert(f);size_t n=fread(data,1,sizeof data,f);
    assert(!ferror(f)&&fgetc(f)==EOF&&!fclose(f));return n;
}
static int directory(const char *path){int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);return fd;}
int main(int argc,char **argv){
    assert(argc>=3);struct nv_meta m={1,1,20000,NULL};size_t n=0;
    if(!strcmp(argv[1],"cpu")){
        assert(argc==4);
        struct nv_cpu_snapshot a,b;struct nv_cpu_measurement v;
        size_t len=read_input(argv[2]);assert(nv_cpu_parse(data,len,10000,&a));
        len=read_input(argv[3]);assert(nv_cpu_parse(data,len,20000,&b)&&nv_cpu_measure(&a,&b,&v));
        assert(nv_wire_cpu(&m,&b,&v,true,0.25,wire,sizeof wire,&n));
    }else if(!strcmp(argv[1],"memory")){
        assert(argc==3);struct nv_memory v;
        size_t len=read_input(argv[2]);assert(nv_memory_parse(data,len,&v));
        assert(nv_wire_memory(&m,&v,wire,sizeof wire,&n));
    }else if(!strcmp(argv[1],"pressure")){
        assert(argc==6);struct nv_pressure v;
        int proc=directory(argv[2]),psi=directory(argv[3]),net=directory(argv[4]),block=directory(argv[5]);
        assert(nv_capture_pressure(proc,psi,net,block,data,sizeof data,&v));
        assert(!close(proc)&&!close(psi)&&!close(net)&&!close(block));
        m.source_ms=v.source_ms;
        assert(nv_wire_pressure(&m,&v,NULL,wire,sizeof wire,&n));
    }else assert(false);
    assert(n&&fwrite(wire,1,n,stdout)==n&&putchar('\n')!=EOF);return 0;
}
