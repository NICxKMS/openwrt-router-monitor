#include "governor.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>

static void step(struct nv_governor *g,struct nv_pressure_input *in){
    in->source_ms+=10000;assert(nv_governor_update(g,true,in));
}
int main(void){
    struct nv_governor g={0};
    struct nv_pressure_input in={.cpu_known=true,.memory_known=true,.queue_known=true,
        .cpu=25,.available=49,.total=1000,.queued=0,.limit=1000};
    step(&g,&in);step(&g,&in);assert(!g.active);
    assert(!nv_governor_update(&g,true,&in)&&g.high==2);
    step(&g,&in);assert(g.active&&g.reason==NV_PRESSURE_MEMORY);
    in.available=200;in.queue_known=false;
    for(int i=0;i<8;i++)step(&g,&in);
    assert(g.active&&!g.healthy);
    in.queue_known=true;
    for(int i=0;i<5;i++)step(&g,&in);
    assert(g.active&&g.healthy==5);
    in.cpu=NAN;step(&g,&in);assert(g.active&&!g.healthy);
    in.cpu=25;
    for(int i=0;i<6;i++)step(&g,&in);
    assert(!g.active&&g.reason==NV_PRESSURE_NONE);
    in.cpu=90;for(int i=0;i<3;i++)step(&g,&in);
    assert(g.active&&g.reason==NV_PRESSURE_CPU);
    in.cpu=25;in.queued=801;for(int i=0;i<3;i++)step(&g,&in);
    assert(g.active&&g.reason==NV_PRESSURE_BUFFER);
    in.queued=800;in.available=50;step(&g,&in);assert(g.active&&!g.high);
    in.available=100;in.queued=500;step(&g,&in);assert(g.active&&!g.healthy);
    assert(nv_governor_update(&g,false,&in)&&!g.active&&!g.seen);
    in.available=1001;in.cpu_known=false;in.queued=0;
    for(int i=0;i<6;i++)step(&g,&in);
    assert(!g.active&&!g.high&&!g.healthy);
    // PSI data may be unsupported, but once observed, missing/invalid
    // PSI cannot be mistaken for healthy recovery.
    g=(struct nv_governor){0};
    in=(struct nv_pressure_input){.cpu_known=true,.memory_known=true,.queue_known=true,.psi_known=true,.cpu=25,.available=200,.total=1000,.limit=1000,.psi_full_avg10=5};
    step(&g,&in);step(&g,&in);assert(!g.active);step(&g,&in);assert(g.active&&!g.emergency&&g.reason==NV_PRESSURE_PSI);
    in.psi_full_avg10=20;step(&g,&in);assert(g.active&&g.emergency&&g.reason==NV_PRESSURE_PSI);
    in.psi_known=false;
    for(unsigned i=0;i<8;i++)step(&g,&in);
    assert(g.emergency&&!g.healthy);
    in.psi_known=true;in.psi_full_avg10=1;step(&g,&in);assert(!g.healthy);
    in.psi_full_avg10=0;
    for(unsigned i=0;i<5;i++)step(&g,&in);
    assert(g.emergency&&g.healthy==5);
    step(&g,&in);assert(!g.active&&!g.emergency);
    in.available=20;step(&g,&in);assert(!g.active);
    in.available=19;step(&g,&in);assert(g.emergency&&g.reason==NV_PRESSURE_MEMORY);
    assert(nv_governor_update(&g,false,&in)&&!g.emergency&&!g.psi_seen);
    puts("PASS native pressure governor: exact hysteresis, fresh observations, missing data, boundaries and opt-out");
    return 0;
}
