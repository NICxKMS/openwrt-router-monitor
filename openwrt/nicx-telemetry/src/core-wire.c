#define _GNU_SOURCE
#include "core-wire.h"
#include "schedule.h"
#include <json-c/json.h>
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

/* Fixed, bounded schema. json-c owns serialization/escaping; every
 * allocation and insertion is checked. No arbitrary detail objects. */
struct builder {bool ok;};
typedef struct json_object J;
static J *object(struct builder *b){J *o=json_object_new_object();if(!o)b->ok=false;return o;}
static J *array(struct builder *b){J *o=json_object_new_array();if(!o)b->ok=false;return o;}
static void field(struct builder *b,J *o,const char *key,J *v,bool required){
    if(!b->ok||!o||(required&&!v)||json_object_object_add(o,key,v)<0){
        if(v)json_object_put(v);
        b->ok=false;
    }
}
static void append(struct builder *b,J *o,J *v){
    if(!b->ok||!o||!v||json_object_array_add(o,v)<0){
        if(v)json_object_put(v);
        b->ok=false;
    }
}
static void str(struct builder *b,J *o,const char *k,const char *v){
    field(b,o,k,v?json_object_new_string(v):NULL,v!=NULL);
}
static void integer(struct builder *b,J *o,const char *k,bool present,uint64_t v){
    if(present&&v>NV_JSON_INT_MAX){b->ok=false;return;}
    field(b,o,k,present?json_object_new_uint64(v):NULL,present);
}
static void counter(struct builder *b,J *o,const char *k,bool present,uint64_t v){
    if(!present){str(b,o,k,NULL);return;}
    char text[21];int n=snprintf(text,sizeof text,"%" PRIu64,v);
    if(n<1||(size_t)n>=sizeof text){b->ok=false;return;}
    str(b,o,k,text);
}
// Fixed decimal, not exponent notation: JSONB spacing size is bounded
// by the spaced serialization. Integer formatting is locale independent.
static J *number(struct builder *b,double v){
    if(!isfinite(v)||v< -200.0||v>(double)NV_JSON_INT_MAX){b->ok=false;return NULL;}
    bool neg=v<0;double magnitude=neg?-v:v;
    uint64_t rounded=(uint64_t)floor(magnitude*1000.0+0.5);
    char text[40];
    int n=snprintf(text,sizeof text,"%s%" PRIu64 ".%03" PRIu64,
        neg&&rounded?"-":"",rounded/1000,rounded%1000);
    if(n<1||(size_t)n>=sizeof text){b->ok=false;return NULL;}
    J *j=json_object_new_double_s(v,text);if(!j)b->ok=false;return j;
}
static void num(struct builder *b,J *o,const char *k,bool present,double v){
    field(b,o,k,present?number(b,v):NULL,present);
}
static bool clock_ok(const struct nv_clock *c,uint64_t source){
    if(!c||c->source_ms!=source||strnlen(c->epoch,sizeof c->epoch)!=36||!nv_uuid(c->epoch)||c->sync_ms>source||
       source-c->sync_ms>1800000||c->wall_s<=1735689600||c->wall_s>253402300799ULL||
       strnlen(c->observed_at,sizeof c->observed_at)!=20)return false;
    time_t seconds=(time_t)c->wall_s;struct tm utc;char iso[21];
    return seconds>=0&&(uint64_t)seconds==c->wall_s&&gmtime_r(&seconds,&utc)&&
        strftime(iso,sizeof iso,"%Y-%m-%dT%H:%M:%SZ",&utc)==20&&!strcmp(iso,c->observed_at);
}
static bool meta_ok(const struct nv_meta *m){
    return m&&m->seq<=NV_JSON_INT_MAX&&m->revision&&m->revision<=NV_JSON_INT_MAX&&m->source_ms<=NV_SOURCE_TIME_MAX;
}
static J *base(struct builder *b,unsigned code,const struct nv_meta *m,
    bool interval,uint64_t start,const char *status,bool wall){
    if(!meta_ok(m)||(interval&&start>=m->source_ms)){b->ok=false;return NULL;}
    J *o=object(b);
    str(b,o,"stream",nv_stream(code)->name);
    integer(b,o,"seq",true,m->seq);integer(b,o,"policy_revision",true,m->revision);
    integer(b,o,"source_ms",true,m->source_ms);integer(b,o,"interval_start_ms",interval,start);
    str(b,o,"observed_at",wall&&clock_ok(m->clock,m->source_ms)?m->clock->observed_at:NULL);
    str(b,o,"status",status);return o;
}
enum wire_result { WIRE_ERROR, WIRE_OK, WIRE_SIZE };
static enum wire_result finish(struct builder *b,J *o,unsigned code,char *out,size_t capacity,size_t *len){
    enum wire_result result=WIRE_ERROR;
    if(b->ok&&o&&out&&len){
        size_t n;
        const char *s=json_object_to_json_string_length(o,JSON_C_TO_STRING_SPACED,&n);
        if(s&&n<=nv_stream(code)->max_bytes){
            s=json_object_to_json_string_length(o,JSON_C_TO_STRING_PLAIN,&n);
            if(s&&n<capacity){memcpy(out,s,n+1);*len=n;result=WIRE_OK;}
            else if(s)result=WIRE_SIZE;
        }else if(s)result=WIRE_SIZE;
    }
    if(o)json_object_put(o);
    return result;
}
static J *omitted(struct builder *b){J *d=object(b);str(b,d,"detail_omitted","byte_budget");return d;}
static const char *quality(bool a,bool b){return a&&b?"valid":a||b?"partial":"unavailable";}
static enum wire_result cpu_one(const struct nv_meta *meta,const struct nv_cpu_snapshot *snap,
    const struct nv_cpu_measurement *m,bool load_valid,double load,bool detail,
    char *out,size_t capacity,size_t *len){
    static const char *const modes[]={"user","nice","system","idle","iowait","irq","softirq","steal","guest","guest_nice"};
    static const char *const scheduler[]={"ctxt","intr","softirq","procs_running","procs_blocked","processes"};
    bool cpu=m&&m->aggregate.valid;
    bool interval=m&&m->interval_valid;
    struct builder b={.ok=true};
    J *o=base(&b,1,meta,interval,interval?m->start_ms:0,
        detail?quality(cpu,load_valid):cpu||load_valid?"partial":"unavailable",true);
    J *values=object(&b);num(&b,values,"cpu_pct",cpu,cpu?m->aggregate.busy:0);
    num(&b,values,"load1",load_valid,load);field(&b,o,"values",values,true);
    if(detail&&m&&snap){
        J *d=object(&b),*c=object(&b),*cores=object(&b),*cm=object(&b),*am=object(&b),*sched=object(&b);
        num(&b,c,"cpu_pct",cpu,cpu?m->aggregate.busy:0);
        if(cpu)for(size_t i=0;i<NV_CPU_MODES;i++)num(&b,am,modes[i],true,m->aggregate.modes[i]);
        for(size_t i=0;i<m->reported_cores;i++){
            char name[16];int n=snprintf(name,sizeof name,"cpu%" PRId32,m->cores[i].id);
            if(n<1||(size_t)n>=sizeof name){b.ok=false;break;}
            const struct nv_cpu_delta *v=&m->cores[i].value;
            num(&b,cores,name,v->valid,v->busy);
            if(v->valid){
                J *a=array(&b);
                for(size_t j=0;j<NV_CPU_MODES;j++)append(&b,a,number(&b,v->modes[j]));
                field(&b,cm,name,a,true);
            }
        }
        for(size_t i=0;i<NV_CPU_SCHEDULER;i++)if(snap->scheduler_present[i])counter(&b,sched,scheduler[i],true,snap->scheduler[i]);
        field(&b,c,"cores",cores,true);field(&b,c,"modes",am,true);field(&b,c,"core_modes",cm,true);field(&b,c,"scheduler",sched,true);
        num(&b,c,"window_s",interval,interval?(double)(meta->source_ms-m->start_ms)/1000.0:0);
        integer(&b,c,"observed_cores",true,m->observed_cores);integer(&b,c,"core_limit",true,NV_CPU_REPORT_MAX);
        field(&b,d,"cpu",c,true);field(&b,o,"detail",d,true);
    }else if(!detail)field(&b,o,"detail",omitted(&b),true);
    return finish(&b,o,1,out,capacity,len);
}
bool nv_wire_cpu(const struct nv_meta *meta,const struct nv_cpu_snapshot *snap,
    const struct nv_cpu_measurement *m,bool load_valid,double load,char *out,size_t capacity,size_t *len){
    if(!meta_ok(meta)||(load_valid&&(!isfinite(load)||load<0||load>(double)NV_JSON_INT_MAX))||
       (!!snap!=!!m)||(m&&(m->end_ms!=meta->source_ms||snap->source_ms!=meta->source_ms||
         m->reported_cores>NV_CPU_REPORT_MAX||m->observed_cores>64||
         (m->interval_valid&&m->start_ms>=meta->source_ms)||(m->aggregate.valid&&!m->interval_valid))))return false;
    if(m){
        const struct nv_cpu_delta *d=&m->aggregate;
        if(d->valid){
            if(!isfinite(d->busy)||d->busy<0||d->busy>100)return false;
            for(size_t i=0;i<NV_CPU_MODES;i++)if(!isfinite(d->modes[i])||d->modes[i]<0||d->modes[i]>100)return false;
        }
        for(size_t i=0;i<m->reported_cores;i++){
            d=&m->cores[i].value;
            if(m->cores[i].id<0||m->cores[i].id>999999)return false;
            if(d->valid){
                if(!m->interval_valid||!isfinite(d->busy)||d->busy<0||d->busy>100)return false;
                for(size_t j=0;j<NV_CPU_MODES;j++)if(!isfinite(d->modes[j])||d->modes[j]<0||d->modes[j]>100)return false;
            }
        }
    }
    enum wire_result result=cpu_one(meta,snap,m,load_valid,load,true,out,capacity,len);
    return result==WIRE_OK||(result==WIRE_SIZE&&cpu_one(meta,snap,m,load_valid,load,false,out,capacity,len)==WIRE_OK);
}
bool nv_wire_memory(const struct nv_meta *meta,const struct nv_memory *m,char *out,size_t capacity,size_t *len){
    static const char *const keys[]={"mem_total_kb","mem_available_kb","mem_free_kb","cached_kb","slab_kb","sreclaimable_kb","sunreclaim_kb"};
    if(!meta_ok(meta))return false;
    bool total=m&&m->present[0]&&m->value[0]>0&&m->value[0]<=NV_JSON_INT_MAX;
    bool avail=total&&m->present[1]&&m->value[1]<=m->value[0];
    for(unsigned attempt=0;attempt<2;attempt++){
        struct builder b={.ok=true};
        J *o=base(&b,2,meta,false,0,attempt==0?quality(total,avail):total?"partial":"unavailable",true);
        J *v=object(&b),*d=attempt?omitted(&b):object(&b);
        integer(&b,v,keys[0],total,total?m->value[0]:0);integer(&b,v,keys[1],avail,avail?m->value[1]:0);
        if(!attempt&&m){
            integer(&b,d,keys[0],total,total?m->value[0]:0);integer(&b,d,keys[1],avail,avail?m->value[1]:0);
            for(size_t i=2;i<NV_MEM_FIELDS;i++)if(m->present[i])integer(&b,d,keys[i],true,m->value[i]);
        }
        field(&b,o,"values",v,true);field(&b,o,"detail",d,true);
        enum wire_result result=finish(&b,o,2,out,capacity,len);
        if(result==WIRE_OK)return true;
        if(result!=WIRE_SIZE)return false;
    }
    return false;
}
bool nv_wire_temperature(const struct nv_meta *meta,bool valid,double temp,char *out,size_t capacity,size_t *len){
    if(!meta_ok(meta)||(valid&&(!isfinite(temp)||temp< -100||temp>200)))return false;
    struct builder b={.ok=true};J *o=base(&b,5,meta,false,0,valid?"valid":"unavailable",true);
    J *v=object(&b);num(&b,v,"temp_c",valid,temp);field(&b,o,"values",v,true);
    return finish(&b,o,5,out,capacity,len)==WIRE_OK;
}
static bool interval_clock(const struct nv_meta *meta,const struct nv_traffic *t,const struct nv_clock *old){
    const struct nv_clock *end=meta->clock;
    if(!t->interval_valid||!clock_ok(old,t->start_ms)||!clock_ok(end,t->end_ms)||
       strcmp(old->epoch,end->epoch)||old->sync_ms>end->sync_ms||end->wall_s<=old->wall_s)return false;
    int64_t drift=((int64_t)end->wall_s-(int64_t)old->wall_s)*1000-(int64_t)(t->end_ms-t->start_ms);
    return drift>=-2000&&drift<=2000;
}
static const char *role_name(enum nv_role r){
    switch(r){case NV_WAN:return "wan";case NV_USBWAN:return "usbwan";case NV_LAN:return "lan";default:return NULL;}
    return NULL;
}
// Optional names are not needed for exact billing. Exclude address-like
// names conservatively at source; do not send them for Worker redaction.
static bool publish_name(const char *s){
    if(!s||!*s||strlen(s)>15||strchr(s,':')||!strcmp(s,".")||!strcmp(s,".."))return false;
    if(strcasestr(s,"sb_secret_")||strstr(s,"eyJ"))return false;
    bool any_alpha=false;unsigned dots=0;
    for(;*s;s++){
        char c=*s;
        if((c>='A'&&c<='Z')||(c>='a'&&c<='z'))any_alpha=true;
        else if(!((c>='0'&&c<='9')||c=='_'||c=='-'||c=='.'))return false;
        if(c=='.'&&++dots>=3)return false;
    }
    return any_alpha;
}
static enum wire_result traffic_one(const struct nv_meta *meta,const struct nv_links *links,const struct nv_traffic *t,
    const struct nv_clock *old,bool detail,char *out,size_t capacity,size_t *len){
    bool wall=interval_clock(meta,t,old);
    bool combined=t->combined_valid,interval=t->interval_valid,dynamic=links->uplinks.enabled;
    struct builder b={.ok=true};J *o=base(&b,3,meta,interval,t->start_ms,combined&&detail?"valid":interval?"partial":"unavailable",wall);
    str(&b,o,"interval_start_at",wall?old->observed_at:NULL);
    J *v=object(&b),*d=object(&b),*uplinks=object(&b);
    counter(&b,v,"rx_bytes_delta",dynamic?t->rx_valid:combined,t->rx);counter(&b,v,"tx_bytes_delta",dynamic?t->tx_valid:combined,t->tx);
    if(dynamic){
        J *ids=array(&b);
        for(size_t i=0;i<links->uplinks.count;i++)append(&b,ids,json_object_new_string(links->uplinks.scopes[i].id));
        field(&b,d,"uplink_scope_ids",ids,true);
    }
    for(size_t i=0;i<t->count;i++){
        const struct nv_link *r=&links->rows[i];const struct nv_link_delta *delta=&t->rows[i];
        if(r->role==NV_LAN||!delta->valid)continue;
        J *u=object(&b);integer(&b,u,"ifindex",true,r->ifindex);
        counter(&b,u,"rx_bytes_delta",true,delta->rx);counter(&b,u,"tx_bytes_delta",true,delta->tx);
        field(&b,uplinks,dynamic?links->uplinks.scopes[r->role-NV_UPLINK0].id:role_name(r->role),u,true);
    }
    field(&b,d,"uplinks",uplinks,true);
    J *proof=NULL;
    if(wall){
        proof=object(&b);str(&b,proof,"start_epoch",old->epoch);str(&b,proof,"end_epoch",meta->clock->epoch);
        integer(&b,proof,"start_sync_ms",true,old->sync_ms);integer(&b,proof,"end_sync_ms",true,meta->clock->sync_ms);
    }
    field(&b,d,"clock_proof",proof,wall);
    if(detail){
        bool safe=true;
        for(size_t i=0;i<t->count;i++)if(!publish_name(links->rows[i].name)||
            (t->rows[i].valid&&(t->rows[i].rx>NV_JSON_INT_MAX||t->rows[i].tx>NV_JSON_INT_MAX)))safe=false;
        if(safe&&!dynamic){
            J *rows=array(&b);
            for(size_t i=0;i<t->count;i++){
                const struct nv_link *r=&links->rows[i];const struct nv_link_delta *delta=&t->rows[i];
                J *row=object(&b);str(&b,row,"name",r->name);str(&b,row,"role",role_name(r->role));
                counter(&b,row,"rx_bytes",true,r->rx);counter(&b,row,"tx_bytes",true,r->tx);
                // LAN-only interval is not an authoritative billing interval.
                bool measured=t->sample_interval_valid&&delta->valid;
                integer(&b,row,"rx_delta",measured,delta->rx);integer(&b,row,"tx_delta",measured,delta->tx);
                num(&b,row,"elapsed_s",measured,measured?(double)(t->end_ms-t->start_ms)/1000.0:0);
                field(&b,row,"reset",json_object_new_boolean(!measured),true);append(&b,rows,row);
            }
            field(&b,d,"interfaces",rows,true);
        }
        // Numeric mirrors are optional. Do not round uint64 values to fit.
        if(combined&&t->rx<=NV_JSON_INT_MAX&&t->tx<=NV_JSON_INT_MAX){
            integer(&b,d,"rx_bytes_delta",true,t->rx);integer(&b,d,"tx_bytes_delta",true,t->tx);
            num(&b,d,"elapsed_s",true,(double)(t->end_ms-t->start_ms)/1000.0);
        }
        if(interval)num(&b,d,"uplink_elapsed_s",true,(double)(t->end_ms-t->start_ms)/1000.0);
    }else str(&b,d,"detail_omitted","byte_budget");
    field(&b,o,"values",v,true);field(&b,o,"detail",d,true);
    return finish(&b,o,3,out,capacity,len);
}
bool nv_wire_traffic(const struct nv_meta *meta,const struct nv_links *links,const struct nv_traffic *t,
    const struct nv_clock *old,char *out,size_t capacity,size_t *len){
    if(!meta_ok(meta)||!links||!t||t->count!=links->count||t->count>NV_LINK_MAX||
       !nv_uplink_config_valid(&links->uplinks)||t->end_ms!=meta->source_ms||links->source_ms!=meta->source_ms||
       (t->combined_valid&&!t->interval_valid)||(t->interval_valid&&!t->sample_interval_valid)||
       (t->sample_interval_valid&&(t->start_ms>=t->end_ms||t->end_ms-t->start_ms>3600000)))return false;
    bool uplink=false;uint64_t rx=0,tx=0;bool rx_overflow=false,tx_overflow=false,missing=false;size_t observed=0;
    for(size_t i=0;i<t->count;i++){
        const struct nv_link *r=&links->rows[i];const struct nv_link_delta *delta=&t->rows[i];
        if(!nv_link_role_valid(&links->uplinks,r->role)||!r->ifindex||r->ifindex>2147483647||
           strnlen(r->name,sizeof r->name)==sizeof r->name)return false;
        for(size_t j=0;j<i;j++)if(r->role==links->rows[j].role||r->ifindex==links->rows[j].ifindex)return false;
        if(delta->valid&&!t->sample_interval_valid)return false;
        if(r->role==NV_LAN)continue;
        if(!delta->valid){missing=true;continue;}
        uplink=true;observed++;
        if(rx>UINT64_MAX-delta->rx)rx_overflow=true;else rx+=delta->rx;
        if(tx>UINT64_MAX-delta->tx)tx_overflow=true;else tx+=delta->tx;
    }
    if(uplink!=t->interval_valid)return false;
    if(links->uplinks.enabled){
        bool membership=observed==links->uplinks.count&&observed>0;
        bool rv=membership&&!rx_overflow,tv=membership&&!tx_overflow;
        if(t->rx_valid!=rv||t->tx_valid!=tv||t->combined_valid!=(rv&&tv)||
           (rv?rx!=t->rx:t->rx!=0)||(tv?tx!=t->tx:t->tx!=0))return false;
    }else if(t->combined_valid&&(rx_overflow||tx_overflow||missing||!links->discovery_complete||rx!=t->rx||tx!=t->tx))return false;
    enum wire_result result=traffic_one(meta,links,t,old,true,out,capacity,len);
    return result==WIRE_OK||(result==WIRE_SIZE&&traffic_one(meta,links,t,old,false,out,capacity,len)==WIRE_OK);
}

static void flag(struct builder *b,J *o,const char *k,enum nv_flag f){
    if(f<NV_UNKNOWN||f>NV_ON){b->ok=false;return;}
    field(b,o,k,f==NV_UNKNOWN?NULL:json_object_new_boolean(f==NV_ON),f!=NV_UNKNOWN);
}
bool nv_wire_conntrack(const struct nv_meta *meta,const struct nv_conntrack *c,
    char *out,size_t capacity,size_t *len){
    if(!meta_ok(meta)||!c)return false;
    const char *status=c->count_valid&&c->max_valid&&c->max>0?"valid":
        c->count_valid||c->max_valid?"partial":"unavailable";
    struct builder b={.ok=true};
    J *o=base(&b,12,meta,false,0,status,true),*d=object(&b),*f=object(&b);
    integer(&b,f,"conntrack_count",c->count_valid,c->count);
    integer(&b,f,"conntrack_max",c->max_valid,c->max);
    flag(&b,f,"flow_offloading",c->offload.software);
    flag(&b,f,"flow_offloading_hw",c->offload.hardware);
    field(&b,d,"firewall",f,true);
    num(&b,d,"source_uptime_s",true,(double)meta->source_ms/1000.0);
    field(&b,o,"detail",d,true);
    return finish(&b,o,12,out,capacity,len)==WIRE_OK;
}
static void volume(struct builder *b,J *o,const char *k,const struct nv_volume *v){
    if(!v->valid)return;
    if(v->used_kb>v->total_kb||v->available_kb>v->total_kb){b->ok=false;return;}
    J *row=object(b);
    integer(b,row,"total_kb",true,v->total_kb);
    integer(b,row,"used_kb",true,v->used_kb);
    integer(b,row,"available_kb",true,v->available_kb);
    field(b,o,k,row,true);
}
bool nv_wire_filesystems(const struct nv_meta *meta,const struct nv_filesystems *v,
    char *out,size_t capacity,size_t *len){
    if(!meta_ok(meta)||!v)return false;
    struct builder b={.ok=true};
    J *o=base(&b,16,meta,false,0,quality(v->overlay.valid,v->tmp.valid),true);
    J *d=object(&b),*s=object(&b);
    volume(&b,s,"overlay",&v->overlay);volume(&b,s,"tmp",&v->tmp);
    field(&b,d,"storage",s,true);
    num(&b,d,"source_uptime_s",true,(double)meta->source_ms/1000.0);
    field(&b,o,"detail",d,true);
    return finish(&b,o,16,out,capacity,len)==WIRE_OK;
}

static void nullable_value(struct builder *b,J *o,const char *k,struct nv_value v){
    integer(b,o,k,v.present,v.value);
}
static struct nv_value pressure_diff(const struct nv_value *old,struct nv_value now,bool comparable,bool wrap){
    return comparable&&old?nv_pressure_delta(*old,now,wrap):(struct nv_value){0};
}
static void gauge_diff(struct builder *b,J *o,const char *key,const struct nv_value *old,struct nv_value v,bool comparable){
    bool have=comparable&&old&&old->present&&v.present&&old->value<=NV_JSON_INT_MAX&&v.value<=NV_JSON_INT_MAX;
    field(b,o,key,have?json_object_new_int64((int64_t)v.value-(int64_t)old->value):NULL,have);
}
static bool pressure_psi_visible(const struct nv_pressure *p,unsigned i){
    if(p->psi[i].total.present)return true;
    for(unsigned j=0;j<3;j++)if(p->psi[i].avg_present[j])return true;
    return false;
}
static bool pressure_observed(const struct nv_pressure *p,bool small,bool omit_softnet){
    for(unsigned i=0;i<NV_PRESSURE_GAUGES;i++)if(p->gauge[i].present)return true;
    for(unsigned i=0;i<NV_PSI_COUNT;i++)if(pressure_psi_visible(p,i))return true;
    if(!small){
        for(unsigned i=0;i<NV_VM_COUNT;i++)if(p->vm[i].present)return true;
        if(p->zram_count)return true;
    }
    return !omit_softnet&&p->core_count!=0;
}
static bool pressure_memory_available(const struct nv_pressure *p){
    // A healthy softnet source cannot prove memory or PSI availability.
    // Preserve observed zero gauges (present=true, value=0), and do not
    // misclassify source values omitted only to fit the wire byte budget.
    for(unsigned i=0;i<NV_PRESSURE_GAUGES;i++)if(p->gauge[i].present)return true;
    for(unsigned i=0;i<NV_VM_COUNT;i++)if(p->vm[i].present)return true;
    for(unsigned i=0;i<NV_PSI_COUNT;i++)if(pressure_psi_visible(p,i))return true;
    return p->zram_count!=0;
}
static J *pressure_memory(struct builder *b,const struct nv_pressure *p,const struct nv_pressure *old,bool compare,double dt,bool small){
    J *m=object(b);
    num(b,m,"uptime_s",true,(double)p->source_ms/1000);
    if(!pressure_memory_available(p)){
        // The shared missingMemory branch is mutually exclusive with the
        // populated memory object. Null gauges never masquerade as zeros,
        // and an unrelated healthy softnet source does not hide the reason.
        num(b,m,"window_s",false,0);
        str(b,m,"reason","unavailable_or_timeout");
        return m;
    }
    J *vm=array(b),*slab=object(b),*swap=object(b),*psi=array(b),*zram=array(b);
    num(b,m,"window_s",compare,dt);
    if(small)str(b,m,"detail_omitted","combined_byte_budget");
    if(!small)for(unsigned i=0;i<NV_VM_COUNT;i++)if(p->vm[i].present){
        J *r=object(b);str(b,r,"name",nv_vm_names[i]);nullable_value(b,r,"total",p->vm[i]);
        struct nv_value d=pressure_diff(old?&old->vm[i]:NULL,p->vm[i],compare,false);
        nullable_value(b,r,"delta",d);
        double rate=compare?(double)d.value/dt:0;
        num(b,r,"per_s",d.present&&rate<=(double)NV_JSON_INT_MAX,rate);
        append(b,vm,r);
    }
    nullable_value(b,slab,"total_kb",p->gauge[0]);nullable_value(b,slab,"reclaimable_kb",p->gauge[1]);
    nullable_value(b,slab,"unreclaimable_kb",p->gauge[2]);
    gauge_diff(b,slab,"reclaimable_delta_kb",old?&old->gauge[1]:NULL,p->gauge[1],compare);
    gauge_diff(b,slab,"unreclaimable_delta_kb",old?&old->gauge[2]:NULL,p->gauge[2],compare);
    nullable_value(b,swap,"total_kb",p->gauge[3]);nullable_value(b,swap,"free_kb",p->gauge[4]);
    // PSI avg10/60/300 are independently meaningful source percentages.
    // Linux and malformed/partial proc rows can have valid averages without
    // a usable cumulative `total`; preserve them with null total/delta/rate.
    for(unsigned i=0;i<NV_PSI_COUNT;i++)if(pressure_psi_visible(p,i)){
        J *r=object(b);str(b,r,"resource",nv_psi_resource[i]);str(b,r,"scope",nv_psi_scope[i]);
        const char *const keys[]={"avg10","avg60","avg300"};
        for(unsigned j=0;j<3;j++)num(b,r,keys[j],p->psi[i].avg_present[j],p->psi[i].avg[j]);
        nullable_value(b,r,"total_usec",p->psi[i].total);
        struct nv_value d=pressure_diff(old?&old->psi[i].total:NULL,p->psi[i].total,compare,false);
        nullable_value(b,r,"delta_usec",d);
        double pct=compare?100.0*(double)d.value/(dt*1000000):0;
        num(b,r,"interval_pct",d.present&&pct<=100,pct);append(b,psi,r);
    }
    if(!small)for(size_t i=0;i<p->zram_count;i++){
        const struct nv_zram *z=&p->zram[i];J *r=object(b);str(b,r,"name",z->name);
        const char *const keys[]={"original_bytes","compressed_bytes","allocated_bytes","limit_bytes","peak_bytes","same_pages","pages_compacted","huge_pages","huge_pages_since","failed_reads","failed_writes","invalid_io","notify_free"};
        for(unsigned j=0;j<NV_ZRAM_FIELDS;j++)nullable_value(b,r,keys[j],z->field[j]);
        bool comp=z->field[1].present&&z->field[1].value>0,alloc=z->field[2].present&&z->field[2].value>0;
        num(b,r,"compression_ratio",comp,comp?(double)z->field[0].value/(double)z->field[1].value:0);
        num(b,r,"effective_ratio",alloc,alloc?(double)z->field[0].value/(double)z->field[2].value:0);
        append(b,zram,r);
    }
    field(b,m,"vm",vm,true);field(b,m,"slab",slab,true);field(b,m,"swap",swap,true);
    field(b,m,"psi",psi,true);field(b,m,"zram",zram,true);return m;
}
static J *pressure_softnet(struct builder *b,const struct nv_pressure *p,const struct nv_pressure *old,bool compare,double dt){
    J *s=object(b),*cores=array(b);
    num(b,s,"uptime_s",true,(double)p->source_ms/1000);
    bool interval=compare&&old->softnet_read&&dt<=1800&&p->softnet_read;
    num(b,s,"window_s",interval,dt);
    field(b,s,"cores",cores,true);
    if(!p->softnet_read){str(b,s,"reason","unavailable_or_timeout");return s;}
    J *irq=array(b);
    const char *const fields[]={"processed_delta","dropped_delta","time_squeeze_delta","received_rps_delta","flow_limit_delta"};
    for(size_t i=0;i<p->core_count;i++){
        const struct nv_softnet_row *r=&p->core[i],*before=interval?nv_pressure_find(old,r->cpu):NULL;
        J *c=object(b);integer(b,c,"cpu",true,r->cpu);
        for(unsigned j=0;j<5;j++)nullable_value(b,c,fields[j],pressure_diff(before?&before->counter[j]:NULL,r->counter[j],interval,true));
        integer(b,c,"backlog",true,r->gauge[0]);integer(b,c,"input_queue",true,r->gauge[1]);integer(b,c,"process_queue",true,r->gauge[2]);
        append(b,cores,c);
        if(r->counter[5].present||r->counter[6].present){
            J *q=object(b);integer(b,q,"cpu",true,r->cpu);
            nullable_value(b,q,"rx_delta",pressure_diff(before?&before->counter[5]:NULL,r->counter[5],interval,true));
            nullable_value(b,q,"tx_delta",pressure_diff(before?&before->counter[6]:NULL,r->counter[6],interval,true));
            append(b,irq,q);
        }
    }
    integer(b,s,"invalid_rows",true,p->invalid_rows);integer(b,s,"omitted_rows",true,p->omitted_rows);
    field(b,s,"softirq",irq,true);return s;
}
bool nv_wire_pressure(const struct nv_meta *meta,const struct nv_pressure *p,const struct nv_pressure *old,char *out,size_t cap,size_t *len){
    if(!meta_ok(meta)||!p||p->source_ms!=meta->source_ms||p->zram_count>NV_ZRAM_MAX||p->core_count>NV_SOFTNET_MAX||
       (old&&(old->core_count>NV_SOFTNET_MAX||old->zram_count>NV_ZRAM_MAX)))return false;
    bool compare=old&&old->source_ms<p->source_ms;
    double dt=compare?(double)(p->source_ms-old->source_ms)/1000:0;
    // Retain PSI/slab/swap first, then bounded softnet if possible. Exact
    // combined-byte budget fallback, never claim full availability.
    for(unsigned attempt=0;attempt<3;attempt++){
        bool small=attempt>=1,omit_softnet=attempt>=2;
        struct builder b={.ok=true};
        J *o=base(&b,4,meta,false,0,pressure_observed(p,small,omit_softnet)?"partial":"unavailable",true),*d=object(&b);
        field(&b,d,"memory_activity",pressure_memory(&b,p,old,compare,dt,small),true);
        if(omit_softnet)str(&b,d,"softnet_omitted","combined_byte_budget");
        else field(&b,d,"softnet",pressure_softnet(&b,p,old,compare,dt),true);
        num(&b,d,"source_uptime_s",true,(double)p->source_ms/1000);
        field(&b,o,"detail",d,true);
        enum wire_result r=finish(&b,o,4,out,cap,len);
        if(r==WIRE_OK)return true;
        if(r!=WIRE_SIZE)return false;
    }
    return false;
}

bool nv_wire_tasks(const struct nv_meta *meta,const struct nv_tasks *now,const struct nv_tasks *old,char *out,size_t cap,size_t *len){
    struct nv_task_cpu m;
    if(!meta_ok(meta)||!now||now->source_ms!=meta->source_ms||!nv_tasks_measure(old,now,&m))return false;
    struct builder b={.ok=true};
    const char *status=m.status==NV_TASK_OBSERVED?"observed":m.status==NV_TASK_NO_COMPARABLE?"no_comparable_tasks":"baseline_unavailable";
    J *o=base(&b,10,meta,false,0,m.status==NV_TASK_OBSERVED?"partial":"unavailable",true),*d=object(&b),*a=array(&b),*c=object(&b);
    for(size_t i=0;i<m.reported;i++){
        J *r=object(&b);
        str(&b,r,"name",m.top[i].name);
        integer(&b,r,"pid",true,m.top[i].pid);
        num(&b,r,"cpu_pct",true,m.top[i].pct);
        append(&b,a,r);
    }
    field(&b,d,"processes_cpu",a,true);
    num(&b,d,"processes_uptime_s",true,(double)now->source_ms/1000);
    str(&b,c,"status",status);
    integer(&b,c,"scanned",true,m.scanned);integer(&b,c,"matched",true,m.matched);
    integer(&b,c,"active",true,m.active);integer(&b,c,"reported",true,m.reported);
    field(&b,c,"limited",json_object_new_boolean(m.limited),true);
    field(&b,d,"process_cpu_coverage",c,true);field(&b,o,"detail",d,true);
    return finish(&b,o,10,out,cap,len)==WIRE_OK;
}

static bool sum_mem(uint64_t *sum,uint64_t v){
    if(v>NV_JSON_INT_MAX-*sum)return false;
    *sum+=v;return true;
}
static bool task_mem_ok(const struct nv_task_mem *r){
    if(!r->pid||!nv_mem_label(r->name,sizeof r->name,false)||
       !(r->present&(1u<<NV_TASK_RSS))||(r->present&~((1u<<NV_TASK_MEM_FIELDS)-1)))return false;
    for(unsigned i=0;i<NV_TASK_MEM_FIELDS;i++)if((r->present&(1u<<i))&&r->v[i]>NV_JSON_INT_MAX)return false;
    return true;
}
static size_t lookup_task(const struct nv_mem_capture *m,uint32_t pid){
    size_t lo=0,hi=m->count;
    while(lo<hi){size_t mid=lo+(hi-lo)/2;if(m->row[mid].pid<pid)lo=mid+1;else hi=mid;}
    return lo<m->count&&m->row[lo].pid==pid?lo:m->count;
}
struct mem_group {
    const char *name,*package;
    bool service,shown;
    unsigned count,measured;
    uint64_t rss,pss;
};
struct mem_summary{
    struct mem_group group[NV_MEM_TASKS];
    size_t group_count,assignment[NV_MEM_TASKS];
    uint64_t rss,pss;
    unsigned measured;
};
static const struct nv_service_root *root_for(const struct nv_service_roots *roots,const struct nv_task_mem *row){
    for(size_t i=0;i<roots->count;i++)
        if(roots->row[i].pid==row->pid&&roots->row[i].start==row->start)return &roots->row[i];
    return NULL;
}
static bool summarize(const struct nv_memory_reply *reply,struct mem_summary *s){
    const struct nv_mem_capture *m=&reply->memory;const struct nv_service_roots *roots=&reply->roots;
    if(m->count>NV_MEM_TASKS||m->observed<m->count||m->observed>4096||roots->count>NV_SERVICE_ROOTS)return false;
    for(size_t i=0;i<roots->count;i++){
        const struct nv_service_root *r=&roots->row[i];
        if(r->pid<=1||!nv_mem_label(r->name,sizeof r->name,false)||
           (r->package[0]&&!nv_mem_label(r->package,sizeof r->package,true)))return false;
        for(size_t j=0;j<i;j++)if(roots->row[j].pid==r->pid)return false;
    }
    for(size_t i=0;i<m->count;i++)
        if(!task_mem_ok(&m->row[i])||(i&&m->row[i-1].pid>=m->row[i].pid))return false;
    for(size_t i=0;i<m->count;i++){
        const struct nv_task_mem *r=&m->row[i],*ancestor=r;
        const struct nv_service_root *service=NULL;
        // Identity and birth ordering prevent adoption of a reused parent.
        // Stop on an absent ancestor, cycle, or unbounded chain.
        for(unsigned depth=0;depth<32;depth++){
            service=root_for(roots,ancestor);
            if(service||ancestor->ppid<=1||ancestor->ppid==ancestor->pid)break;
            size_t parent=lookup_task(m,ancestor->ppid);
            if(parent==m->count||m->row[parent].start>ancestor->start)break;
            ancestor=&m->row[parent];
        }
        const char *name=service?service->name:ancestor->name;
        size_t g=0;
        while(g<s->group_count&&(s->group[g].service!=(service!=NULL)||strcmp(s->group[g].name,name)))g++;
        if(g==s->group_count){
            s->group_count++;s->group[g].name=name;s->group[g].service=service!=NULL;
            s->group[g].package=service&&service->package[0]?service->package:NULL;
        }else if(service&&(!service->package[0]||!s->group[g].package||strcmp(s->group[g].package,service->package)))
            s->group[g].package=NULL;
        struct mem_group *group=&s->group[g];
        s->assignment[i]=g;group->count++;
        if(!sum_mem(&group->rss,r->v[NV_TASK_RSS])||!sum_mem(&s->rss,r->v[NV_TASK_RSS]))return false;
        if(r->present&(1u<<NV_TASK_PSS)){
            group->measured++;s->measured++;
            if(!sum_mem(&group->pss,r->v[NV_TASK_PSS])||!sum_mem(&s->pss,r->v[NV_TASK_PSS]))return false;
        }
    }
    return true;
}
static J *task_mem_json(struct builder *b,const struct nv_task_mem *r,bool full){
    static const char *const names[]={"rss_kb","pss_kb","uss_kb","pss_anon_kb","pss_file_kb","pss_shmem_kb","swap_pss_kb","private_hugetlb_kb","swap_kb"};
    J *o=object(b);integer(b,o,"pid",true,r->pid);integer(b,o,"ppid",true,r->ppid);str(b,o,"name",r->name);
    for(unsigned i=0;i<(full?NV_TASK_MEM_FIELDS:3);i++)integer(b,o,names[i],(r->present&(1u<<i))!=0,r->v[i]);
    return o;
}
static J *cgroup_json(struct builder *b,const struct nv_cgroups *c,const struct nv_cgroups *old,unsigned limit){
    static const char *const keys[]={"usage_usec","user_usec","system_usec","memory_bytes","peak_bytes","swap_bytes","anon_bytes","file_bytes","kernel_bytes","slab_bytes","oom","oom_kill"};
    static const char *const states[]={"unavailable","inactive","partial","active"};
    J *o=object(b),*rows=array(b);
    str(b,o,"scope","procd_parent");integer(b,o,"online_cores",true,c->cores);
    unsigned count=c->count<limit?c->count:limit;
    integer(b,o,"discovered_services",true,c->discovered);integer(b,o,"reported_services",true,count);
    integer(b,o,"omitted_or_unverified",true,c->discovered-count);
    field(b,o,"mapping_limit_reached",json_object_new_boolean(c->discovered>NV_CGROUP_ROWS),true);
    field(b,o,"agent_membership_verified",json_object_new_boolean(c->agent_verified&&count),true);
    bool topology=old&&c->cores&&old->cores==c->cores&&!memcmp(c->cpu,old->cpu,c->cores*sizeof c->cpu[0]);
    for(unsigned i=0;i<count;i++){
        const struct nv_cgroup_row *r=&c->row[i],*p=NULL;
        J *row=object(b);str(b,row,"name",r->name);
        for(unsigned k=0;k<NV_CGROUP_FIELDS;k++)integer(b,row,keys[k],(r->present&(1u<<k))!=0,r->v[k]);
        str(b,row,"memory_state",states[r->state]);integer(b,row,"verified_instances",true,r->verified);
        integer(b,row,"memory_instances",true,r->memory_instances);
        if(topology)for(unsigned j=0;j<old->count;j++)if(!strcmp(r->name,old->row[j].name)){p=&old->row[j];break;}
        bool valid=p&&p->dev==r->dev&&p->ino==r->ino&&(p->present&r->present&1)&&r->v[0]>=p->v[0]&&r->cpu_ms>p->cpu_ms&&r->cpu_ms-p->cpu_ms<=7200000;
        double elapsed=valid?(double)(r->cpu_ms-p->cpu_ms)/1000:0;
        double core=valid?(double)(r->v[0]-p->v[0])/elapsed/10000:0;
        valid=valid&&core<=100.0*c->cores;
        num(b,row,"window_s",valid,elapsed);num(b,row,"core_equivalent_pct",valid,core);
        num(b,row,"cpu_pct",valid,valid?core/c->cores:0);
        append(b,rows,row);
    }
    field(b,o,"rows",rows,true);return o;
}
static enum wire_result memory_detail(const struct nv_meta *meta,const struct nv_memory_reply *reply,
    struct mem_summary *s,const struct nv_cgroups *old,unsigned cg_limit,bool members,unsigned groups,unsigned tasks,char *out,size_t cap,size_t *len){
    const struct nv_mem_capture *m=&reply->memory;
    struct builder b={.ok=true};
    J *o=base(&b,11,meta,false,0,(m->available||(reply->cgroups.count&&cg_limit))?"partial":"unavailable",true),*d=object(&b),*a=object(&b),*g= array(&b),*p=array(&b);
    if(!m->available)str(&b,a,"reason","scan timed out or unavailable");
    else{
        integer(&b,a,"observed",true,m->observed);integer(&b,a,"scanned",true,m->count);
        integer(&b,a,"pss_measured",true,s->measured);integer(&b,a,"omitted",true,m->observed-m->count);
        integer(&b,a,"rss_kb",true,s->rss);integer(&b,a,"measured_pss_kb",s->measured!=0,s->pss);
        uint64_t shown_rss=0,shown_pss=0;unsigned shown_count=0,shown_measured=0,member_count=0;
        for(size_t i=0;i<s->group_count;i++)s->group[i].shown=false;
        for(unsigned k=0;k<groups;k++){
            size_t best=s->group_count;
            for(size_t i=0;i<s->group_count;i++){
                const struct mem_group *v=&s->group[i];
                if(v->shown)continue;
                if(best==s->group_count||v->rss>s->group[best].rss||
                   (v->rss==s->group[best].rss&&strcmp(v->name,s->group[best].name)<0))best=i;
            }
            if(best==s->group_count)break;
            struct mem_group *v=&s->group[best];v->shown=true;
            J *row=object(&b),*list=array(&b);
            str(&b,row,"name",v->name);str(&b,row,"kind",v->service?"service":"process");str(&b,row,"package",v->package);
            integer(&b,row,"count",true,v->count);integer(&b,row,"pss_count",true,v->measured);
            integer(&b,row,"rss_kb",true,v->rss);integer(&b,row,"pss_kb",v->measured!=0,v->pss);
            unsigned n=0;
            for(size_t i=0;members&&i<m->count&&n<12&&member_count<64;i++)if(s->assignment[i]==best){
                append(&b,list,task_mem_json(&b,&m->row[i],false));n++;member_count++;
            }
            field(&b,row,"members",list,true);append(&b,g,row);
            shown_count+=v->count;shown_measured+=v->measured;shown_rss+=v->rss;shown_pss+=v->pss;
        }
        integer(&b,d,"process_group_omitted_count",true,m->count-shown_count);
        integer(&b,d,"process_group_omitted_rss_kb",true,s->rss-shown_rss);
        integer(&b,d,"process_group_omitted_pss_kb",shown_count==m->count?s->measured!=0:s->measured>shown_measured,s->pss-shown_pss);
        bool seen[NV_MEM_TASKS]={0};
        for(unsigned k=0;k<tasks;k++){
            size_t best=m->count;
            for(size_t i=0;i<m->count;i++)if(!seen[i]&&(best==m->count||m->row[i].v[NV_TASK_RSS]>m->row[best].v[NV_TASK_RSS]))best=i;
            if(best==m->count)break;
            seen[best]=true;append(&b,p,task_mem_json(&b,&m->row[best],true));
        }
    }
    field(&b,d,"process_accounting",a,true);field(&b,d,"process_groups",g,true);field(&b,d,"processes",p,true);
    num(&b,d,"processes_uptime_s",true,(double)m->source_ms/1000);
    if(reply->cgroups.attempted){
        field(&b,d,"service_resources",cgroup_json(&b,&reply->cgroups,old,cg_limit),true);
        num(&b,d,"service_resources_uptime_s",true,(double)reply->cgroups.source_ms/1000);
        if(reply->cgroups.count>cg_limit)str(&b,d,"service_resources_omitted","combined_byte_budget");
    }
    field(&b,o,"detail",d,true);
    return finish(&b,o,11,out,cap,len);
}
bool nv_wire_task_memory_cgroups(const struct nv_meta *meta,const struct nv_memory_reply *reply,const struct nv_cgroups *old,char *out,size_t cap,size_t *len){
    if(!meta_ok(meta)||!reply||reply->memory.source_ms!=meta->source_ms||!nv_cgroups_ok(&reply->cgroups)||reply->cgroups.source_ms>meta->source_ms||(old&&!nv_cgroups_ok(old)))return false;
    struct mem_summary s={0};
    if(!summarize(reply,&s))return false;
    // Reuse the same measurements when trimming display detail, never
    // perform a second smaps walk. Totals and omitted accounting survive.
    const unsigned limits[][3]={{32,8,24},{32,8,24},{16,8,24},{8,4,24},{0,0,24},{0,0,12},{0,0,4},{0,0,0}};
    for(unsigned i=0;i<sizeof limits/sizeof limits[0];i++){
        enum wire_result r=memory_detail(meta,reply,&s,old,limits[i][2],i==0,limits[i][0],limits[i][1],out,cap,len);
        if(r==WIRE_OK)return true;
        if(r==WIRE_ERROR)return false;
    }
    return false;
}

bool nv_wire_task_memory(const struct nv_meta *meta,const struct nv_memory_reply *reply,char *out,size_t cap,size_t *len){
    return nv_wire_task_memory_cgroups(meta,reply,NULL,out,cap,len);
}

static enum wire_result routing_detail(const struct nv_meta *m,const struct nv_routing *r,bool links,char *out,size_t cap,size_t *len){
    struct builder b={.ok=true};
    J *o=base(&b,13,m,false,0,r->route_ok||(links&&r->link_ok)?"partial":"unavailable",true),*d=object(&b),*routes=object(&b),*rows=array(&b);
    str(&b,routes,"status",r->route_ok?"observed":"query_failed");
    integer(&b,routes,"total_interfaces",true,r->total);
    static const char *const flags[]={"up","pending","available","default_ipv4","default_ipv6"};
    for(unsigned i=0;i<r->reported;i++){
        const struct nv_route_row *v=&r->route[i];J *row=object(&b);
        str(&b,row,"interface",v->name);str(&b,row,"protocol",nv_route_protocol(v->protocol));
        for(unsigned k=0;k<5;k++)if(v->present&(1u<<k))field(&b,row,flags[k],json_object_new_boolean((v->flags&(1u<<k))!=0),true);
        if(v->have_uptime)integer(&b,row,"uptime_s",true,v->uptime);
        if(v->device[0])str(&b,row,"device",v->device);
        // WireGuard peer stats require a separate verified read-only
        // source; never infer them from interface uptime or routes.
        if(v->protocol==nv_route_protocol_code("wireguard")){
            const struct nv_wg *w=&v->wg;
            str(&b,row,"handshake_status",w->status==NV_WG_OBSERVED?"observed":w->status==NV_WG_FAILED?"query_failed":"unavailable");
            if(w->status==NV_WG_OBSERVED){
                integer(&b,row,"peers",true,w->peers);integer(&b,row,"peers_ever_handshaken",true,w->ever);
                integer(&b,row,"peers_never_handshaken",true,w->peers-w->ever);
                if(w->time_valid){integer(&b,row,"peers_recent_handshake",true,w->recent);if(w->ever)integer(&b,row,"youngest_handshake_age_s",true,w->youngest);}
            }
        }
        append(&b,rows,row);
    }
    field(&b,routes,"rows",rows,true);field(&b,d,"routing_status",routes,true);
    num(&b,d,"routing_status_uptime_s",true,(double)r->source_ms/1000);
    if(links){
        J *l=object(&b);
        str(&b,l,"status",r->link_ok?"observed":"query_failed");
        if(r->link_ok){
            static const char *const names[]={"rx_errors","rx_dropped","rx_fifo","tx_errors","tx_dropped","tx_fifo","collisions","tx_carrier_errors"};
            J *items=array(&b);integer(&b,l,"total_interfaces",true,r->link_total);
            for(unsigned i=0;i<r->link_reported;i++){
                const struct nv_link_error *v=&r->link[i];J *row=object(&b);str(&b,row,"interface",v->name);
                for(unsigned k=0;k<8;k++)counter(&b,row,names[k],true,v->counts[k]);
                if(v->ethernet){
                    field(&b,row,"device_backed_ethernet",json_object_new_boolean(true),true);
                    if(v->have_carrier)field(&b,row,"carrier",json_object_new_boolean(v->carrier),true);
                    if(v->have_speed)integer(&b,row,"speed_mbps",true,v->speed);
                    if(v->duplex)str(&b,row,"duplex",v->duplex==1?"full":"half");
                }
                append(&b,items,row);
            }
            field(&b,l,"rows",items,true);
        }
        field(&b,d,"link_errors",l,true);num(&b,d,"link_errors_uptime_s",true,(double)r->link_ms/1000);
    }else str(&b,d,"link_errors_omitted","combined_byte_budget");
    field(&b,o,"detail",d,true);return finish(&b,o,13,out,cap,len);
}
bool nv_wire_routing(const struct nv_meta *m,const struct nv_routing *r,char *out,size_t cap,size_t *len){
    if(!meta_ok(m)||!r||(r->completed_ms?r->completed_ms:r->link_ms)!=m->source_ms||r->link_ms>m->source_ms||r->source_ms>r->link_ms||
       r->reported>NV_ROUTE_ROWS||r->link_reported>NV_ROUTE_ROWS||r->reported>r->total||r->link_reported>r->link_total||
       (!r->route_ok&&(r->total||r->reported))||(!r->link_ok&&(r->link_total||r->link_reported)))return false;
    for(unsigned i=0;i<r->reported;i++){
        const struct nv_route_row *v=&r->route[i];
        if(!nv_route_name(v->name,sizeof v->name)||!nv_route_protocol(v->protocol)||(v->device[0]&&!nv_route_name(v->device,sizeof v->device))||
           (v->present&~31u)||(v->flags&~v->present)||v->uptime>NV_JSON_INT_MAX||v->wg.status>NV_WG_OBSERVED||v->wg.peers>256||v->wg.ever>v->wg.peers||v->wg.recent>v->wg.ever||v->wg.youngest>NV_JSON_INT_MAX||
           (v->wg.status!=NV_WG_OBSERVED&&(v->wg.peers||v->wg.ever||v->wg.recent||v->wg.youngest||v->wg.time_valid))||
           (!v->wg.time_valid&&(v->wg.recent||v->wg.youngest)))return false;
    }
    for(unsigned i=0;i<r->link_reported;i++){
        const struct nv_link_error *v=&r->link[i];
        if(!nv_route_name(v->name,sizeof v->name)||v->duplex>2||v->speed>NV_JSON_INT_MAX)return false;
    }
    enum wire_result result=routing_detail(m,r,true,out,cap,len);
    return result==WIRE_OK||(result==WIRE_SIZE&&routing_detail(m,r,false,out,cap,len)==WIRE_OK);
}

static enum wire_result services_one(const struct nv_meta *m,const struct nv_services *s,
    bool omit_dns,char *out,size_t cap,size_t *len){
    const struct nv_autorate_log *l=&s->autorate_log;
    const struct nv_autorate_changes *ch=&s->autorate_changes;
    const struct nv_ag_sample *sample=&s->dns.sample;
    static const char *const nft[]={"nft_unavailable","nft_table_present","nft_query_unknown","nft_table_absent"};
    static const char *const adblock[]={"procd_status_unavailable","procd_status_success","procd_status_stopped","procd_status_failed","procd_status_transition"};
    bool known=(!omit_dns&&s->dns.source_ms&&s->dns.status==NV_AG_OBSERVED)||s->autorate.status==NV_AUTORATE_OBSERVED;
    for(unsigned i=0;i<NV_SERVICE_FLAGS;i++){
        if(s->flag[i]>NV_SERVICE_RUNNING)return WIRE_ERROR;
        if(s->flag[i]>=NV_SERVICE_STOPPED)known=true;
    }
    struct builder b={.ok=true};
    J *o=base(&b,14,m,false,0,known?"partial":"unavailable",true),*d=object(&b),*v=object(&b),*checks=object(&b);
    for(unsigned i=0;i<NV_SERVICE_FLAGS;i++){
        if(s->flag[i]==NV_SERVICE_MISSING)continue;
        bool have=s->flag[i]>=NV_SERVICE_STOPPED;
        field(&b,v,nv_service_name(i),have?json_object_new_boolean(s->flag[i]==NV_SERVICE_RUNNING):NULL,have);
    }
    str(&b,checks,"firewall",nft[s->firewall]);str(&b,checks,"adblock-fast",adblock[s->adblock]);
    field(&b,d,"services",v,true);field(&b,d,"service_checks",checks,true);
    num(&b,d,"source_uptime_s",true,(double)s->source_ms/1000);
    if(s->autorate.status!=NV_AUTORATE_UNREPORTED){
        static const char *const states[]={"unreported","unavailable","unsupported","observed"};
        J *a=object(&b);str(&b,a,"status",states[s->autorate.status]);
        if(s->autorate.status==NV_AUTORATE_OBSERVED){
            for(unsigned dir=0;dir<2;dir++){
                J *r=object(&b);integer(&b,r,"min_kbps",true,s->autorate.rate[dir][0]);
                integer(&b,r,"base_kbps",true,s->autorate.rate[dir][1]);integer(&b,r,"max_kbps",true,s->autorate.rate[dir][2]);
                field(&b,a,dir?"upload":"download",r,true);
            }
        }
        field(&b,d,"cake_autorate_config",a,true);
    }
    if(l->status!=NV_AL_UNREPORTED){
        static const char *const states[]={"unreported","unavailable","no_recent_record","stale","observed"};
        J *a=object(&b);str(&b,a,"status",states[l->status]);
        if(l->status==NV_AL_OBSERVED){
            integer(&b,a,"record_age_s",true,l->age_s);
            for(unsigned dir=0;dir<2;dir++){
                J *r=object(&b);
                integer(&b,r,"achieved_kbps",true,l->achieved[dir]);
                integer(&b,r,"controller_rate_kbps",true,l->shaper[dir]);
                integer(&b,r,"delay_count",true,l->delay_count[dir]);
                field(&b,r,"average_owd_delta_us",json_object_new_int64(l->delta_us[dir]),true);
                field(&b,a,dir?"upload":"download",r,true);
            }
        }
        field(&b,d,"cake_autorate_summary",a,true);
    }
    if(ch->status!=NV_AL_UNREPORTED){
        static const char *const states[]={"unreported","unavailable","no_recent_record","stale","observed"};
        J *a=object(&b);str(&b,a,"status",states[ch->status]);
        if(ch->status==NV_AL_OBSERVED){
            integer(&b,a,"record_age_s",true,ch->age_s);
            integer(&b,a,"tail_attempts",true,ch->count);
            integer(&b,a,"last_requested_kbps",true,ch->last_rate_kbps);
        }
        field(&b,d,"cake_autorate_changes",a,true);
    }
    if(s->dns.source_ms&&!omit_dns){
        static const char *const status[]={"disabled","invalid_configuration","query_failed","invalid_response","observed","authentication_required"};
        const struct nv_adguard *a=&s->dns;J *dns=object(&b);str(&b,dns,"status",status[a->status]);
        if(a->status==NV_AG_OBSERVED){
            integer(&b,dns,"queries",true,a->queries);integer(&b,dns,"blocked_filtering",true,a->blocked);
            integer(&b,dns,"requested_window_s",true,3600);
            if(a->protection_present){
                static const char *const keys[]={"safe_browsing","safe_search","parental"};
                J *p=object(&b);
                for(unsigned i=0;i<3;i++)if(a->protection_present&(1u<<i))integer(&b,p,keys[i],true,a->protection[i]);
                field(&b,dns,"protection",p,true);
            }
            if(a->query_log!=NV_AG_LOG_UNREPORTED)field(&b,dns,"query_log_enabled",
                a->query_log==NV_AG_LOG_UNKNOWN?NULL:json_object_new_boolean(a->query_log==NV_AG_LOG_ENABLED),a->query_log!=NV_AG_LOG_UNKNOWN);

            if(sample->status!=NV_AG_SAMPLE_UNREPORTED){
                J *q=object(&b);str(&b,q,"status",sample->status==NV_AG_SAMPLE_OBSERVED?"observed":"unavailable");
                if(sample->status==NV_AG_SAMPLE_OBSERVED){
                    static const char *const names[]={"noerror","nxdomain","servfail","refused","other","unknown"};
                    J *r=object(&b);for(unsigned k=0;k<6;k++)integer(&b,r,names[k],true,sample->response[k]);
                    field(&b,q,"responses",r,true);
                    integer(&b,q,"records",true,sample->records);integer(&b,q,"cache_known",true,sample->cache_known);
                    integer(&b,q,"cache_hits",true,sample->cache_hits);integer(&b,q,"latency_known",true,sample->latency_known);
                    if(sample->latency_known)num(&b,q,"average_processing_ms",true,sample->average_ms);
                }
                field(&b,dns,"query_log_sample",q,true);
            }
            if(a->queries){
                num(&b,dns,"blocked_pct",true,100.0*(double)a->blocked/(double)a->queries);
                if(a->average_valid)num(&b,dns,"average_processing_ms",true,a->average_ms);
            }
        }
        field(&b,d,"adguard_stats",dns,true);num(&b,d,"adguard_stats_uptime_s",true,(double)a->source_ms/1000);
    }else if(s->dns.source_ms)str(&b,d,"adguard_stats_omitted","combined_byte_budget");
    field(&b,o,"detail",d,true);
    return finish(&b,o,14,out,cap,len);
}

bool nv_wire_services(const struct nv_meta *m,const struct nv_services *s,char *out,size_t cap,size_t *len){
    if(!meta_ok(m)||!s||m->source_ms!=(s->completed_ms?s->completed_ms:s->source_ms)||s->source_ms>m->source_ms||s->dns.source_ms>m->source_ms||s->dns.status>NV_AG_AUTH_REQUIRED||s->dns.queries>NV_JSON_INT_MAX||s->dns.blocked>s->dns.queries||
       (s->dns.status!=NV_AG_OBSERVED&&(s->dns.queries||s->dns.blocked||s->dns.average_valid))||
       (s->dns.average_valid&&(!s->dns.queries||!isfinite(s->dns.average_ms)||s->dns.average_ms<0||s->dns.average_ms>3600000))||s->firewall>NV_NFT_ABSENT||s->adblock>NV_ADBLOCK_TRANSITION)return false;
    if(s->dns.protection_present>7||s->dns.query_log>NV_AG_LOG_DISABLED||
       (s->dns.status!=NV_AG_OBSERVED&&(s->dns.protection_present||s->dns.query_log)))return false;
    for(unsigned i=0;i<3;i++){
        if((s->dns.protection_present&(1u<<i))?s->dns.protection[i]>s->dns.queries:s->dns.protection[i]!=0)return false;
    }
    const struct nv_ag_sample *sample=&s->dns.sample;
    if(sample->status>NV_AG_SAMPLE_OBSERVED||(sample->status&&s->dns.query_log!=NV_AG_LOG_ENABLED))return false;
    uint64_t responses=0;for(unsigned i=0;i<6;i++)responses+=sample->response[i];
    if(sample->status==NV_AG_SAMPLE_OBSERVED){
        if(sample->records>NV_AG_SAMPLE_LIMIT||responses!=sample->records||sample->cache_known>sample->records||
           sample->cache_hits>sample->cache_known||sample->latency_known>sample->records||
           !isfinite(sample->average_ms)||sample->average_ms<0||sample->average_ms>3600000||
           (!sample->latency_known&&sample->average_ms!=0))return false;
    }else if(responses||sample->records||sample->cache_known||sample->cache_hits||sample->latency_known||sample->average_ms!=0)return false;
    if(s->autorate.status>NV_AUTORATE_OBSERVED)return false;
    for(unsigned dir=0;dir<2;dir++){
        const uint32_t *r=s->autorate.rate[dir];
        if(s->autorate.status==NV_AUTORATE_OBSERVED){
            if(!r[0]||r[0]>r[1]||r[1]>r[2]||r[2]>1000000000u)return false;
        }else if(r[0]||r[1]||r[2])return false;
    }
    const struct nv_autorate_log *l=&s->autorate_log;
    if(l->status>NV_AL_OBSERVED||l->age_s>120)return false;
    for(unsigned d=0;d<2;d++){
        if(l->status==NV_AL_OBSERVED){
            if(s->flag[NV_SERVICE_CAKE_AUTORATE]!=NV_SERVICE_RUNNING||!l->shaper[d]||l->shaper[d]>1000000000u||l->achieved[d]>1000000000u||l->delay_count[d]>1000000u||l->delta_us[d]<-200000000||l->delta_us[d]>200000000)return false;
        }else if(l->age_s||l->shaper[d]||l->achieved[d]||l->delay_count[d]||l->delta_us[d])return false;
    }
    const struct nv_autorate_changes *ch=&s->autorate_changes;
    if(ch->status>NV_AL_OBSERVED||ch->age_s>120)return false;
    if(ch->status==NV_AL_OBSERVED){
        if(s->flag[NV_SERVICE_CAKE_AUTORATE]!=NV_SERVICE_RUNNING||!ch->count||ch->count>NV_AUTORATE_TAIL_LIMIT/7||!ch->last_rate_kbps||ch->last_rate_kbps>1000000000u)return false;
    }else if(ch->count||ch->age_s||ch->last_rate_kbps)return false;
    enum wire_result result=services_one(m,s,false,out,cap,len);
    return result==WIRE_OK||(result==WIRE_SIZE&&s->dns.source_ms&&
        services_one(m,s,true,out,cap,len)==WIRE_OK);
}

bool nv_wire_connectivity(const struct nv_meta *m,const struct nv_connectivity *c,char *out,size_t cap,size_t *len){
    if(!meta_ok(m)||!c||m->source_ms!=c->source_ms)return false;
    bool known=false;
    for(unsigned i=0;i<NV_PROBE_COUNT;i++){
        const struct nv_probe *p=&c->row[i];
        if(p->source_ms>c->source_ms||p->sent>2||p->received>p->sent||
           (!p->available&&(p->reachable||p->sent||p->received||p->have_latency||p->have_spread))||
           (p->available&&i<3&&(p->sent!=2||p->reachable!=(p->received>0)))||
           (i==3&&(p->sent||p->received||p->have_spread))||
           (p->have_latency&&(!p->reachable||!isfinite(p->latency_ms)||p->latency_ms<0))||
           (p->have_spread&&(p->received!=2||!isfinite(p->spread_ms)||p->spread_ms<0)))return false;
        known|=p->available;
    }
    if(c->disabled&&known)return false;
    struct builder b={.ok=true};
    J *o=base(&b,6,m,false,0,c->disabled?"skipped":known?"partial":"unavailable",true),*d=object(&b),*v=object(&b);
    if(c->disabled)str(&b,v,"reason","optional probes disabled");
    else{
        const char *const names[]={"ipv4","ipv6","gateway","dns"};
        for(unsigned i=0;i<NV_PROBE_COUNT;i++){
            const struct nv_probe *p=&c->row[i];J *row=object(&b);
            num(&b,row,"observation_uptime_s",true,(double)p->source_ms/1000);
            field(&b,row,"available",json_object_new_boolean(p->available),true);
            if(p->available){
                field(&b,row,"reachable",json_object_new_boolean(p->reachable),true);
                if(i<3){
                    integer(&b,row,"packets_sent",true,p->sent);integer(&b,row,"packets_received",true,p->received);
                    num(&b,row,"loss_pct",true,(double)(p->sent-p->received)*100/p->sent);
                }
                if(p->have_latency)num(&b,row,"latency_ms",true,p->latency_ms);
                if(p->have_spread)num(&b,row,"jitter_ms",true,p->spread_ms);
            }else str(&b,row,"reason","probe_failed_or_incomplete");
            field(&b,v,names[i],row,true);
        }
        str(&b,v,"interpretation","Reachability hints; ICMP may be filtered; DNS includes local caching; spread is max minus min of two successful replies.");
    }
    field(&b,d,"connectivity",v,true);num(&b,d,"connectivity_uptime_s",true,(double)c->source_ms/1000);
    field(&b,o,"detail",d,true);return finish(&b,o,6,out,cap,len)==WIRE_OK;
}

static const struct nv_irq_row *old_irq(const struct nv_hardware *old,const struct nv_irq_row *r){
    if(old&&old->irq.available)for(unsigned i=0;i<old->irq.count;i++)
        if(old->irq.row[i].irq==r->irq&&!strcmp(old->irq.row[i].action,r->action))return &old->irq.row[i];
    return NULL;
}
static bool hardware_ok(const struct nv_hardware *h){
    if(!h||!nv_kmem_ok(&h->memory)||h->source_ms>NV_SOURCE_TIME_MAX||h->completed_ms>NV_SOURCE_TIME_MAX||h->memory_ms>NV_SOURCE_TIME_MAX||h->irq.cpus>NV_IRQ_CPUS||h->irq.count>NV_IRQ_MAX||
       h->ct.rows>64||h->steering_count>NV_STEER_MAX||h->steering_count>h->steering_seen||h->freq_count>NV_FREQ_MAX||
       (h->irq.available!=(h->irq.cpus!=0))||(!h->irq.available&&h->irq.count)||
       (!h->steering_ok&&(h->steering_count||h->steering_seen))||
       (h->ct.complete&&(!h->ct.available||!h->ct.rows)))return false;
    for(unsigned i=0;i<h->irq.cpus;i++){
        if(h->irq.ids[i]>4095)return false;
        for(unsigned j=0;j<i;j++)if(h->irq.ids[i]==h->irq.ids[j])return false;
    }
    for(unsigned i=0;i<h->irq.count;i++){
        const struct nv_irq_row *r=&h->irq.row[i];
        if(r->irq>999999999||!nv_irq_action(r->action)||
           (r->affinity[0]&&!nv_steer_mask(r->affinity,sizeof r->affinity,true))||
           (r->effective[0]&&!nv_steer_mask(r->effective,sizeof r->effective,true)))return false;
        for(unsigned j=0;j<i;j++)if(h->irq.row[j].irq==r->irq)return false;
    }
    for(unsigned i=0;i<h->steering_count;i++){
        const struct nv_steer_row *r=&h->steering[i];
        size_t n=strnlen(r->queue,sizeof r->queue);
        if(!nv_route_name(r->name,sizeof r->name)||n<4||n>=sizeof r->queue||
           memcmp(r->queue,r->tx?"tx-":"rx-",3)||!nv_steer_mask(r->mask,sizeof r->mask,false))return false;
        for(size_t k=3;k<n;k++)if(r->queue[k]<'0'||r->queue[k]>'9')return false;
    }
    for(unsigned i=0;i<h->freq_count;i++){
        if(h->freq[i].id>999999)return false;
        for(unsigned k=0;k<3;k++)if(h->freq[i].value[k].present&&h->freq[i].value[k].value>NV_JSON_INT_MAX)return false;
    }
    for(unsigned i=0;i<NV_CT_EVENTS;i++)if(h->ct.count[i].present&&!h->ct.complete)return false;
    return true;
}
static void kernel_values(struct builder *b,J *o,const char *const *keys,const struct nv_value *v,unsigned count){
    for(unsigned i=0;i<count;i++)if(v[i].present)integer(b,o,keys[i],true,v[i].value);
}
static J *kernel_memory(struct builder *b,const struct nv_kernel_memory *m,bool full){
    J *o=object(b),*account=object(b),*kernel=object(b),*zones=array(b),*buddy=array(b),*swap=object(b),*zram=array(b),*sockets=object(b);
    if(m->page_kb.present)integer(b,o,"page_kb",true,m->page_kb.value);
    if(m->dt_ram.present)integer(b,o,"dt_ram_bytes",true,m->dt_ram.value);
    kernel_values(b,account,nv_kmem_account,m->account,NV_KMEM_ACCOUNT-1);
    if(m->account_complete)field(b,account,"counter_difference",json_object_new_int64(m->difference),true);
    kernel_values(b,kernel,nv_kmem_keys,m->kernel,NV_KMEM_KEYS);
    field(b,o,"accounting_kb",account,true);field(b,o,"kernel_kb",kernel,true);
    if(full){
        for(unsigned i=0;i<m->zones;i++){
            J *r=object(b);str(b,r,"zone",m->zone[i].name);kernel_values(b,r,nv_kmem_zone_keys,m->zone[i].field,7);append(b,zones,r);
        }
        for(unsigned i=0;i<m->buddies;i++){
            const struct nv_kmem_buddy *v=&m->buddy[i];J *r=object(b),*list=array(b);int largest=-1;
            for(unsigned j=0;j<v->orders;j++){if(v->blocks[j])largest=(int)j;append(b,list,json_object_new_uint64(v->blocks[j]));}
            str(b,r,"zone",v->name);field(b,r,"largest_order",json_object_new_int(largest),true);field(b,r,"blocks_by_order",list,true);append(b,buddy,r);
        }
        for(unsigned i=0;i<2;i++){
            bool slab=i==0;
            if(!(slab?m->slab_read:m->alloc_read))continue;
            J *list=array(b);unsigned count=slab?m->slabs:m->allocations;
            const struct nv_kmem_rank *rows=slab?m->slab:m->alloc;
            for(unsigned j=0;j<count;j++){
                J *r=object(b);str(b,r,"name",rows[j].name);integer(b,r,"allocated_bytes",true,rows[j].bytes);
                if(slab)integer(b,r,"active_object_bytes",true,rows[j].count);else counter(b,r,"allocations",true,rows[j].count);
                append(b,list,r);
            }
            field(b,o,slab?"slab":"allocinfo",list,true);
        }
        if(m->res_read){
            J *list=array(b);
            for(unsigned i=0;i<m->reservations;i++){
                const struct nv_kmem_reservation *v=&m->reservation[i];J *r=object(b);
                str(b,r,"name",v->name);if(v->id[0])str(b,r,"id",v->id);
                integer(b,r,"bytes",true,v->bytes);
                if(v->no_map)field(b,r,"no_map",json_object_new_boolean(true),true);
                if(v->reusable)field(b,r,"reusable",json_object_new_boolean(true),true);
                append(b,list,r);
            }
            field(b,o,"reservations",list,true);
        }
    }
    field(b,o,"zones",zones,true);field(b,o,"free_blocks",buddy,true);
    const char *const swap_keys[]={"total_kb","free_kb"};kernel_values(b,swap,swap_keys,m->swap,2);field(b,o,"swap",swap,true);
    const char *const zram_keys[]={"original_bytes","compressed_bytes","allocated_bytes","limit_bytes","peak_bytes"};
    for(unsigned i=0;i<m->zrams;i++){
        J *r=object(b);str(b,r,"name",m->zram[i].name);kernel_values(b,r,zram_keys,m->zram[i].field,5);append(b,zram,r);
    }
    field(b,o,"zram",zram,true);
    if(m->sockets[0][0].present)integer(b,sockets,"used",true,m->sockets[0][0].value);
    const char *const socknames[]={"TCP","UDP","UDPLITE","RAW","FRAG"};
    for(unsigned i=1;i<NV_KMEM_SOCKET_ROWS;i++){
        J *r=object(b);kernel_values(b,r,nv_kmem_socket_fields,m->sockets[i],NV_KMEM_SOCKET_FIELDS);
        if(r&&json_object_object_length(r))field(b,sockets,socknames[i-1],r,true);else if(r)json_object_put(r);
    }
    field(b,o,"sockets",sockets,true);return o;
}
static bool hardware_measured(const struct nv_hardware *h,bool steering,bool extras,bool full){
    if(h->irq.available||(steering&&h->steering_ok))return true;
    for(unsigned i=0;i<NV_CT_EVENTS;i++)if(h->ct.complete&&h->ct.count[i].present)return true;
    if(extras){
        if(nv_kmem_measured(&h->memory,full))return true;
        for(unsigned i=0;i<h->freq_count;i++)for(unsigned k=0;k<3;k++)if(h->freq[i].value[k].present)return true;
        for(unsigned i=0;i<NV_SOFTIRQ_TYPES;i++)if(h->softirq[i].present)return true;
    }
    return false;
}
static enum wire_result hardware_detail(const struct nv_meta *m,const struct nv_hardware *h,const struct nv_hardware *old,
    unsigned irq_limit,bool steering,bool extras,bool full,char *out,size_t cap,size_t *len){
    bool window=old&&old->irq.available&&h->irq.available&&h->source_ms>old->source_ms&&h->source_ms-old->source_ms<=7200000;
    struct builder b={.ok=true};
    J *o=base(&b,15,m,false,0,hardware_measured(h,steering,extras,full)?"partial":"unavailable",true),*d=object(&b),*irq=object(&b),*rows=array(&b);
    unsigned report=h->irq.count<irq_limit?h->irq.count:irq_limit;
    for(unsigned i=0;i<report;i++){
        const struct nv_irq_row *r=&h->irq.row[i],*before=old_irq(old,r);
        J *row=object(&b),*counts=array(&b),*delta=array(&b);
        integer(&b,row,"irq",true,r->irq);str(&b,row,"action",r->action);
        for(unsigned k=0;k<h->irq.cpus;k++){
            char text[21];int n=snprintf(text,sizeof text,"%" PRIu64,r->count[k]);
            if(n<1||(size_t)n>=sizeof text){b.ok=false;break;}
            append(&b,counts,json_object_new_string(text));
            bool have=false;uint64_t value=0;
            if(window&&before)for(unsigned j=0;j<old->irq.cpus;j++)if(old->irq.ids[j]==h->irq.ids[k]&&r->count[k]>=before->count[j]){
                value=r->count[k]-before->count[j];have=value<=NV_JSON_INT_MAX;break;
            }
            // JSON null is a valid array element; unlike append(), allow it.
            J *v=have?json_object_new_uint64(value):NULL;
            if((have&&!v)||!delta||json_object_array_add(delta,v)<0){if(v)json_object_put(v);b.ok=false;}
        }
        field(&b,row,"counts",counts,true);field(&b,row,"delta",delta,true);append(&b,rows,row);
    }
    field(&b,irq,"irq_rows",rows,true);
    if(h->irq.available){
        J *ids=array(&b);
        for(unsigned i=0;i<h->irq.cpus;i++)append(&b,ids,json_object_new_uint64(h->irq.ids[i]));
        integer(&b,irq,"irq_omitted",true,(uint64_t)h->irq.omitted+h->irq.count-report);
        integer(&b,irq,"irq_invalid",true,h->irq.invalid);integer(&b,irq,"irq_cpu_count",true,h->irq.cpus);
        num(&b,irq,"irq_window_s",window,window?(double)(h->source_ms-old->source_ms)/1000:0);
        field(&b,irq,"irq_cpu_ids",ids,true);
    }
    field(&b,d,"hardware",irq,true);
    J *ct=NULL;
    if(h->ct.available){
        ct=object(&b);J *counts=object(&b);
        integer(&b,ct,"cpu_rows",true,h->ct.rows);field(&b,ct,"complete",json_object_new_boolean(h->ct.complete),true);
        if(h->ct.complete)for(unsigned i=0;i<NV_CT_EVENTS;i++)if(h->ct.count[i].present)counter(&b,counts,nv_ct_names[i],true,h->ct.count[i].value);
        field(&b,ct,"counters",counts,true);
    }
    field(&b,d,"conntrack_events",ct,h->ct.available);num(&b,d,"hardware_uptime_s",true,(double)h->source_ms/1000);
    if(steering){
        J *s=object(&b),*irqs=array(&b),*queues=array(&b);
        if(h->steering_ok){
            for(unsigned i=0;i<h->irq.count;i++){
                const struct nv_irq_row *r=&h->irq.row[i];
                J *row=object(&b);integer(&b,row,"irq",true,r->irq);
                if(r->affinity[0])str(&b,row,"smp_affinity_list",r->affinity);
                if(r->effective[0])str(&b,row,"effective_affinity_list",r->effective);
                append(&b,irqs,row);
            }
            for(unsigned i=0;i<h->steering_count;i++){
                const struct nv_steer_row *r=&h->steering[i];J *row=object(&b);
                str(&b,row,"interface",r->name);str(&b,row,"queue",r->queue);str(&b,row,r->tx?"xps_cpus":"rps_cpus",r->mask);append(&b,queues,row);
            }
            integer(&b,s,"queue_files_seen",true,h->steering_seen);integer(&b,s,"queue_files_reported",true,h->steering_count);
        }else str(&b,s,"reason","unavailable_or_oversize");
        field(&b,s,"irqs",irqs,true);field(&b,s,"queues",queues,true);field(&b,d,"steering",s,true);
        num(&b,d,"steering_uptime_s",true,(double)h->source_ms/1000);
    }else str(&b,d,"steering_omitted","combined_byte_budget");
    if(extras){
        J *freq=array(&b),*soft=object(&b);
        const char *const keys[]={"scaling_cur_freq","scaling_min_freq","scaling_max_freq"};
        for(unsigned i=0;i<h->freq_count;i++){
            const struct nv_freq_row *r=&h->freq[i];J *row=object(&b);char name[16];
            int n=snprintf(name,sizeof name,"policy%u",r->id);
            if(n<=0||(size_t)n>=sizeof name){b.ok=false;break;}
            str(&b,row,"policy",name);
            for(unsigned k=0;k<3;k++)if(r->value[k].present)integer(&b,row,keys[k],true,r->value[k].value);
            append(&b,freq,row);
        }
        for(unsigned i=0;i<NV_SOFTIRQ_TYPES;i++)if(h->softirq[i].present)counter(&b,soft,nv_softirq_names[i],true,h->softirq[i].value);
        field(&b,d,"cpu_frequency",freq,true);field(&b,d,"cpu_softirq",soft,true);
        if(h->memory.captured){
            field(&b,d,"memory",kernel_memory(&b,&h->memory,full),true);
            if(!full)str(&b,d,"kernel_detail_omitted","combined_byte_budget");
        }
        num(&b,d,"diagnostic_uptime_s",true,(double)h->source_ms/1000);
        if(h->memory.captured)num(&b,d,"memory_uptime_s",true,(double)(h->memory_ms?h->memory_ms:h->source_ms)/1000);
    }else str(&b,d,"kernel_detail_omitted","combined_byte_budget");
    field(&b,o,"detail",d,true);
    return finish(&b,o,15,out,cap,len);
}
bool nv_wire_hardware(const struct nv_meta *m,const struct nv_hardware *h,const struct nv_hardware *old,char *out,size_t cap,size_t *len){
    if(!meta_ok(m)||!hardware_ok(h)||(old&&!hardware_ok(old))||(h->completed_ms?h->completed_ms:h->source_ms)!=m->source_ms||h->source_ms>m->source_ms||h->memory_ms>m->source_ms)return false;
    const unsigned limits[]={24,24,16,8,4,0};
    for(unsigned i=0;i<sizeof limits/sizeof limits[0];i++){
        enum wire_result r=hardware_detail(m,h,old,limits[i],i==0,i<4,i<2,out,cap,len);
        if(r==WIRE_OK)return true;
        if(r==WIRE_ERROR)return false;
    }
    return false;
}

static bool qrow_ok(const struct nv_qdisc_row *r){
    if(!nv_route_name(r->name,sizeof r->name)||r->handle>65535||r->kind>NV_QDISC_FQ_CODEL||
       r->attachment>NV_ATTACH_PARENT||r->rate>NV_RATE_AUTORATE||r->tin_count>NV_CAKE_TINS||
       !r->value[NV_Q_BYTES].present||!r->value[NV_Q_PACKETS].present||
       (r->kind==NV_QDISC_FQ_CODEL&&r->tin_count))return false;
    for(unsigned i=NV_Q_BANDWIDTH;i<NV_Q_FIELDS;i++)if(r->value[i].present&&r->value[i].value>NV_JSON_INT_MAX)return false;
    for(unsigned i=0;i<r->tin_count;i++)for(unsigned k=NV_T_AVG;k<NV_T_FIELDS;k++)
        if(r->tin[i].value[k].present&&r->tin[i].value[k].value>UINT32_MAX)return false;
    return true;
}
static void qidentity(struct builder *b,J *row,const struct nv_qdisc_row *r){
    char handle[16];int n=snprintf(handle,sizeof handle,"%x:",r->handle);
    if(n<=0||(size_t)n>=sizeof handle){b->ok=false;return;}
    str(b,row,"interface",r->name);str(b,row,"handle",handle);
}
static J *qdisc_row(struct builder *b,const struct nv_qdisc_row *r){
    static const char *const keys[]={"bytes","packets","drops","overlimits","requeues","backlog_bytes","backlog_packets","ecn_marks"};
    static const char *const attachment[]={"unknown","root","parent"};
    static const char *const mode[]={"unknown","limited","unlimited","kernel_autorate_ingress"};
    J *o=object(b);qidentity(b,o,r);
    str(b,o,"kind",r->kind==NV_QDISC_CAKE?"cake":"fq_codel");str(b,o,"attachment",attachment[r->attachment]);
    for(unsigned i=0;i<NV_Q_BANDWIDTH;i++)counter(b,o,keys[i],r->value[i].present,r->value[i].value);
    integer(b,o,"bandwidth_bps",r->value[NV_Q_BANDWIDTH].present,r->value[NV_Q_BANDWIDTH].value);
    str(b,o,"rate_mode",mode[r->rate]);
    integer(b,o,"capacity_estimate_bps",r->value[NV_Q_CAPACITY].present,r->value[NV_Q_CAPACITY].value);
    num(b,o,"max_tin_avg_delay_ms",r->value[NV_Q_AVG].present,(double)r->value[NV_Q_AVG].value/1000);
    num(b,o,"max_tin_peak_delay_ms",r->value[NV_Q_PEAK].present,(double)r->value[NV_Q_PEAK].value/1000);
    return o;
}
static J *tin_row(struct builder *b,const struct nv_qdisc_row *r){
    static const char *const keys[]={"packets","bytes","drops","ecn_marks"};
    static const char *const names3[]={"Bulk","Best Effort","Voice"};
    static const char *const names4[]={"Bulk","Best Effort","Video","Voice"};
    J *o=object(b),*a=array(b);qidentity(b,o,r);
    for(unsigned i=0;i<r->tin_count;i++){
        J *t=object(b);char name[16];int n=snprintf(name,sizeof name,"Tin %u",i);
        if(n<=0||(size_t)n>=sizeof name){b->ok=false;break;}
        str(b,t,"name",r->tin_count==3?names3[i]:r->tin_count==4?names4[i]:name);
        for(unsigned k=0;k<NV_T_AVG;k++)if(r->tin[i].value[k].present)counter(b,t,keys[k],true,r->tin[i].value[k].value);
        if(r->tin[i].value[NV_T_AVG].present)num(b,t,"avg_delay_ms",true,(double)r->tin[i].value[NV_T_AVG].value/1000);
        if(r->tin[i].value[NV_T_PEAK].present)num(b,t,"peak_delay_ms",true,(double)r->tin[i].value[NV_T_PEAK].value/1000);
        append(b,a,t);
    }
    field(b,o,"tins",a,true);return o;
}
static enum wire_result qdisc_detail(unsigned code,const struct nv_meta *m,const struct nv_qdiscs *q,
    const struct nv_qdisc_row *const *rows,unsigned retained,char *out,size_t cap,size_t *len){
    static const char *const status[]={"unavailable","query_failed","observed","oversize"};
    unsigned total=code==8?q->count:q->tin_count;
    bool oversize=total&&!retained;
    bool observed=q->status==NV_QDISC_OBSERVED&&!oversize;
    struct builder b={.ok=true};J *o=base(&b,code,m,false,0,observed?"partial":"unavailable",true),*d=object(&b);
    if(code==8){
        J *a=observed?array(&b):NULL;
        if(observed)for(unsigned i=0;i<retained;i++)append(&b,a,qdisc_row(&b,rows[i]));
        field(&b,d,"qdiscs",a,observed);str(&b,d,"qdisc_status",status[oversize?NV_QDISC_OVERSIZE:q->status]);
        if(observed)field(&b,d,"qdisc_incomplete",json_object_new_boolean(q->incomplete||retained<total),true);
        num(&b,d,"qdisc_uptime_s",true,(double)q->source_ms/1000);
    }else{
        J *t=NULL;
        if(observed){
            t=object(&b);J *a=array(&b);
            for(unsigned i=0;i<retained;i++)append(&b,a,tin_row(&b,rows[i]));
            field(&b,t,"queues",a,true);integer(&b,t,"queue_count",true,q->tin_total);integer(&b,t,"reported_count",true,retained);
        }
        field(&b,d,"cake_tins",t,observed);num(&b,d,"cake_tins_uptime_s",true,(double)q->source_ms/1000);
    }
    field(&b,o,"detail",d,true);return finish(&b,o,code,out,cap,len);
}
bool nv_wire_qdiscs(unsigned code,const struct nv_meta *m,const struct nv_qdiscs *q,char *out,size_t cap,size_t *len){
    if((code!=8&&code!=9)||!meta_ok(m)||!q||q->source_ms!=m->source_ms||q->status>NV_QDISC_OVERSIZE||
       q->count>NV_QDISC_MAX||q->tin_count>NV_CAKE_QUEUES||q->tin_count>q->tin_total||
       (q->status!=NV_QDISC_OBSERVED&&(q->count||q->tin_count||q->tin_total)))return false;
    for(unsigned i=0;i<q->count;i++)if(!qrow_ok(&q->row[i]))return false;
    for(unsigned i=0;i<q->tin_count;i++)if(!qrow_ok(&q->tin[i])||!q->tin[i].tin_count)return false;
    const struct nv_qdisc_row *rows[NV_QDISC_MAX]={0};
    unsigned count=code==8?q->count:q->tin_count;
    for(unsigned i=0;i<count;i++)rows[i]=code==8?&q->row[i]:&q->tin[i];
    enum wire_result result=qdisc_detail(code,m,q,rows,count,out,cap,len);
    while(result==WIRE_SIZE&&count){
        unsigned drop=--count;
        // Keep CAKE shapers ahead of other qdiscs when the SQM payload must shrink.
        if(code==8){
            while(drop&&rows[drop]->kind==NV_QDISC_CAKE)drop--;
            if(rows[drop]->kind==NV_QDISC_CAKE)drop=count;
            memmove(&rows[drop],&rows[drop+1],(count-drop)*sizeof rows[0]);
        }
        result=qdisc_detail(code,m,q,rows,count,out,cap,len);
    }
    return result==WIRE_OK;
}

/* Wi-Fi snapshots are private typed replies, never raw station dumps. */
static bool wifi_id(const char id[33]){
    if(id[32])return false;
    for(unsigned i=0;i<32;i++)if(!((id[i]>='a'&&id[i]<='f')||(id[i]>='0'&&id[i]<='9')))return false;
    return true;
}
static bool wifi_phy(const char *s,size_t cap){
    size_t n=strnlen(s,cap);
    if(n==cap)return false;
    if(!n)return true;
    // The capture helper builds the fixed format; reject any other
    // character here as an independent privacy fence.
    if(strncmp(s,"HT/MCS",6)&&strncmp(s,"VHT/MCS",7)&&strncmp(s,"HE/MCS",6)&&strncmp(s,"EHT/MCS",7))return false;
    for(size_t i=0;i<n;i++)if(!strchr("HTVE/MCSN0123456789+MHzGIshort-",s[i]))return false;
    return true;
}
static bool wifi_ok(const struct nv_wifi *w){
    if(!w||w->radios>NV_WIFI_RADIOS||w->clients>NV_WIFI_CLIENTS||(!w->available&&(w->radios||w->clients))||w->country[2])return false;
    if(w->country[0]&&(!(w->country[0]>='A'&&w->country[0]<='Z')||!(w->country[1]>='A'&&w->country[1]<='Z')))return false;
    unsigned total=0;
    for(unsigned i=0;i<w->radios;i++){
        const struct nv_wifi_radio *r=&w->radio[i];
        if(!nv_route_name(r->name,sizeof r->name)||!r->index||r->stations>256||r->signal_samples>r->stations||
           r->signal_sum>0||r->signal_sum< -(int)(r->signal_samples*127)||r->first!=total||r->clients>r->stations||
           r->clients>w->clients-total||r->station_ms>w->source_ms||r->survey_ms>w->source_ms||
           (!r->stations_available&&(r->stations||r->clients||r->signal_samples))||
           (r->noise_present&&(r->noise< -127||r->noise>0)))return false;
        for(unsigned j=0;j<i;j++)if(w->radio[j].index==r->index||!strcmp(w->radio[j].name,r->name))return false;
        for(unsigned j=0;j<r->clients;j++){
            const struct nv_wifi_station *s=&w->station[r->first+j];
            if(!wifi_id(s->id)||(s->signal_present&&(s->signal< -127||s->signal>0))||(s->connected.present&&s->connected.value>UINT32_MAX)||s->wide>3||
               !wifi_phy(s->phy[0],sizeof s->phy[0])||!wifi_phy(s->phy[1],sizeof s->phy[1]))return false;
            for(unsigned k=0;k<2;k++)if(s->rate[k].present&&s->rate[k].value>1000000)return false;
            for(unsigned k=0;k<j;k++)if(!strcmp(w->station[r->first+k].id,s->id))return false;
        }
        total+=r->clients;
    }
    return total==w->clients;
}
static const struct nv_wifi_radio *wifi_previous_radio(const struct nv_wifi *old,const struct nv_wifi_radio *r){
    if(old&&old->available)for(unsigned i=0;i<old->radios;i++){
        const struct nv_wifi_radio *p=&old->radio[i];
        if(p->index==r->index&&!strcmp(p->name,r->name))return p;
    }
    return NULL;
}
static void wifi_delta(struct builder *b,J *o,const struct nv_wifi_station *s,const struct nv_wifi *old,
    const struct nv_wifi_radio *r,const struct nv_wifi_radio *p){
    if(!p||!p->stations_available||!s->connected.present||!r->station_ms||!p->station_ms||
       r->station_ms<=p->station_ms||r->station_ms-p->station_ms>1800000)return;
    const struct nv_wifi_station *v=NULL;
    for(unsigned i=0;i<p->clients;i++)if(!strcmp(old->station[p->first+i].id,s->id)){v=&old->station[p->first+i];break;}
    if(!v||!v->connected.present||v->connected.value<3||s->connected.value<v->connected.value)return;
    uint64_t dt=r->station_ms-p->station_ms,age=(s->connected.value-v->connected.value)*1000;
    if((dt>age?dt-age:age-dt)>2000)return;
    static const char *const names[]={"rx_bytes_delta","tx_bytes_delta","tx_retries_delta","tx_failed_delta"};
    uint64_t values[NV_WIFI_COUNTERS]={0};unsigned mask=0;
    for(unsigned i=0;i<NV_WIFI_COUNTERS;i++)if(s->counter[i].present&&v->counter[i].present){
        // A decrease in any observed counter invalidates the entire
        // station interval. Never infer a wrap or bridge width changes.
        if(s->counter[i].value<v->counter[i].value)return;
        if((s->wide^v->wide)&(1u<<i))continue;
        values[i]=s->counter[i].value-v->counter[i].value;
        if(values[i]<=NV_JSON_INT_MAX)mask|=1u<<i;
    }
    if(!mask)return;
    num(b,o,"interval_s",true,(double)dt/1000);
    for(unsigned i=0;i<NV_WIFI_COUNTERS;i++)if(mask&(1u<<i))counter(b,o,names[i],true,values[i]);
}
static enum wire_result wifi_wire(const struct nv_meta *m,const struct nv_wifi *w,const struct nv_wifi *old,bool clients,char *out,size_t cap,size_t *len){
    struct builder b={.ok=true};J *o=base(&b,7,m,false,0,w->available?"partial":"unavailable",true);
    J *d=object(&b),*wifi=object(&b),*radios=array(&b);
    field(&b,wifi,"available",json_object_new_boolean(w->available),true);
    unsigned phy=0;
    if(w->available){
        field(&b,wifi,"interfaces_complete",json_object_new_boolean(w->interfaces_complete),true);
        if(w->country[0])str(&b,wifi,"country",w->country);
        for(unsigned i=0;i<w->radios;i++){
            const struct nv_wifi_radio *r=&w->radio[i],*p=wifi_previous_radio(old,r);
            J *row=object(&b),*a=array(&b),*survey=object(&b);
            str(&b,row,"name",r->name);field(&b,row,"stations_available",json_object_new_boolean(r->stations_available),true);
            if(r->frequency)integer(&b,row,"frequency",true,r->frequency);
            if(r->width)integer(&b,row,"width_mhz",true,r->width);
            if(r->stations_available){
                integer(&b,row,"stations",true,r->stations);integer(&b,row,"signal_samples",true,r->signal_samples);
                // Derive completeness from the emitted rows, not just the
                // capture cap: missing privacy salt and byte-budget retry
                // also omit client details without invalidating totals.
                field(&b,row,"clients_complete",json_object_new_boolean((clients?r->clients:0)==r->stations),true);
                if(r->signal_samples)num(&b,row,"signal_avg_dbm",true,(double)r->signal_sum/r->signal_samples);
            }
            if(clients)for(unsigned j=0;j<r->clients;j++){
                const struct nv_wifi_station *s=&w->station[r->first+j];J *c=object(&b);
                static const char *const keys[]={"rx_bytes","tx_bytes","tx_retries","tx_failed"};
                str(&b,c,"client_id",s->id);
                if(s->signal_present)num(&b,c,"signal_dbm",true,s->signal);
                for(unsigned k=0;k<NV_WIFI_COUNTERS;k++)if(s->counter[k].present)counter(&b,c,keys[k],true,s->counter[k].value);
                if(s->connected.present)counter(&b,c,"connected_s",true,s->connected.value);
                if(s->rate[0].present)num(&b,c,"rx_rate_mbps",true,(double)s->rate[0].value/10);
                if(s->rate[1].present)num(&b,c,"tx_rate_mbps",true,(double)s->rate[1].value/10);
                if(phy<NV_WIFI_PHY&&(s->phy[0][0]||s->phy[1][0])){
                    if(s->phy[0][0])str(&b,c,"rx_phy",s->phy[0]);
                    if(s->phy[1][0])str(&b,c,"tx_phy",s->phy[1]);
                    phy++;
                }
                wifi_delta(&b,c,s,old,r,p);append(&b,a,c);
            }
            if(r->survey_frequency){
                integer(&b,survey,"frequency",true,r->survey_frequency);
                if(r->active.present)counter(&b,survey,"active_ms",true,r->active.value);
                if(r->busy.present)counter(&b,survey,"busy_ms",true,r->busy.value);
                if(r->noise_present)num(&b,survey,"noise_dbm",true,r->noise);
                if(p&&p->survey_frequency==r->survey_frequency&&r->survey_ms>p->survey_ms&&p->survey_ms&&r->survey_ms-p->survey_ms<=1800000&&
                   r->active.present&&r->busy.present&&p->active.present&&p->busy.present&&r->busy.value<=r->active.value&&p->busy.value<=p->active.value&&
                   r->active.value>p->active.value&&r->busy.value>=p->busy.value){
                    uint64_t active=r->active.value-p->active.value,busy=r->busy.value-p->busy.value;
                    if(busy<=active){
                        num(&b,survey,"window_s",true,(double)(r->survey_ms-p->survey_ms)/1000);
                        num(&b,survey,"interval_busy_pct",true,100.0*(double)busy/(double)active);
                    }
                }
            }
            field(&b,row,"clients",a,true);field(&b,row,"survey",survey,true);append(&b,radios,row);
        }
        integer(&b,wifi,"phy_detail_limit",true,NV_WIFI_PHY);integer(&b,wifi,"phy_detail_reported",true,phy);
        if(!clients)str(&b,wifi,"client_detail_omitted","byte_budget");
    }
    field(&b,wifi,"radios",radios,true);field(&b,d,"wifi",wifi,true);
    num(&b,d,"wifi_uptime_s",true,(double)w->source_ms/1000);field(&b,o,"detail",d,true);
    return finish(&b,o,7,out,cap,len);
}
bool nv_wire_wifi(const struct nv_meta *m,const struct nv_wifi *w,const struct nv_wifi *old,char *out,size_t cap,size_t *len){
    if(!meta_ok(m)||!wifi_ok(w)||(old&&!wifi_ok(old))||w->source_ms!=m->source_ms)return false;
    enum wire_result r=wifi_wire(m,w,old,true,out,cap,len);
    return r==WIRE_OK||(r==WIRE_SIZE&&wifi_wire(m,w,old,false,out,cap,len)==WIRE_OK);
}
