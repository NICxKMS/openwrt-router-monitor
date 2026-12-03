#define _GNU_SOURCE
#include "config.h"
#include <uci.h>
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
int nv_load_policies(const char *dir,struct nv_policy out[NV_PERIODIC_COUNT]) {
    if(!dir||!out)return -1;
    struct uci_context *ctx=uci_alloc_context();
    if(!ctx)return -1;
    struct uci_package *pkg=NULL;
    struct nv_policy next[NV_PERIODIC_COUNT];
    int rc=-1;
    if(!load_committed(ctx,dir,"nicx-telemetry",&pkg))goto done;
    struct uci_section *s=uci_lookup_section(ctx,pkg,"main");
    if(!s || strcmp(s->type,"telemetry"))goto done;
    for(unsigned code=1;code<=NV_PERIODIC_COUNT;code++) {
        const struct nv_definition *d=nv_stream(code);
        struct nv_policy p=nv_default(code);
        uint32_t v;bool have;
        if(option(ctx,s,d->name,"enabled",&v,&have))goto done;
        if(have){if(v>1)goto done;p.enabled=v!=0;}
        if(option(ctx,s,d->name,"publish",&v,&have))goto done;
        if(have)p.publish_s=v;
        if(option(ctx,s,d->name,"sample",&v,&have))goto done;
        if(have)p.sample_s=v;
        if(option(ctx,s,d->name,"points",&v,&have))goto done;
        if(have && v!=0){p.mode=NV_COUNT;p.points=v;p.sample_s=0;}
        if(!nv_validate(code,&p))goto done;
        next[code-1]=p;
    }
    memcpy(out,next,sizeof next);
    rc=0;
done:
    uci_free_context(ctx);
    return rc;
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
