#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

static struct nv_tasks a,b;
static void parse(uint32_t pid,const char *name,uint64_t ticks,uint64_t birth,struct nv_task *out){
    char buf[256];
    int n=snprintf(buf,sizeof buf,"%u (%s) S 1 2 3 4 5 6 7 8 9 10 %" PRIu64 " 0 0 0 0 0 0 0 %" PRIu64 " 0\n",pid,name,ticks,birth);
    assert(n>0&&(size_t)n<sizeof buf&&nv_task_parse(buf,(size_t)n,pid,out));
}
static void emit(const struct nv_tasks *now,const struct nv_tasks *old){
    char text[4097];size_t len;
    struct nv_meta meta={.seq=1,.revision=1,.source_ms=now->source_ms};
    assert(nv_wire_tasks(&meta,now,old,text,sizeof text,&len));
    assert(fwrite(text,1,len,stdout)==len&&putchar('\n')!=EOF);
}
int main(void){
    a.valid=b.valid=true;a.source_ms=1000;b.source_ms=2000;
    a.total=UINT64_C(9007199254740993);b.total=a.total+100;
    a.count=b.count=12;b.limited=true;
    for(uint32_t i=0;i<12;i++){
        parse(i+1,"worker",a.total,7,&a.row[i]);
        parse(i+1,i==11?"evil ) task":"worker",a.total+i,7,&b.row[i]);
    }
    b.row[9].start++;b.row[10].ticks=0;
    assert(!strcmp(b.row[11].name,"task"));
    struct nv_task row;
    parse(1,"192.0.2.1",1,1,&row);assert(!strcmp(row.name,"task"));
    parse(1,"sb_secret_test",1,1,&row);assert(!strcmp(row.name,"task"));
    parse(1,"kworker/0:1",1,1,&row);assert(!strcmp(row.name,"task"));
    const char invalid[]="1 (bad) S 0 0 0";
    assert(!nv_task_parse(invalid,sizeof invalid-1,1,&row));
    struct nv_task_cpu m;
    assert(nv_tasks_measure(NULL,&b,&m)&&m.status==NV_TASK_BASELINE&&m.scanned==12);emit(&b,NULL);
    assert(nv_tasks_measure(&a,&b,&m)&&m.status==NV_TASK_OBSERVED&&m.matched==10&&m.active==9&&m.reported==8&&m.top[0].pid==12&&m.top[0].pct==11&&m.limited);emit(&b,&a);
    b=a;b.source_ms=2000;b.total+=100;
    assert(nv_tasks_measure(&a,&b,&m)&&m.status==NV_TASK_OBSERVED&&m.matched==12&&m.active==0);emit(&b,&a);
    for(size_t i=0;i<b.count;i++)b.row[i].start++;
    assert(nv_tasks_measure(&a,&b,&m)&&m.status==NV_TASK_NO_COMPARABLE);emit(&b,&a);
    b.total=a.total-1;assert(nv_tasks_measure(&a,&b,&m)&&m.status==NV_TASK_BASELINE);emit(&b,&a);
    b.count=513;assert(!nv_tasks_measure(&a,&b,&m));
    return 0;
}
