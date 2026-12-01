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
