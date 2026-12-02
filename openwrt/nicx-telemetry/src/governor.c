#include "governor.h"
#include <math.h>

const char *nv_pressure_reason_name(enum nv_pressure_reason reason){
    switch(reason){case NV_PRESSURE_MEMORY:return "memory";case NV_PRESSURE_CPU:return "cpu";case NV_PRESSURE_BUFFER:return "buffer";case NV_PRESSURE_PSI:return "psi";default:return "none";}
}

bool nv_governor_update(struct nv_governor *g,bool enabled,const struct nv_pressure_input *in){
    if(!g||!in)return false;
    if(!enabled){*g=(struct nv_governor){0};return true;}
    if(g->seen&&in->source_ms<=g->last_ms)return false;
    g->seen=true;g->last_ms=in->source_ms;
    bool cpu=in->cpu_known&&isfinite(in->cpu)&&in->cpu>=0&&in->cpu<=100;
    bool mem=in->memory_known&&in->total>0&&in->available<=in->total;
    bool queue=in->queue_known&&in->limit>0;
    bool psi=in->psi_known&&isfinite(in->psi_full_avg10)&&in->psi_full_avg10>=0&&in->psi_full_avg10<=100;
    if(psi)g->psi_seen=true;
    if((mem&&(double)in->available/(double)in->total<0.02)||(psi&&in->psi_full_avg10>=20)){
        g->active=true;g->emergency=true;g->high=3;g->healthy=0;
        g->reason=mem&&(double)in->available/(double)in->total<0.02?NV_PRESSURE_MEMORY:NV_PRESSURE_PSI;
        return true;
    }
    enum nv_pressure_reason high=NV_PRESSURE_NONE;
    if(mem&&(double)in->available/(double)in->total<0.05)high=NV_PRESSURE_MEMORY;
    else if(psi&&in->psi_full_avg10>=5)high=NV_PRESSURE_PSI;
    else if(cpu&&in->cpu>=90)high=NV_PRESSURE_CPU;
    else if(queue&&(double)in->queued/(double)in->limit>0.8)high=NV_PRESSURE_BUFFER;
    bool healthy=cpu&&in->cpu<70&&mem&&(double)in->available/(double)in->total>0.1&&
        queue&&(double)in->queued/(double)in->limit<0.5&&(!g->psi_seen||(psi&&in->psi_full_avg10<1));
    if(high!=NV_PRESSURE_NONE){
        g->healthy=0;if(g->high<3)g->high++;
        if(g->high>=3){g->active=true;if(!g->emergency)g->reason=high;}
    }else if(healthy){
        g->high=0;if(g->healthy<6)g->healthy++;
        if(g->healthy>=6){g->active=false;g->emergency=false;g->reason=NV_PRESSURE_NONE;}
    }else{g->high=0;g->healthy=0;}
    return true;
}
