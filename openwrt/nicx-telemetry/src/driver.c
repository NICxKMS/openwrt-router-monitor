#define _GNU_SOURCE
#include "driver.h"
#include "structural.h"
#include <string.h>
#include <stdio.h>

bool nv_driver_policies_supported(const struct nv_policy p[NV_PERIODIC_COUNT]){
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)
        if(!nv_validate(i+1,&p[i])||(p[i].enabled&&!(NV_CORE_MASK&(1u<<i))))return false;
    return true;
}
static bool sane_source(const struct nv_job *job,uint64_t source){
    uint64_t now;
    return nv_boot_ms(&now)&&source>=job->slot&&source<=now;
}
static struct nv_meta meta(struct nv_driver *d,const struct nv_job *job,uint64_t source,struct nv_clock *clock){
    bool have=nv_clock_at(d->src.clock_proof,d->r->boot,source,clock);
    return (struct nv_meta){job->seq,job->revision,source,have?clock:NULL};
}
static enum nv_start_result publish(struct nv_driver *d,const struct nv_job *job,uint64_t source,uint32_t period,size_t len){
    if(!sane_source(job,source)||!period||!len)return NV_START_FAILED;
    uint64_t span=(uint64_t)period*1000,due=(source/span+1)*span;
    // A late completion for a retired revision is immediately eligible.
    if(job->revision!=d->r->state.revision)due=source;
    if(due>NV_WIRE_TIME_MAX)return NV_START_FAILED;
    enum nv_spool_result r=nv_spool_put(d->q,job->code,job->seq,job->revision,source,due,d->wire,len);
    if(r==NV_SPOOL_STORED)return NV_START_PUBLISHED;
    if(r==NV_SPOOL_FULL)return NV_START_FAILED;
    // Uncertain local write failure must not be misreported as a
    // confirmed lost observation. Stop and recover from journals.
    return NV_START_FATAL;
}
static void reset_baseline(struct nv_driver *d,unsigned code){
    if(code==1){d->have_cpu=false;d->cpu_valid=false;}
    if(code==3){d->have_traffic=false;d->have_clock=false;}
    if(code==4)d->have_pressure=false;
    if(code==7)d->have_wifi=false;
    if(code==10)d->have_tasks=false;
    if(code==11)d->have_cgroups=false;
    if(code==15)d->have_hardware=false;
}
static void child_done(void *arg,const struct nv_job *job,bool ok,const void *data,size_t len){
    struct nv_driver *d=arg;
    if(!d->loop.running)return;
    enum nv_start_result result=NV_START_FAILED;uint64_t source=0;size_t n=0;
    struct nv_clock proof;
    if(ok&&job->code==3&&len==sizeof(struct nv_links)){
        struct nv_links links;memcpy(&links,data,sizeof links);source=links.source_ms;
        struct nv_traffic measured;
        if(sane_source(job,source)&&nv_traffic_measure(d->have_traffic?&d->traffic:NULL,&links,&measured)){
            struct nv_meta m=meta(d,job,source,&proof);
            ok=nv_wire_traffic(&m,&links,&measured,d->have_clock?&d->traffic_clock:NULL,d->wire,sizeof d->wire,&n);
            d->traffic=links;d->have_traffic=true;d->have_clock=m.clock!=NULL;
            if(d->have_clock)d->traffic_clock=proof;
            if(ok)result=publish(d,job,source,d->traffic_publish,n);
        }else ok=false;
    }else if(ok&&job->code==4&&len==sizeof(struct nv_pressure)){
        struct nv_pressure pressure;memcpy(&pressure,data,sizeof pressure);source=pressure.source_ms;
        if(sane_source(job,source)){
            struct nv_meta m=meta(d,job,source,&proof);
            ok=nv_wire_pressure(&m,&pressure,d->have_pressure?&d->pressure:NULL,d->wire,sizeof d->wire,&n);
            d->pressure=pressure;d->have_pressure=true;
            if(ok)result=publish(d,job,source,d->slow_publish,n);
        }else ok=false;
    }else if(ok&&job->code==6&&len==sizeof(struct nv_connectivity)){
        const struct nv_connectivity *c=data;source=c->source_ms;
        if(sane_source(job,source)){
            struct nv_meta md=meta(d,job,source,&proof);
            ok=nv_wire_connectivity(&md,c,d->wire,sizeof d->wire,&n);
            if(ok)result=publish(d,job,source,d->slow_publish,n);
        }else ok=false;
    }else if(ok&&job->code==7&&len==sizeof(struct nv_wifi)){
        const struct nv_wifi *w=data;source=w->source_ms;
        if(sane_source(job,source)){
            struct nv_meta md=meta(d,job,source,&proof);
            ok=nv_wire_wifi(&md,w,d->have_wifi?&d->wifi:NULL,d->wire,sizeof d->wire,&n);
            if(ok){d->wifi=*w;d->have_wifi=w->available;result=publish(d,job,source,d->slow_publish,n);}
        }else ok=false;
    }else if(ok&&(job->code==8||job->code==9)&&len==sizeof(struct nv_qdiscs)){
        const struct nv_qdiscs *q=data;source=q->source_ms;
        if(sane_source(job,source)){
            struct nv_meta md=meta(d,job,source,&proof);
            ok=nv_wire_qdiscs(job->code,&md,q,d->wire,sizeof d->wire,&n);
            if(ok)result=publish(d,job,source,d->slow_publish,n);
        }else ok=false;
    }else if(ok&&job->code==10&&len==sizeof(struct nv_tasks)){
        const struct nv_tasks *tasks=data;source=tasks->source_ms;
        if(sane_source(job,source)){
            struct nv_meta m=meta(d,job,source,&proof);
            ok=nv_wire_tasks(&m,tasks,d->have_tasks?&d->tasks:NULL,d->wire,sizeof d->wire,&n);
            if(ok){d->tasks=*tasks;d->have_tasks=tasks->valid;result=publish(d,job,source,d->slow_publish,n);}
        }else ok=false;
    }else if(ok&&job->code==11&&len==sizeof(struct nv_memory_reply)){
        const struct nv_memory_reply *m=data;source=m->memory.source_ms;
        if(sane_source(job,source)){
            struct nv_meta md=meta(d,job,source,&proof);
            ok=nv_wire_task_memory_cgroups(&md,m,d->have_cgroups?&d->cgroups:NULL,d->wire,sizeof d->wire,&n);
            if(ok){
                result=publish(d,job,source,d->slow_publish,n);
                if(result==NV_START_PUBLISHED){d->cgroups=m->cgroups;d->have_cgroups=m->cgroups.attempted;}
                if(result==NV_START_PUBLISHED&&job->revision==d->r->state.revision&&
                   !nv_structural_packages(d->q,m,job->revision))result=NV_START_FATAL;
            }
        }else ok=false;
    }else if(ok&&job->code==13&&len==sizeof(struct nv_routing)){
        const struct nv_routing *r=data;source=r->completed_ms?r->completed_ms:r->link_ms;
        if(sane_source(job,source)){
            struct nv_meta md=meta(d,job,source,&proof);
            ok=nv_wire_routing(&md,r,d->wire,sizeof d->wire,&n);
            if(ok)result=publish(d,job,source,d->slow_publish,n);
        }else ok=false;
    }else if(ok&&job->code==14&&len==sizeof(struct nv_services)){
        const struct nv_services *s=data;source=s->completed_ms?s->completed_ms:s->source_ms;
        if(sane_source(job,source)){
            struct nv_meta md=meta(d,job,source,&proof);
            ok=nv_wire_services(&md,s,d->wire,sizeof d->wire,&n);
            if(ok)result=publish(d,job,source,d->slow_publish,n);
        }else ok=false;
    }else if(ok&&job->code==15&&len==sizeof(struct nv_hardware)){
        const struct nv_hardware *h=data;source=h->completed_ms?h->completed_ms:h->source_ms;
        if(sane_source(job,source)){
            struct nv_meta md=meta(d,job,source,&proof);
            ok=nv_wire_hardware(&md,h,d->have_hardware?&d->hardware:NULL,d->wire,sizeof d->wire,&n);
            if(ok){d->hardware=*h;d->have_hardware=h->irq.available;result=publish(d,job,source,d->slow_publish,n);}
        }else ok=false;
    }else ok=false;
    if(!ok)reset_baseline(d,job->code);
    if(result==NV_START_FATAL){d->loop.failed=true;nv_loop_stop(&d->loop);return;}
    if(!nv_loop_complete(&d->loop,job,result==NV_START_PUBLISHED)){
        d->loop.failed=true;nv_loop_stop(&d->loop);
    }
}
static enum nv_start_result start(void *arg,const struct nv_job *job){
    struct nv_driver *d=arg;struct nv_clock proof;
    uint32_t period=d->r->state.row[job->code-1].policy.publish_s;
    uint64_t source=0;size_t len=0;bool valid=false,ok=false;
    switch(job->code){
      case 1:{
        struct nv_cpu_capture c;struct nv_cpu_measurement m;
        if(!nv_capture_cpu(d->src.proc,d->scratch,sizeof d->scratch,&c))break;
        source=c.source_ms;struct nv_meta md=meta(d,job,source,&proof);
        bool measured=c.stat_valid&&nv_cpu_measure(d->have_cpu?&d->cpu:NULL,&c.stat,&m);
        ok=nv_wire_cpu(&md,measured?&c.stat:NULL,measured?&m:NULL,c.load_valid,c.load1,d->wire,sizeof d->wire,&len);
        d->have_cpu=c.stat_valid;if(c.stat_valid)d->cpu=c.stat;
        d->cpu_valid=measured&&m.aggregate.valid;
        if(d->cpu_valid){d->cpu_busy=m.aggregate.busy;d->cpu_ms=source;}
        break;
      }
      case 2:{
        struct nv_memory m;
        if(!nv_capture_memory(d->src.proc,d->scratch,sizeof d->scratch,&source,&m,&valid))break;
        struct nv_meta md=meta(d,job,source,&proof);
        ok=nv_wire_memory(&md,valid?&m:NULL,d->wire,sizeof d->wire,&len);
        // Only count a distinct observation. CPU evidence older than two
        // effective sample periods is unknown, not healthy.
        const struct nv_policy *cp=&d->r->state.row[0].policy;
        uint64_t period_ms=cp->mode==NV_COUNT?((uint64_t)cp->publish_s*1000+cp->points-1)/cp->points:(uint64_t)cp->sample_s*1000;
        uint64_t freshness=period_ms*2;
        struct nv_pressure_input in={.source_ms=source,
            .cpu_known=d->cpu_valid&&d->r->state.row[0].policy.enabled&&source>=d->cpu_ms&&source-d->cpu_ms<=freshness,
            .cpu=d->cpu_busy,
            .memory_known=valid&&m.present[NV_MEM_TOTAL]&&m.present[NV_MEM_AVAILABLE],
            .available=valid?m.value[NV_MEM_AVAILABLE]:0,.total=valid?m.value[NV_MEM_TOTAL]:0,
            .queue_known=!d->q->poisoned,.queued=nv_spool_allocated(d->q),.limit=NV_SPOOL_BYTES};
        (void)nv_governor_update(&d->governor,d->src.adaptive_sampling,&in);
        break;
      }
      case 3:{
        char *args[]={(char *)d->src.helper,"traffic",(char *)d->src.ubus_socket,(char *)d->src.net_class,NULL};
        d->traffic_publish=period;
        if(nv_child_start(&d->traffic_child,d->src.helper,args,job,sizeof(struct nv_links),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 4:{
        char *args[]={(char *)d->src.helper,"pressure",NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_pressure),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 5:{
        double temp;
        if(!nv_capture_temperature(d->src.zone,&source,&temp,&valid))break;
        struct nv_meta md=meta(d,job,source,&proof);
        ok=nv_wire_temperature(&md,valid,temp,d->wire,sizeof d->wire,&len);break;
      }
      case 6:{
        if(!d->src.proc_path||d->src.proc_path[0]!='/'||!nv_probe_config_valid(&d->src.probes))break;
        char path[256];int n=snprintf(path,sizeof path,"%s/net",d->src.proc_path);
        if(n<0||(size_t)n>=sizeof path)break;
        char *args[]={(char *)d->src.helper,"connectivity",d->src.probes.enabled?"1":"0",
            d->src.probes.ipv4,d->src.probes.ipv6,path,"/etc/resolv.conf",NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_connectivity),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 7:{
        if(!d->src.credentials||d->src.credentials[0]!='/')break;
        char *args[]={(char *)d->src.helper,"wifi",(char *)d->src.credentials,NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_wifi),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 8:
      case 9:{
        char *args[]={(char *)d->src.helper,"qdiscs",NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_qdiscs),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 10:{
        if(!d->src.proc_path||d->src.proc_path[0]!='/')break;
        char *args[]={(char *)d->src.helper,"process-cpu",(char *)d->src.proc_path,NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_tasks),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 11:{
        if(!d->src.proc_path||d->src.proc_path[0]!='/')break;
        char *args[]={(char *)d->src.helper,"process-memory",(char *)d->src.proc_path,
            d->governor.active?"rss":"pss",(char *)d->src.ubus_socket,"/lib/apk/db/installed",NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_memory_reply),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 12:{
        struct nv_conntrack ct;
        if(!nv_capture_conntrack(d->src.netfilter,d->src.offload,&source,&ct))break;
        struct nv_meta md=meta(d,job,source,&proof);
        ok=nv_wire_conntrack(&md,&ct,d->wire,sizeof d->wire,&len);break;
      }
      case 13:{
        if(!d->src.proc_path||d->src.proc_path[0]!='/')break;
        char path[256];int n=snprintf(path,sizeof path,"%s/net",d->src.proc_path);
        if(n<0||(size_t)n>=sizeof path)break;
        char *args[]={(char *)d->src.helper,"routing",(char *)d->src.ubus_socket,path,(char *)d->src.net_class,(char *)(d->src.clock_proof?d->src.clock_proof:""),d->r->boot,NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_routing),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 14:{
        char port[16];int n=snprintf(port,sizeof port,"%u",d->src.adguard_port);
        if(n<0||(size_t)n>=sizeof port)break;
        char *args[]={(char *)d->src.helper,"services",(char *)d->src.ubus_socket,"/etc/init.d",
            d->src.adguard_enabled?"1":"0",port,(char *)(d->src.credentials?d->src.credentials:""),NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_services),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 15:{
        if(!d->src.proc_path||d->src.proc_path[0]!='/')break;
        char *args[]={(char *)d->src.helper,"hardware",(char *)d->src.proc_path,(char *)d->src.net_class,"/sys/devices/system/cpu/cpufreq",(char *)(d->src.credentials?d->src.credentials:""),NULL};
        d->slow_publish=period;
        if(nv_child_start(&d->slow_child,d->src.helper,args,job,sizeof(struct nv_hardware),child_done,d))return NV_START_ASYNC;
        break;
      }
      case 16:{
        struct nv_filesystems fs;
        if(!nv_capture_filesystems(d->src.overlay,d->src.tmp,&source,&fs))break;
        struct nv_meta md=meta(d,job,source,&proof);
        ok=nv_wire_filesystems(&md,&fs,d->wire,sizeof d->wire,&len);break;
      }
      case 17:{
        struct nv_health health;
        if(!nv_boot_ms(&source)||!nv_health_snapshot(d->r,d->q,d->governor.active,&health))break;
        struct nv_meta md=meta(d,job,source,&proof);
        health.reader=d->reader;
        ok=nv_wire_health(&md,&health,d->session,d->wire,sizeof d->wire,&len);break;
      }
      default:return NV_START_FATAL;
    }
    if(!ok){reset_baseline(d,job->code);return NV_START_FAILED;}
    return publish(d,job,source,period,len);
}
static bool cancel(void *arg,const struct nv_job *job){
    struct nv_driver *d=arg;
    return nv_child_cancel(job->code==3?&d->traffic_child:&d->slow_child,job);
}
bool nv_driver_seal(struct nv_driver *d,bool heartbeat,unsigned limit){
    if(!d||!d->q||!d->r||d->q->poisoned||!limit||limit>128)return false;
    uint64_t now;if(!nv_boot_ms(&now))return false;
    if(!nv_spool_release_retired(d->q,nv_runtime_pending(d->r),d->r->state.revision,now))return false;
    if(!d->q->state.pending){
        char id[37];if(!nv_random_uuid(id))return false;
        enum nv_spool_result result=nv_spool_seal(d->q,id,now,heartbeat,limit);
        if(result==NV_SPOOL_ERROR)return false;
    }
    uint32_t pending=nv_runtime_pending(d->r);
    // Never acknowledge a publication while a due item of that stream
    // is still unpinned. Retain generation through partial batches.
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)if(pending&(1u<<i)){
        bool remains=false;
        for(size_t j=0;j<d->q->state.count;j++){
            const struct nv_spool_item *a=&d->q->state.item[j];
            if(a->code==i+1&&!a->pinned&&(a->due<=now||a->revision<d->r->state.revision)){remains=true;break;}
        }
        if(!remains&&!nv_runtime_sealed(d->r,i+1,d->r->state.row[i].publication))return false;
    }
    return true;
}
static bool publish_due(void *arg,uint32_t pending){(void)pending;return nv_driver_seal(arg,false,128);}
static bool external_slow_busy(void *arg){return ((struct nv_driver *)arg)->external_slow_busy;}
static bool pressure_active(void *arg){return ((struct nv_driver *)arg)->governor.active;}
bool nv_driver_init(struct nv_driver *d,struct nv_runtime *r,struct nv_spool *q,const struct nv_driver_sources *src){
    if(!d||!r||!q||!src||!src->helper||src->helper[0]!='/'||!src->ubus_socket||!src->net_class)return false;
    struct nv_policy p[NV_PERIODIC_COUNT];
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)p[i]=r->state.row[i].policy;
    struct nv_health health;
    if(!nv_driver_policies_supported(p)||!nv_health_snapshot(r,q,false,&health))return false;
    memset(d,0,sizeof *d);d->r=r;d->q=q;d->src=*src;
    nv_child_init(&d->traffic_child);nv_child_init(&d->slow_child);
    if(!nv_random_uuid(d->session))return false;
    struct nv_loop_ops ops={.start=start,.cancel=cancel,.publish=publish_due,.pressure=pressure_active,.slow_busy=external_slow_busy};
    return nv_loop_init(&d->loop,r,&ops,d,5000,1000);
}
bool nv_driver_reload(struct nv_driver *d,const struct nv_policy p[NV_PERIODIC_COUNT],struct nv_offload offload){
    if(!d||!p||!nv_driver_policies_supported(p)||offload.software<NV_UNKNOWN||offload.software>NV_ON||
       offload.hardware<NV_UNKNOWN||offload.hardware>NV_ON)return false;
    if(!nv_loop_reload(&d->loop,p))return false;
    d->src.offload=offload;return true;
}
bool nv_driver_destroy(struct nv_driver *d){
    if(!d||d->external_slow_busy||nv_child_busy(&d->traffic_child)||nv_child_busy(&d->slow_child))return false;
    nv_loop_destroy(&d->loop);return true;
}
