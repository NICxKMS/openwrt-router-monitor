#include "control-wire.h"
#include "clock.h"
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

/* These endpoints return small, fixed flat ASCII objects. Strict
 * grammar prevents duplicate-key or trailing-object ambiguity. */
struct parser{const char *p,*end;};
struct field{char key[32],value[80];enum{STRING,NUMBER,BOOLEAN} type;};
static void ws(struct parser *p){while(p->p<p->end&&(*p->p==' '||*p->p=='\t'||*p->p=='\n'||*p->p=='\r'))p->p++;}
static bool ch(struct parser *p,char c){ws(p);if(p->p==p->end||*p->p!=c)return false;p->p++;return true;}
static bool text(struct parser *p,char *out,size_t cap){
    if(!ch(p,'"'))return false;
    size_t n=0;
    while(p->p<p->end&&*p->p!='"'){
        unsigned char c=(unsigned char)*p->p++;
        if(c<32||c>126||c=='\\'||n+1>=cap)return false;
        out[n++]=(char)c;
    }
    if(p->p==p->end)return false;
    p->p++;out[n]=0;return true;
}
static bool parse(const char *json,size_t len,struct field fields[3],size_t *count){
    if(!json||!len||len>512||memchr(json,0,len))return false;
    struct parser p={json,json+len};size_t n=0;
    if(!ch(&p,'{'))return false;
    do{
        if(n==3||!text(&p,fields[n].key,sizeof fields[n].key)||!ch(&p,':'))return false;
        for(size_t i=0;i<n;i++)if(!strcmp(fields[i].key,fields[n].key))return false;
        ws(&p);if(p.p==p.end)return false;
        struct field *f=&fields[n++];
        if(*p.p=='"'){
            f->type=STRING;if(!text(&p,f->value,sizeof f->value))return false;
        }else{
            const char *start=p.p;
            while(p.p<p.end&&((*p.p>='0'&&*p.p<='9')||(*p.p>='a'&&*p.p<='z')))p.p++;
            size_t bytes=(size_t)(p.p-start);
            if(!bytes||bytes>=sizeof f->value)return false;
            memcpy(f->value,start,bytes);f->value[bytes]=0;
            if(!strcmp(f->value,"true")||!strcmp(f->value,"false"))f->type=BOOLEAN;
            else{
                f->type=NUMBER;
                for(size_t i=0;i<bytes;i++)if(f->value[i]<'0'||f->value[i]>'9')return false;
                if(bytes>1&&f->value[0]=='0')return false;
            }
        }
    }while(ch(&p,','));
    if(!ch(&p,'}'))return false;
    ws(&p);if(p.p!=p.end)return false;
    *count=n;return true;
}
bool nv_control_challenge(const char *json,size_t len,char out[37]){
    struct field f[3];size_t n;
    if(!out||!parse(json,len,f,&n)||n!=1||strcmp(f[0].key,"challenge")||f[0].type!=STRING||!nv_uuid(f[0].value))return false;
    memcpy(out,f[0].value,37);return true;
}
bool nv_control_registered(const char *json,size_t len,bool *active){
    struct field f[3];size_t n;unsigned seen=0;bool a=false;
    if(!active||!parse(json,len,f,&n)||n!=3)return false;
    for(size_t i=0;i<n;i++){
        if(!strcmp(f[i].key,"schema_version")){
            if(f[i].type!=NUMBER||strcmp(f[i].value,"2"))return false;
            seen|=1;
        }else if(!strcmp(f[i].key,"active")){
            if(f[i].type!=BOOLEAN)return false;
            a=!strcmp(f[i].value,"true");seen|=2;
        }else if(!strcmp(f[i].key,"producer_key")){
            size_t length=strlen(f[i].value);
            if(f[i].type!=STRING||!length||length>19||f[i].value[0]=='0')return false;
            for(size_t j=0;j<length;j++)if(f[i].value[j]<'0'||f[i].value[j]>'9')return false;
            if(length==19&&strcmp(f[i].value,"9223372036854775807")>0)return false;
            seen|=4;
        }else return false;
    }
    if(seen!=7)return false;
    *active=a;return true;
}
enum nv_server_error nv_control_error(const char *json,size_t len){
    struct field f[3];size_t n;
    if(!parse(json,len,f,&n)||n!=1||strcmp(f[0].key,"error")||f[0].type!=STRING)return NV_SERVER_UNKNOWN;
    static const char *const names[]={"","invalid_gzip","validation_failed","invalid_json","body_too_large",
        "registration_daily_quota","registration_identity_quota","registration_storage_unavailable",
        "registration_storage_limit","producer_inactive"};
    for(unsigned i=1;i<sizeof names/sizeof names[0];i++)if(!strcmp(f[0].value,names[i]))return (enum nv_server_error)i;
    return NV_SERVER_UNKNOWN;
}
static bool ids(const struct nv_spool *q){return q&&nv_uuid(q->device)&&nv_uuid(q->boot)&&nv_uuid(q->producer);}
static bool finish(int n,size_t cap,size_t *len){
    if(n<0||(size_t)n>=cap)return false;
    *len=(size_t)n;return true;
}
bool nv_control_registration(const struct nv_spool *q,uint64_t now,const char *challenge,char *out,size_t cap,size_t *len){
    if(!ids(q)||now>NV_WIRE_TIME_MAX||(challenge&&!nv_uuid(challenge))||!out||!len||!cap)return false;
    int n=snprintf(out,cap,"{\"schema_version\":2,\"device_id\":\"%s\",\"boot_id\":\"%s\",\"producer_id\":\"%s\",\"uptime_ms\":%" PRIu64 "%s%s%s}",
        q->device,q->boot,q->producer,now,challenge?",\"challenge\":\"":"",challenge?challenge:"",challenge?"\"":"");
    return finish(n,cap,len);
}
bool nv_control_recovery(const struct nv_spool *q,char *out,size_t cap,size_t *len){
    if(!ids(q)||!q->state.pending||!nv_uuid(q->state.batch)||!out||!len||!cap)return false;
    int n=snprintf(out,cap,"{\"schema_version\":2,\"device_id\":\"%s\",\"boot_id\":\"%s\",\"producer_id\":\"%s\",\"batch_id\":\"%s\"}",
        q->device,q->boot,q->producer,q->state.batch);
    return finish(n,cap,len);
}
