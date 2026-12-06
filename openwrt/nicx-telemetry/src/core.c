#include "core.h"
#include <limits.h>
#include <string.h>

#define PROC_STAT_LIMIT (128u*1024u)
#define MEMINFO_LIMIT (32u*1024u)
struct span {const char *p;size_t n;};
static bool space(char c){return c==' '||c=='\t'||c=='\r';}
static struct span token(struct span *s) {
    while(s->n&&space(*s->p)){s->p++;s->n--;}
    size_t n=0;
    while(n<s->n&&!space(s->p[n]))n++;
    struct span t={s->p,n};s->p+=n;s->n-=n;return t;
}
static bool equal(struct span s,const char *word){
    size_t n=strlen(word);return s.n==n&&!memcmp(s.p,word,n);
}
static struct span line(struct span *s){
    size_t n=0;while(n<s->n&&s->p[n]!='\n')n++;
    struct span r={s->p,n};size_t consumed=n+(n<s->n?1u:0u);
    s->p+=consumed;s->n-=consumed;return r;
}
bool nv_decimal_u64(const char *text,size_t len,uint64_t *out){
    if(!text||!out||!len||len>20||(*text=='0'&&len>1))return false;
    uint64_t v=0;
    for(size_t i=0;i<len;i++){
        char ch=text[i];if(ch<'0'||ch>'9')return false;
        uint64_t d=(uint64_t)(ch-'0');
        if(v>(UINT64_MAX-d)/10)return false;
        v=v*10+d;
    }
    *out=v;return true;
}
static bool number(struct span t,uint64_t *v){return nv_decimal_u64(t.p,t.n,v);}
static bool add(uint64_t a,uint64_t b,uint64_t *v){
    if(a>UINT64_MAX-b)return false;
    *v=a+b;return true;
}
static bool input_ok(const char *text,size_t len,size_t cap){
    return text&&len&&len<=cap&&!memchr(text,0,len);
}
static const struct nv_cpu_row *cpu_find(const struct nv_cpu_snapshot *s,int32_t id){
    for(size_t i=0;i<s->count;i++)if(s->rows[i].id==id)return &s->rows[i];
    return NULL;
}
bool nv_cpu_parse(const char *text,size_t len,uint64_t source_ms,struct nv_cpu_snapshot *out){
    if(!out||source_ms>NV_SOURCE_TIME_MAX||!input_ok(text,len,PROC_STAT_LIMIT))return false;
    static const char *const keys[]={"ctxt","intr","softirq","procs_running","procs_blocked","processes"};
    struct nv_cpu_snapshot snap={.source_ms=source_ms};
    bool scheduler_seen[NV_CPU_SCHEDULER]={0};
    int32_t bad_cores[NV_CPU_MAX];size_t bad_count=0;
    struct span input={text,len};
    while(input.n){
        struct span l=line(&input),key=token(&l);
        if(key.n>=3&&!memcmp(key.p,"cpu",3)){
            int32_t id=-1;
            if(key.n>3){
                uint64_t core;
                if(key.n>9||!nv_decimal_u64(key.p+3,key.n-3,&core)||core>999999)return false;
                id=(int32_t)core;
            }
            struct nv_cpu_row row={.id=id};bool valid=true;
            for(size_t i=0;i<NV_CPU_MODES;i++)if(!number(token(&l),&row.ticks[i]))valid=false;
            const struct nv_cpu_row *prior=cpu_find(&snap,id);
            // The aggregate row is mandatory; neither missing nor ambiguous
            // total ticks can establish meaningful overall utilization.
            if(id<0){
                if(!valid||prior)return false;
            }else{
                bool poisoned=false;
                for(size_t i=0;i<bad_count;i++)if(bad_cores[i]==id)poisoned=true;
                if(!valid||prior||poisoned){
                    snap.incomplete=true;
                    if(!poisoned){
                        if(bad_count==NV_CPU_MAX)return false;
                        bad_cores[bad_count++]=id;
                    }
                    // A duplicate invalidates even an earlier valid row;
                    // a later good duplicate must never restore it.
                    if(prior){
                        size_t i=(size_t)(prior-snap.rows);
                        memmove(snap.rows+i,snap.rows+i+1,(snap.count-i-1)*sizeof snap.rows[0]);
                        snap.count--;
                    }
                    continue;
                }
            }
            if(snap.count>=NV_CPU_MAX)return false;
            snap.rows[snap.count++]=row;
            continue;
        }
        for(size_t i=0;i<NV_CPU_SCHEDULER;i++)if(equal(key,keys[i])){
            uint64_t v;
            // Scheduler counters are independent of CPU tick rows. A bad
            // or repeated counter must not invalidate otherwise valid ticks.
            if(scheduler_seen[i]||!number(token(&l),&v)){
                snap.scheduler_present[i]=false;snap.scheduler[i]=0;
            }else{snap.scheduler[i]=v;snap.scheduler_present[i]=true;}
            scheduler_seen[i]=true;break;
        }
    }
    if(!cpu_find(&snap,-1))return false;
    *out=snap;return true;
}
static bool cpu_snapshot_ok(const struct nv_cpu_snapshot *s){
    if(!s||!s->count||s->count>NV_CPU_MAX||s->source_ms>NV_SOURCE_TIME_MAX)return false;
    bool aggregate=false;
    for(size_t i=0;i<s->count;i++){
        int32_t id=s->rows[i].id;
        if(id< -1||id>999999)return false;
        if(id==-1)aggregate=true;
        for(size_t j=0;j<i;j++)if(s->rows[j].id==id)return false;
    }
    return aggregate;
}
static struct nv_cpu_delta cpu_delta(const struct nv_cpu_row *old,const struct nv_cpu_row *now){
    struct nv_cpu_delta d={0};
    if(!old||!now)return d;
    uint64_t delta[NV_CPU_MODES],total=0;
    for(size_t i=0;i<NV_CPU_MODES;i++){
        if(now->ticks[i]<old->ticks[i])return d;
        delta[i]=now->ticks[i]-old->ticks[i];
        if(i<8&&!add(total,delta[i],&total))return d;
    }
    if(!total||delta[0]<delta[8]||delta[1]<delta[9])return d;
    uint64_t busy=total-delta[3]-delta[4];
    delta[0]-=delta[8];delta[1]-=delta[9];
    d.valid=true;d.busy=100.0*((double)busy/(double)total);
    for(size_t i=0;i<NV_CPU_MODES;i++)d.modes[i]=100.0*((double)delta[i]/(double)total);
    return d;
}
bool nv_cpu_measure(const struct nv_cpu_snapshot *previous,const struct nv_cpu_snapshot *current,
    struct nv_cpu_measurement *out){
    if(!out||!cpu_snapshot_ok(current)||(previous&&!cpu_snapshot_ok(previous)))return false;
    struct nv_cpu_measurement m={.end_ms=current->source_ms,.observed_cores=current->count-1};
    bool comparable=previous&&current->source_ms>previous->source_ms;
    m.interval_valid=comparable;
    if(comparable)m.start_ms=previous->source_ms;
    bool same=comparable&&previous->count==current->count&&!previous->incomplete&&!current->incomplete;
    for(size_t i=0;i<current->count;i++){
        const struct nv_cpu_row *row=&current->rows[i];
        const struct nv_cpu_row *old=comparable?cpu_find(previous,row->id):NULL;
        if(!old)same=false;
        if(row->id<0)continue;
        if(m.reported_cores<NV_CPU_REPORT_MAX){
            size_t j=m.reported_cores++;
            m.cores[j].id=row->id;
            m.cores[j].value=cpu_delta(old,row);
        }
    }
    // Topology change invalidates aggregate, while individual surviving
    // cores may retain meaningful measurements, matching shell semantics.
    if(same)m.aggregate=cpu_delta(cpu_find(previous,-1),cpu_find(current,-1));
    *out=m;return true;
}
bool nv_memory_parse(const char *text,size_t len,struct nv_memory *out){
    static const char *const keys[]={"MemTotal:","MemAvailable:","MemFree:","Cached:","Slab:","SReclaimable:","SUnreclaim:"};
    if(!out||!input_ok(text,len,MEMINFO_LIMIT))return false;
    struct nv_memory m={0};struct span input={text,len};
    bool seen[NV_MEM_FIELDS]={0},invalid=false;
    while(input.n){
        struct span l=line(&input),key=token(&l);
        for(size_t i=0;i<NV_MEM_FIELDS;i++)if(equal(key,keys[i])){
            uint64_t v;
            // A malformed or ambiguous row cannot establish this field, but
            // independently measured siblings remain useful. Once seen, a
            // duplicate cannot restore a field even if its value is valid.
            if(seen[i]||!number(token(&l),&v)||v>NV_JSON_INT_MAX||
               !equal(token(&l),"kB")||token(&l).n){
                m.present[i]=false;m.value[i]=0;invalid=true;
            }else{m.present[i]=true;m.value[i]=v;}
            seen[i]=true;break;
        }
    }
    if(invalid){
        bool any=false;
        for(size_t i=0;i<NV_MEM_FIELDS;i++)any|=m.present[i];
        if(!any)return false;
    }
    if(!m.present[NV_MEM_TOTAL]||!m.value[NV_MEM_TOTAL]){
        m.present[NV_MEM_TOTAL]=false;m.present[NV_MEM_AVAILABLE]=false;
    }else if(m.present[NV_MEM_AVAILABLE]&&m.value[NV_MEM_AVAILABLE]>m.value[NV_MEM_TOTAL])
        m.present[NV_MEM_AVAILABLE]=false;
    *out=m;return true;
}
static struct span trim(struct span s){
    while(s.n&&(space(s.p[0])||s.p[0]=='\n')){s.p++;s.n--;}
    while(s.n&&(space(s.p[s.n-1])||s.p[s.n-1]=='\n'))s.n--;
    return s;
}
bool nv_temperature_parse(const char *text,size_t len,double *celsius){
    if(!celsius||!input_ok(text,len,64))return false;
    struct span s=trim((struct span){text,len});bool neg=s.n&&*s.p=='-';
    if(neg){s.p++;s.n--;}
    uint64_t v;if(!number(s,&v)||v>(neg?100000u:200000u))return false;
    *celsius=(neg?-1.0:1.0)*(double)v/1000.0;return true;
}
bool nv_load1_parse(const char *text,size_t len,double *load){
    if(!load||!input_ok(text,len,256))return false;
    struct span s=line(&(struct span){text,len});struct span x=token(&s);
    if(!x.n||x.n>32)return false;
    size_t dot=0;while(dot<x.n&&x.p[dot]!='.')dot++;
    uint64_t whole;if(!nv_decimal_u64(x.p,dot,&whole)||whole>NV_JSON_INT_MAX)return false;
    double v=(double)whole;
    if(dot<x.n){
        if(dot+1==x.n)return false;
        double scale=0.1;
        for(size_t i=dot+1;i<x.n;i++){
            char ch=x.p[i];if(ch<'0'||ch>'9')return false;
            v+=(double)(ch-'0')*scale;scale*=0.1;
        }
    }
    *load=v;return true;
}
static bool name_ok(const char name[16]){
    size_t n=0;while(n<16&&name[n])n++;
    if(!n||n==16||!strcmp(name,".")||!strcmp(name,".."))return false;
    for(size_t i=0;i<n;i++){
        char c=name[i];
        if(!((c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||
             c=='_'||c=='.'||c==':'||c=='-'))return false;
    }
    return true;
}
static bool logical_valid(const char *p){
    const char *end=memchr(p,0,NV_LOGICAL_IFACE_BYTES);
    if(!end||end==p||!strcmp(p,"lan"))return false;
    size_t n=(size_t)(end-p);
    for(size_t i=0;i<n;i++){
        char c=p[i];
        if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='_'||(i&&c=='-')))return false;
    }
    return true;
}
static bool scope_valid(const char *p){
    if(memchr(p,0,NV_SCOPE_ID_BYTES)!=p+39||memcmp(p,"uplink:",7))return false;
    for(unsigned i=7;i<39;i++)if(!((p[i]>='a'&&p[i]<='f')||(p[i]>='0'&&p[i]<='9')))return false;
    return true;
}
bool nv_uplink_config_valid(const struct nv_uplink_config *c){
    if(!c||c->count>NV_UPLINK_MAX||(!c->enabled&&c->count))return false;
    for(size_t i=0;i<c->count;i++){
        const struct nv_uplink_scope *v=&c->scopes[i];
        if(!logical_valid(v->interface)||!scope_valid(v->id))return false;
        for(size_t j=0;j<i;j++)if(!strcmp(v->interface,c->scopes[j].interface)||!strcmp(v->id,c->scopes[j].id))return false;
    }
    return true;
}
bool nv_uplink_config_equal(const struct nv_uplink_config *a,const struct nv_uplink_config *b){
    if(!nv_uplink_config_valid(a)||!nv_uplink_config_valid(b)||a->enabled!=b->enabled||a->count!=b->count)return false;
    for(size_t i=0;i<a->count;i++)if(strcmp(a->scopes[i].interface,b->scopes[i].interface)||strcmp(a->scopes[i].id,b->scopes[i].id))return false;
    return true;
}
bool nv_link_role_valid(const struct nv_uplink_config *c,enum nv_role role){
    if(!nv_uplink_config_valid(c))return false;
    if(role==NV_LAN)return true;
    return c->enabled?role>=NV_UPLINK0&&(size_t)(role-NV_UPLINK0)<c->count:role==NV_WAN||role==NV_USBWAN;
}
static bool links_ok(const struct nv_links *s){
    if(!s||s->count>NV_LINK_MAX||s->source_ms>NV_SOURCE_TIME_MAX||!nv_uplink_config_valid(&s->uplinks))return false;
    for(size_t i=0;i<s->count;i++){
        const struct nv_link *r=&s->rows[i];
        if(!nv_link_role_valid(&s->uplinks,r->role)||!name_ok(r->name)||
           !r->ifindex||r->ifindex>INT32_MAX)return false;
        for(size_t j=0;j<i;j++){
            const struct nv_link *p=&s->rows[j];
            if(r->role==p->role||r->ifindex==p->ifindex||!strcmp(r->name,p->name))return false;
        }
    }
    return true;
}
static bool identity(const struct nv_link *a,const struct nv_link *b){
    return a->role==b->role&&!strcmp(a->name,b->name)&&a->ifindex==b->ifindex&&
        a->iflink_known==b->iflink_known&&(!a->iflink_known||a->iflink==b->iflink)&&
        a->carrier_known==b->carrier_known&&(!a->carrier_known||a->carrier_changes==b->carrier_changes);
}
bool nv_traffic_measure(const struct nv_links *previous,const struct nv_links *current,struct nv_traffic *out){
    if(!out||!links_ok(current)||(previous&&!links_ok(previous)))return false;
    struct nv_traffic t={.end_ms=current->source_ms,.count=current->count};
    if(!previous||!nv_uplink_config_equal(&previous->uplinks,&current->uplinks)||current->source_ms<=previous->source_ms||
       current->source_ms-previous->source_ms>3600000){*out=t;return true;}
    t.sample_interval_valid=true;t.start_ms=previous->source_ms;
    bool complete=current->discovery_complete&&previous->discovery_complete;
    unsigned before=0,after=0,observed=0;
    bool rx_overflow=false,tx_overflow=false;
    for(size_t i=0;i<previous->count;i++)if(previous->rows[i].role!=NV_LAN)before++;
    for(size_t i=0;i<current->count;i++){
        const struct nv_link *r=&current->rows[i];
        bool uplink=r->role!=NV_LAN;
        if(uplink)after++;
        const struct nv_link *old=NULL;
        for(size_t j=0;j<previous->count;j++)if(identity(r,&previous->rows[j])){old=&previous->rows[j];break;}
        if(!old||r->rx<old->rx||r->tx<old->tx){if(uplink)complete=false;continue;}
        struct nv_link_delta d={true,r->rx-old->rx,r->tx-old->tx};
        t.rows[i]=d;
        if(uplink){
            t.interval_valid=true;
            observed++;
            uint64_t sum;
            if(!rx_overflow&&add(t.rx,d.rx,&sum))t.rx=sum;else rx_overflow=true;
            if(!tx_overflow&&add(t.tx,d.tx,&sum))t.tx=sum;else tx_overflow=true;
        }
    }
    bool membership=current->uplinks.enabled?
        observed==current->uplinks.count&&current->uplinks.count>0:
        complete&&before==after&&after>0&&t.interval_valid;
    if(current->uplinks.enabled){
        t.rx_valid=membership&&!rx_overflow;t.tx_valid=membership&&!tx_overflow;
        t.combined_valid=t.rx_valid&&t.tx_valid;
    }else{
        t.combined_valid=membership&&!rx_overflow&&!tx_overflow;
        t.rx_valid=t.tx_valid=t.combined_valid;
    }
    if(!t.rx_valid)t.rx=0;
    if(!t.tx_valid)t.tx=0;
    *out=t;return true;
}

static bool to_kb(uint64_t blocks,uint64_t bytes,uint64_t *out){
    if(!bytes||blocks>UINT64_MAX/bytes)return false;
    uint64_t v=blocks*bytes;
    // df -k semantics: round up to a 1024-byte unit.
    uint64_t kb=v/1024+(v%1024!=0);
    if(kb>NV_JSON_INT_MAX)return false;
    *out=kb;return true;
}
bool nv_volume_from_blocks(uint64_t blocks,uint64_t free_blocks,uint64_t available,
    uint64_t fragment_size,struct nv_volume *out){
    if(!out||free_blocks>blocks||available>free_blocks)return false;
    struct nv_volume v={.valid=true};
    if(!to_kb(blocks,fragment_size,&v.total_kb)||
       !to_kb(blocks-free_blocks,fragment_size,&v.used_kb)||
       !to_kb(available,fragment_size,&v.available_kb))return false;
    *out=v;return true;
}
