#define _GNU_SOURCE
#include "qualcomm.h"
#include "readers.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define ROWS 1024u
#define FIELDS 8u
struct writer {char *s;size_t cap,n;bool ok;};
static void append(struct writer *w,const char *fmt,...) __attribute__((format(printf,2,3)));
static void append(struct writer *w,const char *fmt,...){
    if(!w->ok)return;
    va_list ap;va_start(ap,fmt);int n=vsnprintf(w->s+w->n,w->cap-w->n,fmt,ap);va_end(ap);
    if(n<0||(size_t)n>=w->cap-w->n){w->ok=false;return;}w->n+=(size_t)n;
}
const char *nv_diag_name(enum nv_diag_kind k){
    switch(k){case NV_DIAG_SYSTEM:return "system";case NV_DIAG_PPE:return "ppe";case NV_DIAG_EDMA:return "edma";case NV_DIAG_PACKAGES:return "packages";default:return NULL;}
}
enum nv_diag_kind nv_diag_kind(const char *s){
    if(s)for(unsigned i=1;i<=NV_DIAG_PACKAGES;i++)if(!strcmp(s,nv_diag_name((enum nv_diag_kind)i)))return (enum nv_diag_kind)i;
    return 0;
}
struct shape {
    const char *source,*header,*scope,*index_key;
    unsigned max_index,fields;
    const char *name[FIELDS];
    uint64_t limit[FIELDS];
};
#define U32 UINT32_MAX
static const struct shape ppe[]={
 {"bm","BM SILENT_DROP:","silent_drop","port",255,1,{"drops"},{U32}},
 {"bm","BM OVERFLOW_DROP:","overflow_drop","port",255,1,{"drops"},{U32}},
 {"bm","BM USED/REACT:","buffer","port",255,2,{"used","react"},{2047,511}},
 {"parse","PARSE TPRX/IPRX:","parse","port",255,2,{"tunnel","ingress"},{U32,U32}},
 {"port_rx","PORT RX/RX_DROP:","port_rx","port",255,2,{"rx","drops"},{U32,U32}},
 {"port_rx","VPORT RX/RX_DROP:","vport_rx","port",255,2,{"rx","drops"},{U32,U32}},
 {"vlan_rx","VLAN RX:","vlan_rx","vsi",63,1,{"rx"},{U32}},
 {"l2_forward","L2 RX/RX_DROP:","l2","vsi",63,2,{"rx","drops"},{U32,U32}},
 {"cpu_code","CPU CODE:","cpu_code","cpucode",255,1,{"packets"},{U32}},
 {"cpu_code",NULL,"drop_code","port",7,1,{"packets"},{U32}},
 {"vlan_tx","VLAN TX:","vlan_tx","vsi",63,1,{"tx"},{U32}},
 {"port_tx","VPORT TX/TX_DROP:","vport_tx","port",255,2,{"tx","drops"},{U32,U32}},
 {"port_tx","PORT TX/TX_DROP:","port_tx","port",255,2,{"tx","drops"},{U32,U32}},
 {"qm","QUEUE TX/PEND/DROP:","queue","queue",299,3,{"tx","pending","drops"},{U32,8191,U32}},
};
#define PPE_COUNT ((unsigned)(sizeof ppe/sizeof *ppe))
static const struct shape edma[]={
 {"rx_ring_stats",NULL,"rxdesc",NULL,255,3,{"src_port_inval","src_port_inval_type","src_port_inval_netdev"},{UINT64_MAX,UINT64_MAX,UINT64_MAX}},
 {"rx_ring_stats",NULL,"rxfill",NULL,255,2,{"alloc_failed","page_alloc_failed"},{UINT64_MAX,UINT64_MAX}},
 {"tx_ring_stats",NULL,"txcmpl",NULL,255,4,{"invalid_buffer","errors","desc_with_more_bit","no_pending_desc"},{UINT64_MAX,UINT64_MAX,UINT64_MAX,UINT64_MAX}},
 {"tx_ring_stats",NULL,"txdesc",NULL,255,2,{"no_desc_avail","tso_max_seg_exceed"},{UINT64_MAX,UINT64_MAX}},
 {"err_stats",NULL,"errors",NULL,0,8,{"axi_read_error","axi_write_error","Rx_descriptor_fifo_full","Rx_buffer_size_error","Tx_SRAM_full","Tx_data_length_error","Tx_timeout","Tx_completion_buffer_full"},{UINT64_MAX,UINT64_MAX,UINT64_MAX,UINT64_MAX,UINT64_MAX,UINT64_MAX,UINT64_MAX,UINT64_MAX}},
};
#define EDMA_COUNT ((unsigned)(sizeof edma/sizeof *edma))
static const char *const errors[]={"axi read error","axi write error","Rx descriptor fifo full","Rx buffer size error","Tx SRAM full","Tx data length error","Tx timeout","Tx completion buffer full"};
static const char *const ppe_sources[]={"bm","parse","port_rx","vlan_rx","l2_forward","cpu_code","vlan_tx","port_tx","qm"};
static const char *const edma_sources[]={"rx_ring_stats","tx_ring_stats","err_stats"};
struct row {const struct shape *shape;unsigned index,code,mask;uint64_t value[FIELDS];bool hot;};
struct parse {struct row row[ROWS];unsigned count;bool invalid;};
static bool uint_at(const char **p,uint64_t limit,uint64_t *out){
    size_t n=strspn(*p,"0123456789");
    if(!n||n>(limit<=UINT32_MAX?10u:20u))return false;
    const char *digits=*p;size_t len=n;
    while(len>1&&*digits=='0'){digits++;len--;}
    if(!nv_decimal_u64(digits,len,out)||*out>limit)return false;
    *p+=n;return true;
}
static bool match(const char **p,const char *s){
    size_t n=strlen(s);if(strncmp(*p,s,n))return false;
    *p+=n;return true;
}
static char *trim(char *s){
    s+=strspn(s," \t");size_t n=strlen(s);
    while(n&&(s[n-1]==' '||s[n-1]=='\t'))s[--n]=0;
    return s;
}
static struct row *find_row(struct parse *p,const struct shape *shape,unsigned index,unsigned code){
    for(unsigned i=0;i<p->count;i++){
        struct row *r=&p->row[i];
        if(r->shape==shape&&r->index==index&&r->code==code)return r;
    }
    return NULL;
}
static struct row *add_row(struct parse *p,const struct shape *shape,unsigned index,unsigned code){
    if(p->count>=ROWS){p->invalid=true;return NULL;}
    struct row *r=&p->row[p->count++];
    *r=(struct row){.shape=shape,.index=index,.code=code};return r;
}
static void ppe_token(struct parse *p,const struct shape *shape,const char *s){
    uint64_t value[FIELDS]={0},idx=0,code=0;
    unsigned fields=shape->fields;
    for(unsigned i=0;i<fields;i++)if((i&&!match(&s,"/"))||!uint_at(&s,shape->limit[i],&value[i]))goto bad;
    if(!strcmp(shape->scope,"cpu_code")){
        if(match(&s,"(cpucode:")){
            if(!uint_at(&s,255,&idx)||!match(&s,")")||*s)goto bad;
        }else if(match(&s,"(port=")){
            if(!uint_at(&s,7,&idx)||!match(&s,"),dropcode:")||!uint_at(&s,127,&code)||*s)goto bad;
            shape=&ppe[9];
        }else goto bad;
    }else{
        if(!match(&s,"(")||!match(&s,shape->index_key)||!match(&s,"=")||!uint_at(&s,shape->max_index,&idx)||!match(&s,")")||*s)goto bad;
    }
    if(find_row(p,shape,(unsigned)idx,(unsigned)code))goto bad;
    struct row *r=add_row(p,shape,(unsigned)idx,(unsigned)code);if(!r)return;
    r->mask=(1u<<fields)-1;memcpy(r->value,value,sizeof value);
    r->hot=(!strcmp(shape->scope,"drop_code")&&code!=0)||(!strcmp(shape->name[fields-1],"drops")&&value[fields-1]!=0);
    return;
bad:p->invalid=true;
}
static void parse_ppe(struct parse *p,const char *source,char *text){
    uint32_t required=0,seen=0;
    const struct shape *shape=NULL;
    for(unsigned i=0;i<PPE_COUNT;i++)if(ppe[i].header&&!strcmp(ppe[i].source,source))required|=1u<<i;
    if(!required){p->invalid=true;return;}
    char *save=NULL;
    for(char *line=strtok_r(text,"\n",&save);line&&!p->invalid;line=strtok_r(NULL,"\n",&save)){
        char *s=trim(line);if(!*s)continue;
        for(unsigned i=0;i<PPE_COUNT;i++)if(required&(1u<<i)){
            size_t n=strlen(ppe[i].header);
            if(!strncmp(s,ppe[i].header,n)){shape=&ppe[i];seen|=1u<<i;s=trim(s+n);break;}
        }
        if(!*s)continue;
        if(!shape){p->invalid=true;break;}
        char *token_save=NULL;
        for(char *token=strtok_r(s," \t",&token_save);token&&!p->invalid;token=strtok_r(NULL," \t",&token_save))ppe_token(p,shape,token);
    }
    if(seen!=required)p->invalid=true;
}
static void edma_line(struct parse *p,const char *source,char *s){
    char *eq=strstr(s," = ");if(!eq)return;
    *eq=0;const char *v=eq+3;uint64_t value;
    if(!uint_at(&v,UINT64_MAX,&value)||*v){p->invalid=true;return;}
    const struct shape *shape=NULL;unsigned field=FIELDS;uint64_t idx=0;
    if(!strcmp(source,"err_stats")){
        shape=&edma[4];for(unsigned i=0;i<shape->fields;i++)if(!strcmp(s,errors[i])){field=i;break;}
    }else{
        const char *key=s;
        for(unsigned i=0;i<EDMA_COUNT;i++)if(!strcmp(source,edma[i].source)&&!strncmp(key,edma[i].scope,strlen(edma[i].scope))){
            shape=&edma[i];key+=strlen(shape->scope);break;
        }
        if(!shape||!match(&key,"[")||strspn(key,"0123456789")>3||!uint_at(&key,255,&idx)||!match(&key,"]:"))goto bad;
        for(unsigned i=0;i<shape->fields;i++)if(!strcmp(key,shape->name[i])){field=i;break;}
    }
    if(!shape||field>=shape->fields)goto bad;
    struct row *r=find_row(p,shape,(unsigned)idx,0);
    if(!r)r=add_row(p,shape,(unsigned)idx,0);
    if(!r)return;
    if(r->mask&(1u<<field))goto bad;
    r->mask|=1u<<field;r->value[field]=value;
    if(value&&strcmp(shape->name[field],"desc_with_more_bit"))r->hot=true;
    return;
bad:p->invalid=true;
}
static void parse_edma(struct parse *p,const char *source,char *text){
    bool known=false;for(unsigned i=0;i<EDMA_COUNT;i++)known|=!strcmp(source,edma[i].source);
    if(!known){p->invalid=true;return;}
    char *save=NULL;
    for(char *line=strtok_r(text,"\n",&save);line&&!p->invalid;line=strtok_r(NULL,"\n",&save))edma_line(p,source,trim(line));
}
static bool row_json(const struct row *r,char out[512],size_t *len){
    struct writer w={out,512,0,true};
    append(&w,"{\"scope\":\"%s\",\"index\":",r->shape->scope);
    if(!strcmp(r->shape->scope,"errors"))append(&w,"null");
    else append(&w,"%u",r->index);
    if(!strcmp(r->shape->scope,"drop_code"))append(&w,",\"code\":%u",r->code);
    append(&w,",\"counters\":{");bool comma=false;
    for(unsigned i=0;i<r->shape->fields;i++)if(r->mask&(1u<<i)){
        append(&w,"%s\"%s\":\"%" PRIu64 "\"",comma?",":"",r->shape->name[i],r->value[i]);comma=true;
    }
    append(&w,"}}");*len=w.n;return w.ok;
}
static bool parse_mutable(enum nv_diag_kind kind,const char *source,char *input,size_t len,struct parse *p,char *out,size_t cap,size_t *used){
    if((kind!=NV_DIAG_PPE&&kind!=NV_DIAG_EDMA)||!source||!input||len>NV_DIAG_SOURCE_BYTES||memchr(input,0,len)||!out||!cap||!used)return false;
    memset(p,0,sizeof *p);input[len]=0;
    if(kind==NV_DIAG_PPE)parse_ppe(p,source,input);else parse_edma(p,source,input);
    memset(input,0,len+1);
    bool partial=false;
    for(unsigned i=0;i<p->count;i++)partial|=p->row[i].mask!=((1u<<p->row[i].shape->fields)-1);
    const char *status=p->invalid?"invalid_response":kind==NV_DIAG_PPE?"observed_sparse":!p->count?"unrecognized":partial?"observed_partial":"observed";
    struct writer w={out,cap,0,true};
    append(&w,"{\"status\":\"%s\",\"total_rows\":%u,\"rows\":[",status,p->count);
    size_t budget=kind==NV_DIAG_PPE?4096:!strcmp(source,"tx_ring_stats")?6200:!strcmp(source,"rx_ring_stats")?2500:900;
    unsigned limit=kind==NV_DIAG_PPE?8:64,count=0;size_t bytes=0;
    if(!p->invalid)for(unsigned pass=0;pass<2;pass++)for(unsigned i=0;i<p->count&&count<limit;i++){
        if(p->row[i].hot!=(pass==0))continue;
        char row[512];size_t n;if(!row_json(&p->row[i],row,&n))return false;
        if(n+1>budget-bytes)continue;
        append(&w,"%s%s",count?",":"",row);count++;bytes+=n+1;
    }
    append(&w,"]}");*used=w.n;return w.ok;
}
/* One bounded workspace, allocated only for an actual diagnostic.
 * The public parser preserves its const input; the capture path reads
 * directly into this same mutable input, with no second raw copy. */
struct diag_work {
    struct parse parser;
    char input[NV_DIAG_SOURCE_BYTES+1];
    char result[8000];
};
_Static_assert(sizeof(struct diag_work)<=128u*1024u,"diagnostic workspace exceeds cap");
bool nv_diag_parse(enum nv_diag_kind kind,const char *source,const char *text,size_t len,char *out,size_t cap,size_t *used){
    if(!text||len>NV_DIAG_SOURCE_BYTES)return false;
    struct diag_work *w=malloc(sizeof *w);if(!w)return false;
    memcpy(w->input,text,len);
    bool ok=parse_mutable(kind,source,w->input,len,&w->parser,out,cap,used);
    free(w);return ok;
}
static bool unavailable(char *out,size_t cap,const char *reason,size_t *len){
    int n=snprintf(out,cap,"{\"status\":\"%s\",\"rows\":[]}",reason);
    if(n<0||(size_t)n>=cap)return false;
    *len=(size_t)n;return true;
}
bool nv_diag_capture(enum nv_diag_kind kind,int root,struct nv_diag_reply *out){
    if(!out||(kind!=NV_DIAG_PPE&&kind!=NV_DIAG_EDMA))return false;
    uint64_t start,now;if(!nv_boot_ms(&start))return false;
    struct diag_work *work=malloc(sizeof *work);if(!work)return false;
    memset(out,0,sizeof *out);
    const char *const *names=kind==NV_DIAG_PPE?ppe_sources:edma_sources;
    unsigned count=kind==NV_DIAG_PPE?(unsigned)(sizeof ppe_sources/sizeof *ppe_sources):(unsigned)(sizeof edma_sources/sizeof *edma_sources);
    int edmafd=-1,dir=root;
    if(kind==NV_DIAG_EDMA){
        int e=openat(root,"edma",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
        if(e>=0){edmafd=openat(e,"stats",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);close(e);}
        dir=edmafd;
    }
    struct writer w={out->snapshot,sizeof out->snapshot,0,true};
    append(&w,"{\"started_uptime_s\":%" PRIu64 ".%03" PRIu64 ",\"sources\":{",start/1000,start%1000);
    for(unsigned i=0;i<count;i++){
        size_t len=0,n=0;const char *reason="unavailable";struct stat st;
        if(!nv_boot_ms(&now)){w.ok=false;break;}
        if(now-start>=8000)reason="deadline_exceeded";
        else if(dir>=0&&!fstatat(dir,names[i],&st,AT_SYMLINK_NOFOLLOW)&&S_ISREG(st.st_mode)){
            reason="read_failed_or_oversize";
            if(nv_read_at(dir,names[i],work->input,NV_DIAG_SOURCE_BYTES,&n)&&
               parse_mutable(kind,names[i],work->input,n,&work->parser,work->result,sizeof work->result,&len))reason=NULL;
            memset(work->input,0,sizeof work->input);
        }
        if(reason&&!unavailable(work->result,sizeof work->result,reason,&len)){w.ok=false;break;}
        if(w.n+len>11000&&!unavailable(work->result,sizeof work->result,"report_budget_exceeded",&len)){w.ok=false;break;}
        append(&w,"%s\"%s\":%s",i?",":"",names[i],work->result);
    }
    if(edmafd>=0)close(edmafd);
    free(work);
    if(!nv_boot_ms(&now))return false;
    append(&w,"},\"finished_uptime_s\":%" PRIu64 ".%03" PRIu64 "}",now/1000,now%1000);
    out->source_ms=now;out->length=(uint32_t)w.n;return w.ok;
}
