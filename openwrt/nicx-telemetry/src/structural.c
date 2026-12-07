#define _GNU_SOURCE
#include "structural.h"
#include "core.h"
#include "clock.h"
#include <json-c/json.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#ifdef NV_HOST_CRYPTO
#include <openssl/evp.h>
#else
#include <mbedtls/sha256.h>
#endif
static bool hash(const char *s,size_t n,unsigned char digest[32]){
#ifdef NV_HOST_CRYPTO
    unsigned len=0;
    return EVP_Digest(s,n,digest,&len,EVP_sha256(),NULL)==1&&len==32;
#else
    return mbedtls_sha256((const unsigned char *)s,n,digest,0)==0;
#endif
}
/* These builders only accept fixed local, validated fields. */
typedef struct json_object J;
static bool field(J *o,const char *key,J *v){
    if(!o||!v||json_object_object_add(o,key,v)<0){if(v)json_object_put(v);return false;}
    return true;
}
static bool add(J *a,J *v){
    if(!a||!v||json_object_array_add(a,v)<0){if(v)json_object_put(v);return false;}
    return true;
}
static bool publish(struct nv_spool *q,unsigned kind,J *payload,uint64_t rev,uint64_t now){
    static const char *const names[]={"cadence","timezone","capabilities","package_dependencies","sqm_config","inventory"};
    if(!q||q->poisoned||!payload||kind>=NV_STRUCT_KINDS||!rev||rev>NV_MAX_TIME||now>NV_WIRE_TIME_MAX)return false;
    size_t n;const char *s=json_object_to_json_string_length(payload,JSON_C_TO_STRING_PLAIN,&n);
    unsigned char digest[32];
    if(!s||n>11000||!hash(s,n,digest))return false;
    if(!nv_spool_structural_needed(q,kind,digest,now))return true;
    uint64_t seq;
    if(!nv_spool_reserve_event(q,18,&seq))return false;
    char text[12000];
    int len=snprintf(text,sizeof text,"{\"stream\":\"structural\",\"seq\":%" PRIu64 ",\"policy_revision\":%" PRIu64 ",\"source_ms\":%" PRIu64 ",\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"kind\":\"%s\",\"payload\":%s}}",seq,rev,now,names[kind],s);
    if(len<=0||(size_t)len>=sizeof text)return nv_spool_fail_event(q,18,seq,NV_FAILED);
    size_t cost=(size_t)len;
    for(int i=0;i<len;i++)if(text[i]==','||text[i]==':')cost++;
    if(cost>nv_stream(18)->max_bytes)return nv_spool_fail_event(q,18,seq,NV_FAILED);
    enum nv_spool_result r=nv_spool_put_structural(q,kind,digest,seq,rev,now,text,(size_t)len);
    return r==NV_SPOOL_STORED||(r==NV_SPOOL_FULL&&nv_spool_fail_event(q,18,seq,NV_FAILED));
}
bool nv_structural_cadence(struct nv_spool *q,const struct nv_runtime *r,uint64_t now){
    if(!r||!r->state.revision)return false;
    J *p=json_object_new_object(),*streams=json_object_new_object();
    bool ok=p&&streams&&field(p,"revision",json_object_new_uint64(r->state.revision));
    for(unsigned i=0;ok&&i<NV_PERIODIC_COUNT;i++){
        const struct nv_policy *v=&r->state.row[i].policy;
        if(!nv_validate(i+1,v)){ok=false;break;}
        if(!v->enabled)continue;
        J *row=json_object_new_object();
        uint32_t sample=v->mode==NV_COUNT?v->publish_s*1000/v->points:v->sample_s*1000;
        if(!row||!field(row,"publish_ms",json_object_new_uint64(v->publish_s*1000))||
           !field(row,"sample_ms",json_object_new_uint64(sample))||!field(row,"points",json_object_new_uint64(v->points))){
            if(row)json_object_put(row);
            ok=false;break;
        }
        ok=field(streams,nv_stream(i+1)->name,row);
    }
    if(ok){ok=field(p,"streams",streams);streams=NULL;}
    if(ok)ok=publish(q,NV_STRUCT_CADENCE,p,r->state.revision,now);
    if(streams)json_object_put(streams);
    if(p)json_object_put(p);
    return ok;
}
static const char *package(const struct nv_memory_reply *m,unsigned i){
    if(i>=m->roots.count)return NULL;
    const char *s=m->roots.row[i].package;
    return nv_mem_label(s,sizeof m->roots.row[i].package,true)?s:NULL;
}
static J *package_row(const struct nv_memory_reply *m,const struct nv_package_row *r){
    const char *name=package(m,r->root);
    if(!name||r->count>NV_GRAPH_RELATED||r->resolved>128||r->count>r->resolved||r->unresolved>8192)return NULL;
    J *row=json_object_new_object(),*a=json_object_new_array();
    bool ok=row&&a;
    for(unsigned i=0;ok&&i<r->count;i++){
        const char *s=package(m,r->related[i]);
        if(!s||!strcmp(s,name)){ok=false;break;}
        for(unsigned j=0;j<i;j++)if(!strcmp(s,package(m,r->related[j])))ok=false;
        if(ok)ok=add(a,json_object_new_string(s));
    }
    if(ok)ok=field(row,"package",json_object_new_string(name));
    if(ok){ok=field(row,"running_dependencies",a);a=NULL;}
    if(ok)ok=field(row,"resolved_package_count",json_object_new_uint64(r->resolved))&&
        field(row,"unresolved_references",json_object_new_uint64(r->unresolved))&&field(row,"limited",json_object_new_boolean(r->limited));
    if(a)json_object_put(a);
    if(!ok&&row){json_object_put(row);row=NULL;}
    return row;
}
bool nv_structural_packages(struct nv_spool *q,const struct nv_memory_reply *m,uint64_t revision){
    if(!m||m->roots.count>NV_SERVICE_ROOTS||m->graph.count>NV_GRAPH_ROOTS||
       m->graph.omitted>NV_SERVICE_ROOTS||m->graph.count+m->graph.omitted>NV_SERVICE_ROOTS)return false;
    if(!m->graph.available)return true; /* transient failure cannot replace known graph */
    J *p=json_object_new_object(),*a=json_object_new_array();
    bool ok=p&&a;
    unsigned omitted=m->graph.omitted;size_t bytes=0;
    for(unsigned i=0;ok&&i<m->graph.count;i++){
        J *row=package_row(m,&m->graph.row[i]);
        if(!row){ok=false;break;}
        size_t n;const char *s=json_object_to_json_string_length(row,JSON_C_TO_STRING_PLAIN,&n);
        if(!s){json_object_put(row);ok=false;break;}
        if(bytes+n+1>10500){json_object_put(row);omitted+=m->graph.count-i;break;}
        bytes+=n+1;ok=add(a,row);
    }
    if(ok){ok=field(p,"package_dependencies",a);a=NULL;}
    if(ok)ok=field(p,"package_dependency_omitted",json_object_new_uint64(omitted));
    if(ok)ok=publish(q,NV_STRUCT_PACKAGES,p,revision,m->memory.source_ms);
    if(a)json_object_put(a);
    if(p)json_object_put(p);
    return ok;
}

/* Optional fields have an explicit JSON null, not a fabricated zero. */
static bool nullable(J *o,const char *key,J *v,bool present){
    if(present)return field(o,key,v);
    if(v)json_object_put(v);
    return o&&json_object_object_add(o,key,NULL)==0;
}
bool nv_structural_metadata(struct nv_spool *q,const struct nv_metadata *m,uint64_t revision,uint64_t now){
    if(!q||!m||m->sqm_status>NV_SQM_OBSERVED||m->count>NV_SQM_QUEUES||m->count>m->total)return false;
    bool ok=true;
    if(m->zone[0]){
        J *z=json_object_new_object();
        ok=z&&field(z,"zone",json_object_new_string(m->zone))&&publish(q,NV_STRUCT_TIMEZONE,z,revision,now);
        if(z)json_object_put(z);
    }
    if(!ok)return false;
    static const char *const status[]={"unavailable","query_failed","observed"};
    J *p=json_object_new_object(),*data=NULL,*rows=NULL;
    ok=p&&field(p,"sqm_config_status",json_object_new_string(status[m->sqm_status]));
    bool observed=m->sqm_status==NV_SQM_OBSERVED;
    if(ok&&observed){
        data=json_object_new_object();rows=json_object_new_array();
        ok=data&&rows&&field(data,"queue_count",json_object_new_uint64(m->total))&&
            field(data,"reported_count",json_object_new_uint64(m->count));
        for(unsigned i=0;ok&&i<m->count;i++){
            const struct nv_sqm_queue *v=&m->queues[i];
            J *r=json_object_new_object();
            ok=r&&field(r,"section",json_object_new_string(v->section))&&
                nullable(r,"interface",v->interface[0]?json_object_new_string(v->interface):NULL,v->interface[0]!=0)&&
                nullable(r,"enabled",v->enabled>=0?json_object_new_boolean(v->enabled):NULL,v->enabled>=0)&&
                nullable(r,"ingress_kbps",v->ingress_kbps>=0?json_object_new_int64(v->ingress_kbps):NULL,v->ingress_kbps>=0)&&
                nullable(r,"egress_kbps",v->egress_kbps>=0?json_object_new_int64(v->egress_kbps):NULL,v->egress_kbps>=0)&&
                nullable(r,"qdisc",v->qdisc[0]?json_object_new_string(v->qdisc):NULL,v->qdisc[0]!=0)&&
                nullable(r,"script",v->script[0]?json_object_new_string(v->script):NULL,v->script[0]!=0);
            if(ok){ok=add(rows,r);r=NULL;}
            if(r)json_object_put(r);
        }
        if(ok){ok=field(data,"queues",rows);rows=NULL;}
    }
    if(ok){ok=nullable(p,"sqm_config",data,observed);data=NULL;}
    if(ok)ok=publish(q,NV_STRUCT_SQM,p,revision,now);
    if(rows)json_object_put(rows);
    if(data)json_object_put(data);
    if(p)json_object_put(p);
    return ok;
}

bool nv_structural_inventory(struct nv_spool *q,const struct nv_inventory *i,const struct nv_capabilities *c,uint64_t rev,uint64_t now){
    if(!q||!i||!c)return false;
    static const char *const names[]={"PROC_PAGE_MONITOR","PSI","MEMCG","SLUB_DEBUG","CPU_FREQ_STAT","TASKSTATS","TASK_DELAY_ACCT","SCHEDSTATS","MEM_ALLOC_PROFILING","IRQ_TIME_ACCOUNTING","NET_FLOW_LIMIT"};
    static const char *const states[]={"unknown","active","inactive","interface_exposed","interface_unavailable","permission_unavailable","not_compiled","temporarily_unavailable"};
    static const char *const caps[]={"pss","psi","slab","allocation_profiling","task_delay","scheduler_stats","service_memory"};
    static const unsigned index[]={0,1,3,8,6,7,2};
    const char *const keys[]={"agent_version","model","kernel","version","revision","target","description","source_commit","build_id","radio_profile"};
    const char *const values[]={i->agent_version,i->model,i->kernel,i->version,i->revision,i->target,i->description,i->source_commit,i->build_id,i->radio_profile};
    const size_t sizes[]={sizeof i->agent_version,sizeof i->model,sizeof i->kernel,sizeof i->version,sizeof i->revision,sizeof i->target,sizeof i->description,sizeof i->source_commit,sizeof i->build_id,sizeof i->radio_profile};
    J *p=json_object_new_object(),*f=json_object_new_object();bool ok=p&&f;
    for(size_t k=0;ok&&k<10;k++){
        size_t n=strnlen(values[k],sizes[k]);if(n==sizes[k]){ok=false;break;}
        if(k>=7&&!n)continue;
        ok=field(p,keys[k],json_object_new_string(values[k]));
    }
    for(unsigned k=0;ok&&k<NV_KERNEL_FLAGS;k++){
        char value=i->flags[k];if(!value)continue;
        if(!strchr("ymn",value)){ok=false;break;}
        char text[]={value,0};ok=field(f,names[k],json_object_new_string(text));
    }
    if(ok){ok=field(p,"kernel_config",f);f=NULL;}
    if(ok)ok=publish(q,NV_STRUCT_INVENTORY,p,rev,now);
    if(f)json_object_put(f);
    if(p)json_object_put(p);
    if(!ok)return false;
    p=json_object_new_object();f=json_object_new_object();ok=p&&f;
    for(unsigned k=0;ok&&k<NV_CAPABILITIES;k++){
        unsigned state=(unsigned)c->state[k];if(state>=sizeof states/sizeof *states){ok=false;break;}
        char compiled[]={i->flags[index[k]],0};
        J *row=json_object_new_object();
        ok=row&&field(row,"compiled",json_object_new_string(compiled[0]?compiled:"unknown"))&&field(row,"state",json_object_new_string(states[state]));
        if(ok){ok=field(f,caps[k],row);row=NULL;}
        if(row)json_object_put(row);
    }
    if(ok){ok=field(p,"kernel_capabilities",f);f=NULL;}
    if(ok)ok=publish(q,NV_STRUCT_CAPABILITIES,p,rev,now);
    if(f)json_object_put(f);
    if(p)json_object_put(p);
    return ok;
}
