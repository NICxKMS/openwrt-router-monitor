#define _GNU_SOURCE
#include "event.h"
#include "clock.h"
#ifndef NV_LOG_PARSE_ONLY
#include <json-c/json.h>
#endif
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include <ctype.h>

static const char *const hidden="[credential-bearing log redacted]";
static bool sensitive(const char *s){
    static const char *const words[]={"authorization","bearer","password","passwd","psk","secret","token","api_key","api-key","api key","private_key","private key","private-key","access key","access_key","access-key","cookie","nxd_","nxe_","eyj","passphrase","ssid","wpa","ghp_","gho_","ghu_","ghs_","ghr_","github_pat_","xox","akia","asia","aiza","sk_live_","sk_test_","npm_","ssh-rsa","ssh-ed25519","://","@"};
    for(size_t i=0;i<sizeof words/sizeof *words;i++)if(strcasestr(s,words[i]))return true;
    return false;
}
static bool service_char(unsigned char c){
    return (c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='_'||c=='-'||c=='.'||c=='/';
}
static bool dns_service(const char *s){
    static const char *const names[]={"dnsmasq","adguardhome","unbound","smartdns","dnscrypt-proxy","stubby","https-dns-proxy","named"};
    /* Match conservatively, including variants with custom service prefixes. */
    for(size_t i=0;i<sizeof names/sizeof *names;i++)if(strcasestr(s,names[i]))return true;
    return false;
}
static bool dns_operational(const char *s){
    if(!strcmp(s,"exiting on receipt of SIGTERM")||!strcmp(s,"exiting on receipt of SIGINT"))return true;
    if(!strncmp(s,"started, version ",17)){
        s+=17;size_t n=strspn(s,"0123456789.");
        if(!n)return false;
        s+=n;
        if(!strcmp(s," cache disabled"))return true;
        if(strncmp(s," cachesize ",11))return false;
        s+=11;return *s&&s[strspn(s,"0123456789")]==0;
    }
    if(!strncmp(s,"compile time options: ",22)){
        s+=22;return *s&&s[strspn(s,"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- ")]==0;
    }
    return false;
}
/* Suppress any address-shaped token rather than try to repair a partial
 * IPv6/MAC/address with zone. Also suppress domain names, except simple
 * kernel/package version numbers. Bound scans to the original record. */
static bool address_token(const char *s,size_t n){
    while(n&&strchr(".,;!?)]}",s[n-1]))n--;
    if(!n)return false;
    unsigned colons=0,dots=0,hyphens=0,hex_run=0;bool digit=false,alpha=false;
    for(size_t i=0;i<n;i++){
        unsigned char c=(unsigned char)s[i];
        colons+=(c==':');dots+=(c=='.');hyphens+=(c=='-');hex_run=isxdigit(c)?hex_run+1:0;
        if(hex_run>=12)return true;
        digit|=c>='0'&&c<='9';
        alpha|=(c>='a'&&c<='z')||(c>='A'&&c<='Z');
    }
    return colons>=2||dots>=3||(dots&&alpha&&digit)||(dots&&alpha)||hyphens>=5;
}
static void redact(const char *s,char *out,size_t cap){
    if(sensitive(s)){snprintf(out,cap,"%s",hidden);return;}
    size_t used=0;
    while(*s&&used+1<cap){
        if(isspace((unsigned char)*s)){out[used++]=' ';s++;continue;}
        size_t n=strcspn(s," \t\r\n");
        if(address_token(s,n)){
            const char mark[]="[address]";
            if(sizeof mark>cap-used)break;
            memcpy(out+used,mark,sizeof mark-1);used+=sizeof mark-1;
        }else for(size_t i=0;i<n&&used+1<cap;i++){
            unsigned char c=(unsigned char)s[i];out[used++]=c>=32&&c<=126?(char)c:'?';
        }
        s+=n;
    }
    out[used]=0;
}
enum nv_log_parse nv_log_parse_event(uint32_t id,unsigned priority,bool kernel,const char *message,size_t len,struct nv_log_event *out){
    if(!message||!out||priority>191||!len||len>4096||memchr(message,0,len))return NV_LOG_INVALID;
    char raw[4097];memcpy(raw,message,len);raw[len]=0;
    struct nv_log_event r={.id=id,.severity=priority&7};
    const char *body=raw;
    if(kernel)memcpy(r.service,"kernel",7);
    else{
        size_t n=strcspn(raw," :[\t\r\n");
        bool valid=n&&n<=NV_LOG_SERVICE;
        for(size_t i=0;valid&&i<n;i++)valid=service_char((unsigned char)raw[i]);
        const char *p=raw+n;
        if(*p=='['){
            p++;size_t digits=strspn(p,"0123456789");
            if(!digits||p[digits]!=']')valid=false;
            else p+=digits+1;
        }
        if(*p!=':')valid=false;
        if(valid){memcpy(r.service,raw,n);r.service[n]=0;body=p+1;body+=strspn(body," \t");}
        else memcpy(r.service,"system",7);
    }
    if(!*body)return NV_LOG_INVALID;
    if(strcasestr(raw,"query[")||strcasestr(raw,"/dns-query")||strcasestr(raw,"reply ")||strcasestr(raw,"forwarded ")||strcasestr(raw,"cached "))return NV_LOG_FILTERED;
    if(dns_service(r.service)&&(!strcasestr(r.service,"dnsmasq")||!dns_operational(body)))return NV_LOG_FILTERED;
    char svc[NV_LOG_SERVICE+1];redact(r.service,svc,sizeof svc);
    if(strcmp(svc,r.service))memcpy(r.service,"system",7),r.service[6]=0;
    redact(body,r.message,sizeof r.message);
    if(!r.message[0])return NV_LOG_INVALID;
    *out=r;return NV_LOG_SAFE;
}
static bool printable(const char *s,size_t cap){
    size_t n=strnlen(s,cap);
    if(!n||n>=cap)return false;
    for(size_t i=0;i<n;i++)if((unsigned char)s[i]<32||(unsigned char)s[i]>126)return false;
    return true;
}
bool nv_log_event_valid(const struct nv_log_event *e){
    return e&&e->severity<=7&&printable(e->service,sizeof e->service)&&printable(e->message,sizeof e->message);
}
#ifndef NV_LOG_PARSE_ONLY
static void drop(struct nv_log_buffer *b,uint32_t count){
    b->dropped=count>NV_LOSS_MAX-b->dropped?NV_LOSS_MAX:b->dropped+count;
}
bool nv_log_observe_id(struct nv_log_buffer *b,uint32_t id){
    if(!b)return false;
    if(b->have_id){
        uint32_t delta=id-b->last_id;
        if(!delta||delta>=UINT32_C(0x80000000)){b->uncertain=true;return false;}
        if(delta!=1)b->uncertain=true;
    }
    b->have_id=true;b->last_id=id;return true;
}
void nv_log_add(struct nv_log_buffer *b,const struct nv_log_event *e,uint64_t now,unsigned threshold){
    if(!b||!nv_log_event_valid(e)||now>NV_WIRE_TIME_MAX||threshold>7){if(b)b->uncertain=true;return;}
    /* Kernel log IDs are scoped to the live logd connection. IDs skipped
     * by privacy filters are intentional, not loss. Duplicate/nonforward
     * IDs are ambiguous and cannot be replayed as fresh observations. */
    if(!nv_log_observe_id(b,e->id))return;
    if(e->severity>threshold)return;
    if(b->seen>=100||(e->severity>3&&b->low_seen>=80)){drop(b,1);return;}
    b->seen++;if(e->severity>3)b->low_seen++;
    uint64_t period=(uint64_t)nv_stream(e->severity<=3?20u:19u)->publish_s*1000;
    unsigned k=b->count;
    for(unsigned i=0;i<b->count;i++)if(b->rows[i].event.severity==e->severity&&b->rows[i].source/period==now/period&&
        !strcmp(b->rows[i].event.service,e->service)&&!strcmp(b->rows[i].event.message,e->message)){
        b->rows[i].count++;return;
    }
    if(k==NV_LOG_GROUPS){
        if(e->severity<=3)for(unsigned i=k;i>0;i--)if(b->rows[i-1].event.severity>3){k=i-1;break;}
        if(k==NV_LOG_GROUPS){drop(b,1);return;}
        drop(b,b->rows[k].count);
    }else b->count++;
    b->rows[k]=(struct nv_log_group){.event=*e,.count=1,.source=now};
}
void nv_log_discard(struct nv_log_buffer *b){
    if(!b)return;
    if(b->count)b->uncertain=true;
    memset(b->rows,0,sizeof b->rows);b->count=b->seen=b->low_seen=0;b->have_id=false;
}
static bool emit(struct nv_spool *q,const struct nv_log_group *g,uint64_t rev){
    unsigned code=g->event.severity<=3?20u:19u;
    uint64_t seq;if(!nv_spool_reserve_event(q,code,&seq))return false;
    struct json_object *svc=json_object_new_string(g->event.service),*msg=json_object_new_string(g->event.message);
    if(!svc||!msg){if(svc)json_object_put(svc);if(msg)json_object_put(msg);return nv_spool_fail_event(q,code,seq,NV_FAILED);}
    char text[4096];int n;
    bool omitted=false;
    for(;;){
        n=snprintf(text,sizeof text,"{\"stream\":\"%s\",\"seq\":%" PRIu64 ",\"policy_revision\":%" PRIu64 ",\"source_ms\":%" PRIu64 ",\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"severity\":%u,\"service\":%s,\"message\":%s,\"count\":%" PRIu32 "%s}}",
           nv_stream(code)->name,seq,rev,g->source,g->event.severity,json_object_to_json_string_ext(svc,JSON_C_TO_STRING_PLAIN),omitted?"\"[message omitted: byte budget]\"":json_object_to_json_string_ext(msg,JSON_C_TO_STRING_PLAIN),g->count,omitted?",\"message_omitted\":\"byte_budget\"":"");
        size_t cost=n>0?(size_t)n:sizeof text;
        if(cost<sizeof text)for(int i=0;i<n;i++)if(text[i]==':'||text[i]==',')cost++;
        if(cost<=nv_stream(code)->max_bytes)break;
        if(omitted){n=-1;break;}omitted=true;
    }
    json_object_put(svc);json_object_put(msg);
    if(n<=0)return nv_spool_fail_event(q,code,seq,NV_FAILED);
    uint64_t period=(uint64_t)nv_stream(code)->publish_s*1000;
    uint64_t due=g->source-g->source%period+period;
    if(due>NV_WIRE_TIME_MAX)due=NV_WIRE_TIME_MAX;
    enum nv_spool_result r=nv_spool_put(q,code,seq,rev,g->source,due,text,(size_t)n);
    return r==NV_SPOOL_STORED||(r==NV_SPOOL_FULL&&nv_spool_fail_event(q,code,seq,NV_FAILED));
}
bool nv_log_flush(struct nv_log_buffer *b,struct nv_spool *q,uint64_t rev,uint64_t now){
    if(!b||!q||!rev||rev>NV_MAX_TIME||now>NV_WIRE_TIME_MAX||b->count>NV_LOG_GROUPS)return false;
    for(unsigned severity=0;severity<=7;severity++)for(unsigned i=0;i<b->count;i++){
        struct nv_log_group *g=&b->rows[i];
        if(g->event.severity==severity&&g->count){
            if(g->source>now||!emit(q,g,rev))return false;
            g->count=0;
        }
    }
    memset(b->rows,0,sizeof b->rows);b->count=b->seen=b->low_seen=0;return true;
}

#endif
