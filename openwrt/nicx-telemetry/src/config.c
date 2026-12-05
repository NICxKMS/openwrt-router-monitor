#define _GNU_SOURCE
#include "config.h"
#include "metadata.h"
#include "clock.h"
#include <uci.h>
#include <arpa/inet.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <stdint.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>
#include <errno.h>
/* Strict committed-policy snapshot, parsed directly through libuci.
 * No UCI delta files, no writes, bounded local input. */
static int parse_u32(const char *s,uint32_t *out) {
    if (!s || !*s || (*s=='0' && s[1])) return -1;
    uint32_t n=0;
    for (;*s;s++) {
        if (*s<'0'||*s>'9') return -1;
        uint32_t d=(uint32_t)(*s-'0');
        if (n>(UINT32_MAX-d)/10) return -1;
        n=n*10+d;
    }
    *out=n; return 0;
}
static int option(struct uci_context *ctx,struct uci_section *s,const char *stream,const char *suffix,uint32_t *value,bool *present) {
    char key[64];
    int n=snprintf(key,sizeof key,"v2_%s_%s",stream,suffix);
    if(n<0||(size_t)n>=sizeof key)return -1;
    struct uci_option *o=uci_lookup_option(ctx,s,key);
    *present=o!=NULL;
    if(!o)return 0;
    if(o->type!=UCI_TYPE_STRING)return -1;
    return parse_u32(o->v.string,value);
}
static bool load_committed(struct uci_context *ctx,const char *dir,const char *name,struct uci_package **pkg){
    int dfd=open(dir,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    if(dfd<0)return false;
    int fd=openat(dfd,name,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    close(dfd);
    if(fd<0)return false;
    struct stat st;
    char buf[16385];
    size_t used=0;
    if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_size<0||st.st_size>16384){close(fd);return false;}
    while(used<sizeof buf){
        ssize_t n=read(fd,buf+used,sizeof buf-used);
        if(n<0&&errno==EINTR)continue;
        if(n<0){close(fd);return false;}
        if(n==0)break;
        used+=(size_t)n;
    }
    close(fd);
    if(!used||used>16384||memchr(buf,0,used))return false;
    FILE *input=fmemopen(buf,used,"r");
    if(!input)return false;
    int parsed=uci_import(ctx,input,name,pkg,true);
    fclose(input);
    return parsed==UCI_OK&&*pkg;
}
static int parse_policies(struct uci_context *ctx,struct uci_section *s,struct nv_policy out[NV_PERIODIC_COUNT]){
    struct nv_policy next[NV_PERIODIC_COUNT];
    for(unsigned code=1;code<=NV_PERIODIC_COUNT;code++) {
        const struct nv_definition *d=nv_stream(code);
        struct nv_policy p=nv_default(code);
        uint32_t v;bool have;
        if(option(ctx,s,d->name,"enabled",&v,&have))return -1;
        if(have){if(v>1)return -1;p.enabled=v!=0;}
        if(option(ctx,s,d->name,"publish",&v,&have))return -1;
        if(have)p.publish_s=v;
        if(option(ctx,s,d->name,"sample",&v,&have))return -1;
        if(have)p.sample_s=v;
        if(option(ctx,s,d->name,"points",&v,&have))return -1;
        if(have && v!=0){p.mode=NV_COUNT;p.points=v;p.sample_s=0;}
        if(!nv_validate(code,&p))return -1;
        next[code-1]=p;
    }
    memcpy(out,next,sizeof next);return 0;
}
int nv_load_policies(const char *dir,struct nv_policy out[NV_PERIODIC_COUNT]){
    if(!dir||!out)return -1;
    struct uci_context *ctx=uci_alloc_context();if(!ctx)return -1;
    struct uci_package *pkg=NULL;int rc=-1;
    if(load_committed(ctx,dir,"nicx-telemetry",&pkg)){
        struct uci_section *s=uci_lookup_section(ctx,pkg,"main");
        if(s&&!strcmp(s->type,"telemetry"))rc=parse_policies(ctx,s,out);
    }
    uci_free_context(ctx);return rc;
}

static enum nv_flag offload_flag(struct uci_context *ctx,struct uci_section *s,const char *key){
    struct uci_option *o=uci_lookup_option(ctx,s,key);
    // OpenWrt defaults absent flags to disabled when defaults exists.
    if(!o)return NV_OFF;
    if(o->type!=UCI_TYPE_STRING)return NV_UNKNOWN;
    if(!strcmp(o->v.string,"1")||!strcmp(o->v.string,"yes")||!strcmp(o->v.string,"on")||!strcmp(o->v.string,"true"))return NV_ON;
    if(!strcmp(o->v.string,"0")||!strcmp(o->v.string,"no")||!strcmp(o->v.string,"off")||!strcmp(o->v.string,"false"))return NV_OFF;
    return NV_UNKNOWN;
}
bool nv_load_offload(const char *dir,struct nv_offload *out){
    if(!dir||!out)return false;
    struct uci_context *ctx=uci_alloc_context();
    if(!ctx)return false;
    struct nv_offload result={0};
    struct uci_package *pkg=NULL;
    if(load_committed(ctx,dir,"firewall",&pkg)){
        struct uci_element *e;
        uci_foreach_element(&pkg->sections,e){
            struct uci_section *section=uci_to_section(e);
            if(strcmp(section->type,"defaults"))continue;
            result.software=offload_flag(ctx,section,"flow_offloading");
            result.hardware=offload_flag(ctx,section,"flow_offloading_hw");
            break;
        }
    }
    uci_free_context(ctx);*out=result;return true;
}

static bool flag(struct uci_context *ctx,struct uci_section *s,const char *name,bool fallback,bool *out){
    struct uci_option *o=uci_lookup_option(ctx,s,name);
    if(!o){*out=fallback;return true;}
    if(o->type!=UCI_TYPE_STRING)return false;
    if(!strcmp(o->v.string,"0")){*out=false;return true;}
    if(!strcmp(o->v.string,"1")){*out=true;return true;}
    return false;
}
static bool local_text(struct uci_context *ctx,struct uci_section *s,const char *name,char *out,size_t cap){
    struct uci_option *o=uci_lookup_option(ctx,s,name);
    if(!o){out[0]=0;return true;}
    if(o->type!=UCI_TYPE_STRING||strlen(o->v.string)>=cap)return false;
    memcpy(out,o->v.string,strlen(o->v.string)+1);return true;
}
static bool uplink_settings(struct uci_context *ctx,struct uci_package *pkg,struct uci_section *main,struct nv_uplink_config *out){
    struct nv_uplink_config c={0};
    if(!flag(ctx,main,"uplink_scopes_enabled",false,&c.enabled))return false;
    // Inactive saved mappings are ignored in intentional legacy mode.
    // Re-enabling validates every configured section, including down links.
    if(c.enabled){
        struct uci_element *e;
        uci_foreach_element(&pkg->sections,e){
            struct uci_section *s=uci_to_section(e);
            if(strcmp(s->type,"uplink"))continue;
            if(c.count>=NV_UPLINK_MAX)return false;
            struct nv_uplink_scope *row=&c.scopes[c.count++];
            if(!local_text(ctx,s,"interface",row->interface,sizeof row->interface)||
               !local_text(ctx,s,"scope_id",row->id,sizeof row->id))return false;
        }
    }
    if(!nv_uplink_config_valid(&c))return false;
    *out=c;return true;
}
static bool settings(struct uci_context *ctx,struct uci_package *pkg,struct uci_section *s,struct nv_local_settings *out){
    struct nv_local_settings v={0};
    bool logs=false,diagnostics=false,remote=false;
    char protocol[8];
    if(!flag(ctx,s,"enabled",false,&v.enabled)||
       !flag(ctx,s,"adaptive_sampling",true,&v.adaptive_sampling)||
       !flag(ctx,s,"logs_enabled",false,&logs)||
       !flag(ctx,s,"diagnostics_enabled",false,&diagnostics)||
       !flag(ctx,s,"v2_remote_diagnostics",false,&remote)||
       !local_text(ctx,s,"protocol_version",protocol,sizeof protocol)||
       !local_text(ctx,s,"endpoint",v.origin,sizeof v.origin)||
       !local_text(ctx,s,"device_id",v.device,sizeof v.device))return false;
    if(!flag(ctx,s,"probes_enabled",false,&v.probes.enabled)||
       !local_text(ctx,s,"probe_ipv4",v.probes.ipv4,sizeof v.probes.ipv4)||
       !local_text(ctx,s,"probe_ipv6",v.probes.ipv6,sizeof v.probes.ipv6))return false;
    if(!v.probes.ipv4[0])memcpy(v.probes.ipv4,"1.1.1.1",8);
    if(!v.probes.ipv6[0])memcpy(v.probes.ipv6,"2606:4700:4700::1111",21);
    if(!nv_probe_config_valid(&v.probes)||!uplink_settings(ctx,pkg,s,&v.uplinks))return false;
    if(protocol[0]&&strcmp(protocol,"1")&&strcmp(protocol,"2"))return false;
    v.protocol_v2=!strcmp(protocol,"2");
    if(v.enabled&&(!v.protocol_v2||!nv_origin_valid(v.origin)||!nv_uuid(v.device)))return false;
    if((v.origin[0]&&!nv_origin_valid(v.origin))||(v.device[0]&&!nv_uuid(v.device)))return false;
    char severity[8];
    if(!local_text(ctx,s,"log_severity",severity,sizeof severity))return false;
    // Invalid optional local DNS statistics configuration must not
    // prevent the core telemetry service from starting.
    struct uci_option *port=uci_lookup_option(ctx,s,"adguard_stats_port");
    v.adguard_port=3000;
    if(port&&(port->type!=UCI_TYPE_STRING||parse_u32(port->v.string,&v.adguard_port)))v.adguard_port=0;
    if(!local_text(ctx,s,"adguard_stats_address",v.adguard_address,sizeof v.adguard_address))v.adguard_port=0;
    if(!v.adguard_address[0])memcpy(v.adguard_address,"127.0.0.1",10);
    if(!flag(ctx,s,"adguard_details_enabled",false,&v.adguard_details_enabled))v.adguard_details_enabled=false;
    if(!flag(ctx,s,"autorate_stats_enabled",false,&v.autorate_enabled))v.autorate_enabled=false;
    if(!flag(ctx,s,"adguard_stats_enabled",false,&v.adguard_enabled)){v.adguard_enabled=true;v.adguard_port=0;}
    v.log_severity=5;
    if(severity[0]){
        if(severity[1]||severity[0]<'0'||severity[0]>'7')return false;
        v.log_severity=(unsigned)(severity[0]-'0');
    }
    if(v.enabled&&logs)v.private_allowed|=(1u<<18)|(1u<<19);
    if(v.enabled&&diagnostics&&remote)v.private_allowed|=1u<<20;
    *out=v;return true;
}
bool nv_load_settings(const char *dir,struct nv_local_settings *out){
    if(!dir||!out)return false;
    struct uci_context *ctx=uci_alloc_context();if(!ctx)return false;
    struct uci_package *pkg=NULL;bool ok=false;
    if(load_committed(ctx,dir,"nicx-telemetry",&pkg)){
        struct uci_section *s=uci_lookup_section(ctx,pkg,"main");
        ok=s&&!strcmp(s->type,"telemetry")&&settings(ctx,pkg,s,out);
    }
    uci_free_context(ctx);return ok;
}
bool nv_load_configuration(const char *dir,struct nv_configuration *out){
    if(!dir||!out)return false;
    struct uci_context *ctx=uci_alloc_context();if(!ctx)return false;
    struct uci_package *pkg=NULL;bool ok=false;
    struct nv_configuration v={0};
    if(load_committed(ctx,dir,"nicx-telemetry",&pkg)){
        struct uci_section *s=uci_lookup_section(ctx,pkg,"main");
        bool enabled;
        ok=s&&!strcmp(s->type,"telemetry")&&flag(ctx,s,"enabled",false,&enabled)&&
            (!enabled||(settings(ctx,pkg,s,&v.local)&&!parse_policies(ctx,s,v.policies)));
    }
    if(ok)*out=v;
    uci_free_context(ctx);return ok;
}

static bool metadata_text(const char *s,size_t cap,const char *extra){
    if(!s||!s[0]||strlen(s)>=cap)return false;
    struct in_addr addr;
    if(inet_pton(AF_INET,s,&addr)==1)return false;
    for(const char *p=s;*p;p++){
        char c=*p;
        if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||strchr(extra,c)))return false;
    }
    return strcmp(s,".")&&strcmp(s,"..")&&!strcasestr(s,"nxd_")&&!strcasestr(s,"nxe_")&&!strcasestr(s,"sb_secret_")&&!strstr(s,"eyJ")&&!strchr(s,':');
}
static void meta_option(struct uci_context *ctx,struct uci_section *s,const char *name,char *out,size_t cap,const char *extra){
    char buf[129];
    if(cap<=sizeof buf&&local_text(ctx,s,name,buf,cap)&&metadata_text(buf,cap,extra))
        memcpy(out,buf,strlen(buf)+1);
}
static int64_t meta_rate(struct uci_context *ctx,struct uci_section *s,const char *key){
    const char *v=uci_lookup_option_string(ctx,s,key);
    uint32_t n;
    return v&&!parse_u32(v,&n)&&n<=1000000000u?(int64_t)n:-1;
}
bool nv_load_metadata(const char *dir,struct nv_metadata *out){
    if(!dir||!out)return false;
    struct nv_metadata m={0};
    struct uci_context *ctx=uci_alloc_context();
    if(!ctx)return false;
    struct uci_package *pkg=NULL;
    if(load_committed(ctx,dir,"system",&pkg)){
        struct uci_element *e;
        uci_foreach_element(&pkg->sections,e){
            struct uci_section *s=uci_to_section(e);
            if(strcmp(s->type,"system"))continue;
            meta_option(ctx,s,"zonename",m.zone,sizeof m.zone,"_+/-");
            break;
        }
    }
    uci_free_context(ctx);
    ctx=uci_alloc_context();if(!ctx)return false;
    pkg=NULL;
    m.sqm_status=NV_SQM_QUERY_FAILED;
    if(load_committed(ctx,dir,"sqm",&pkg)){
        struct uci_element *e;
        m.sqm_status=NV_SQM_OBSERVED;
        uci_foreach_element(&pkg->sections,e){
            struct uci_section *s=uci_to_section(e);
            if(strcmp(s->type,"queue"))continue;
            unsigned index=m.total++;
            if(m.count>=NV_SQM_QUEUES)continue;
            struct nv_sqm_queue q={.enabled=-1,.ingress_kbps=-1,.egress_kbps=-1};
            if(s->anonymous){
                int n=snprintf(q.section,sizeof q.section,"@queue[%u]",index);
                if(n<0||(size_t)n>=sizeof q.section)continue;
            }else{
                if(!metadata_text(e->name,sizeof q.section,"_"))continue;
                memcpy(q.section,e->name,strlen(e->name)+1);
            }
            meta_option(ctx,s,"interface",q.interface,sizeof q.interface,"_.-");
            meta_option(ctx,s,"qdisc",q.qdisc,sizeof q.qdisc,"_.-");
            meta_option(ctx,s,"script",q.script,sizeof q.script,"_.-");
            const char *v=uci_lookup_option_string(ctx,s,"enabled");
            if(v&&(!strcmp(v,"0")||!strcmp(v,"1")))q.enabled=v[0]-'0';
            q.ingress_kbps=meta_rate(ctx,s,"download");
            q.egress_kbps=meta_rate(ctx,s,"upload");
            m.queues[m.count++]=q;
        }
    }
    uci_free_context(ctx);*out=m;return true;
}
