#define _GNU_SOURCE
#include "adguard.h"
#include "clock.h"
#include <curl/curl.h>
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <json-c/json.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#define LIMIT 32768u
#define MAX_COUNT UINT64_C(9007199254740991)
static bool count(struct json_object *root,const char *key,uint64_t *out){
    struct json_object *v;
    if(!json_object_object_get_ex(root,key,&v)||!json_object_is_type(v,json_type_int)||json_object_get_int64(v)<0)return false;
    uint64_t x=json_object_get_uint64(v);if(x>MAX_COUNT)return false;
    *out=x;return true;
}
bool nv_adguard_parse(const char *body,size_t len,struct nv_adguard *out){
    if(!out||!body||!len||len>LIMIT||memchr(body,0,len))return false;
    struct json_tokener *t=json_tokener_new_ex(16);if(!t)return false;
    json_tokener_set_flags(t,JSON_TOKENER_STRICT|JSON_TOKENER_VALIDATE_UTF8);
    struct json_object *root=json_tokener_parse_ex(t,body,(int)len);
    struct nv_adguard r={.status=NV_AG_OBSERVED};
    bool ok=json_tokener_get_error(t)==json_tokener_success&&json_tokener_get_parse_end(t)==len&&
        root&&json_object_is_type(root,json_type_object)&&count(root,"num_dns_queries",&r.queries)&&
        count(root,"num_blocked_filtering",&r.blocked)&&r.blocked<=r.queries;
    struct json_object *avg;
    if(ok&&r.queries&&json_object_object_get_ex(root,"avg_processing_time",&avg)&&
       (json_object_is_type(avg,json_type_double)||json_object_is_type(avg,json_type_int))){
        double x=json_object_get_double(avg);
        if(isfinite(x)&&x>=0&&x<=3600){r.average_valid=true;r.average_ms=x*1000;}
    }
    static const char *const protection[]={"num_replaced_safebrowsing","num_replaced_safesearch","num_replaced_parental"};
    if(ok)for(unsigned i=0;i<3;i++){
        uint64_t n;
        if(count(root,protection[i],&n)&&n<=r.queries){r.protection_present|=(uint8_t)(1u<<i);r.protection[i]=n;}
    }
    if(root)json_object_put(root);
    json_tokener_free(t);
    if(ok)*out=r;
    return ok;
}
static enum nv_ag_log_state parse_log_state(const char *body,size_t len){
    if(!body||!len||len>LIMIT||memchr(body,0,len))return NV_AG_LOG_UNKNOWN;
    struct json_tokener *t=json_tokener_new_ex(16);if(!t)return NV_AG_LOG_UNKNOWN;
    json_tokener_set_flags(t,JSON_TOKENER_STRICT|JSON_TOKENER_VALIDATE_UTF8);
    struct json_object *root=json_tokener_parse_ex(t,body,(int)len),*v=NULL;
    enum nv_ag_log_state result=NV_AG_LOG_UNKNOWN;
    if(json_tokener_get_error(t)==json_tokener_success&&json_tokener_get_parse_end(t)==len&&
       root&&json_object_is_type(root,json_type_object)&&json_object_object_get_ex(root,"enabled",&v)&&
       json_object_is_type(v,json_type_boolean))result=json_object_get_boolean(v)?NV_AG_LOG_ENABLED:NV_AG_LOG_DISABLED;
    if(root)json_object_put(root);
    json_tokener_free(t);return result;
}
/* Bounded aggregate-only query sample. No names, addresses, timestamps,
 * answers, upstreams, or individual rows survive this projection. */
static bool sample_latency(struct json_object *row,double *out){
    struct json_object *v=NULL;
    if(!json_object_object_get_ex(row,"elapsedMs",&v)||!json_object_is_type(v,json_type_string))return false;
    const char *p=json_object_get_string(v);size_t n=(size_t)json_object_get_string_len(v);
    if(!p||!n||n>24||strlen(p)!=n||*p<'0'||*p>'9')return false;
    size_t digits=strspn(p,"0123456789");
    if(digits<n&&(p[digits]!='.'||digits+1==n||strspn(p+digits+1,"0123456789")!=n-digits-1))return false;
    char *end=NULL;errno=0;double value=strtod(p,&end);
    if(errno||!end||*end||!isfinite(value)||value<0||value>3600000)return false;
    *out=value;return true;
}
static bool parse_sample(const char *body,size_t len,struct nv_ag_sample *out){
    if(!body||!len||len>LIMIT||memchr(body,0,len))return false;
    struct json_tokener *t=json_tokener_new_ex(16);if(!t)return false;
    json_tokener_set_flags(t,JSON_TOKENER_STRICT|JSON_TOKENER_VALIDATE_UTF8);
    struct json_object *root=json_tokener_parse_ex(t,body,(int)len),*rows=NULL;
    bool ok=json_tokener_get_error(t)==json_tokener_success&&json_tokener_get_parse_end(t)==len&&
        root&&json_object_is_type(root,json_type_object)&&json_object_object_get_ex(root,"data",&rows)&&
        json_object_is_type(rows,json_type_array)&&json_object_array_length(rows)<=NV_AG_SAMPLE_LIMIT;
    struct nv_ag_sample r={.status=NV_AG_SAMPLE_OBSERVED};double sum=0;
    static const char *const statuses[]={"NOERROR","NXDOMAIN","SERVFAIL","REFUSED"};
    if(ok){
        r.records=(uint32_t)json_object_array_length(rows);
        for(unsigned i=0;i<r.records;i++){
            struct json_object *row=json_object_array_get_idx(rows,i),*v=NULL;
            if(!row||!json_object_is_type(row,json_type_object)){ok=false;break;}
            unsigned k=5;
            if(json_object_object_get_ex(row,"status",&v)&&json_object_is_type(v,json_type_string)&&json_object_get_string_len(v)>0){
                const char *s=json_object_get_string(v);k=4;
                for(unsigned j=0;j<4;j++)if(strlen(statuses[j])==(size_t)json_object_get_string_len(v)&&!strcmp(s,statuses[j])){k=j;break;}
            }
            r.response[k]++;
            if(json_object_object_get_ex(row,"cached",&v)&&json_object_is_type(v,json_type_boolean)){
                r.cache_known++;if(json_object_get_boolean(v))r.cache_hits++;
            }
            double ms;
            if(sample_latency(row,&ms)){r.latency_known++;sum+=ms;}
        }
    }
    if(root)json_object_put(root);
    json_tokener_free(t);
    if(ok){if(r.latency_known)r.average_ms=sum/r.latency_known;*out=r;}
    return ok;
}
struct reply{char data[LIMIT];size_t len;};
static size_t receive(char *buf,size_t size,size_t n,void *arg){
    struct reply *r=arg;
    if(size&&n>SIZE_MAX/size)return 0;
    size_t bytes=size*n;if(bytes>sizeof r->data-r->len)return 0;
    memcpy(r->data+r->len,buf,bytes);r->len+=bytes;return bytes;
}
static bool private_dir(int fd){
    struct stat s;return !fstat(fd,&s)&&S_ISDIR(s.st_mode)&&s.st_uid==geteuid()&&!(s.st_mode&022);
}
static bool private_file(int fd){
    struct stat s;return !fstat(fd,&s)&&S_ISREG(s.st_mode)&&s.st_uid==geteuid()&&(s.st_mode&0777)==0600&&s.st_nlink==1&&s.st_size>0&&s.st_size<=4096;
}
/* Only an exact address assigned to an up interface on this router.
 * Numeric IPv4, no names, redirects, proxies or network discovery. */
static bool local_ipv4(const char *address){
    struct in_addr ip;char canonical[INET_ADDRSTRLEN];
    if(!address||inet_pton(AF_INET,address,&ip)!=1||!inet_ntop(AF_INET,&ip,canonical,sizeof canonical)||strcmp(address,canonical))return false;
    uint32_t value=ntohl(ip.s_addr);
    if(!value||value==UINT32_MAX||(value>>28)==14u)return false;
    struct ifaddrs *interfaces=NULL;
    if(getifaddrs(&interfaces))return false;
    bool found=false;
    for(const struct ifaddrs *i=interfaces;i;i=i->ifa_next){
        if(i->ifa_addr&&i->ifa_addr->sa_family==AF_INET&&(i->ifa_flags&IFF_UP)){
            const struct sockaddr_in *a=(const struct sockaddr_in *)(const void *)i->ifa_addr;
            if(a->sin_addr.s_addr==ip.s_addr){found=true;break;}
        }
    }
    freeifaddrs(interfaces);return found;
}
static int local_connection(void *arg,char *peer,char *source,int peer_port,int source_port){
    (void)peer_port;(void)source_port;
    const char *address=arg;
    return peer&&source&&!strcmp(peer,address)&&!strcmp(source,address)&&local_ipv4(address)?
        CURL_PREREQFUNC_OK:CURL_PREREQFUNC_ABORT;
}
bool nv_adguard_capture_extended(bool enabled,bool extended,unsigned port,const char *address,const char *credentials,struct nv_adguard *out){
    if(!out)return false;
    *out=(struct nv_adguard){.status=NV_AG_DISABLED};
    if(!enabled)return nv_boot_ms(&out->source_ms);
    out->status=NV_AG_INVALID_CONFIG;
    if(!address||!*address)address="127.0.0.1";
    if(!port||port>65535||!local_ipv4(address)||!credentials||credentials[0]!='/')return nv_boot_ms(&out->source_ms);
    int dir=open(credentials,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC),auth=-1;
    if(dir>=0){
        if(!private_dir(dir))goto done;
        auth=openat(dir,"adguard.netrc",O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
        if(auth<0&&errno!=ENOENT)goto done;
        if(auth>=0&&!private_file(auth))goto done;
    }else if(errno!=ENOENT)goto done;
    out->status=NV_AG_QUERY_FAILED;
    if(curl_global_init(CURL_GLOBAL_DEFAULT)!=CURLE_OK)goto done;
    CURL *c=curl_easy_init();
    if(!c){curl_global_cleanup();goto done;}
    struct reply r={0};char url[96],path[64];long code=0;
    int n=snprintf(url,sizeof url,"http://%s:%u/control/stats?recent=3600000",address,port);
    bool ok=n>0&&(size_t)n<sizeof url;
#define OPT(k,v) do{if(ok&&curl_easy_setopt(c,k,v)!=CURLE_OK)ok=false;}while(0)
    OPT(CURLOPT_URL,url);OPT(CURLOPT_PROTOCOLS_STR,"http");OPT(CURLOPT_PROXY,"");
    OPT(CURLOPT_FOLLOWLOCATION,0L);OPT(CURLOPT_NOSIGNAL,1L);
    OPT(CURLOPT_IPRESOLVE,(long)CURL_IPRESOLVE_V4);
    OPT(CURLOPT_INTERFACE,address);
    OPT(CURLOPT_PREREQFUNCTION,local_connection);OPT(CURLOPT_PREREQDATA,address);
    // The existing service helper has a five-second outer deadline;
    // ubus and nftables can consume 2.75 seconds before this call.
    // Extended mode: 1000 + 400 + 400 ms maximum, without extra retries.
    OPT(CURLOPT_CONNECTTIMEOUT_MS,500L);OPT(CURLOPT_TIMEOUT_MS,extended?1000L:2000L);
    OPT(CURLOPT_MAXFILESIZE_LARGE,(curl_off_t)LIMIT);
    OPT(CURLOPT_WRITEFUNCTION,receive);OPT(CURLOPT_WRITEDATA,&r);
    if(auth>=0){
        n=snprintf(path,sizeof path,"/proc/self/fd/%d",auth);
        ok=ok&&n>0&&(size_t)n<sizeof path;
        OPT(CURLOPT_NETRC,(long)CURL_NETRC_REQUIRED);OPT(CURLOPT_NETRC_FILE,path);
    }
#undef OPT
    if(ok&&curl_easy_perform(c)==CURLE_OK&&curl_easy_getinfo(c,CURLINFO_RESPONSE_CODE,&code)==CURLE_OK){
        if(code==401||code==403)out->status=NV_AG_AUTH_REQUIRED;
        else if(code==200){
            out->status=NV_AG_INVALID_RESPONSE;
            (void)nv_adguard_parse(r.data,r.len,out);
        }
    }
    // Only query fixed configuration metadata after the authenticated stats
    // request succeeds. No query log entries or settings values are exported.
    if(extended&&out->status==NV_AG_OBSERVED){
        out->query_log=NV_AG_LOG_UNKNOWN;
        r.len=0;code=0;
        n=snprintf(url,sizeof url,"http://%s:%u/control/querylog/config",address,port);
        if(n>0&&(size_t)n<sizeof url&&curl_easy_setopt(c,CURLOPT_URL,url)==CURLE_OK&&
           curl_easy_setopt(c,CURLOPT_TIMEOUT_MS,400L)==CURLE_OK&&
           curl_easy_perform(c)==CURLE_OK&&curl_easy_getinfo(c,CURLINFO_RESPONSE_CODE,&code)==CURLE_OK&&code==200)
            out->query_log=parse_log_state(r.data,r.len);
        if(out->query_log==NV_AG_LOG_ENABLED){
            out->sample.status=NV_AG_SAMPLE_UNAVAILABLE;
            r.len=0;code=0;
            n=snprintf(url,sizeof url,"http://%s:%u/control/querylog?limit=16",address,port);
            if(n>0&&(size_t)n<sizeof url&&curl_easy_setopt(c,CURLOPT_URL,url)==CURLE_OK&&
               curl_easy_perform(c)==CURLE_OK&&curl_easy_getinfo(c,CURLINFO_RESPONSE_CODE,&code)==CURLE_OK&&code==200)
                (void)parse_sample(r.data,r.len,&out->sample);
        }

    }
    if(!extended){out->protection_present=0;memset(out->protection,0,sizeof out->protection);}
    curl_easy_cleanup(c);curl_global_cleanup();
done:
    if(auth>=0)close(auth);
    if(dir>=0)close(dir);
    return nv_boot_ms(&out->source_ms);
}

bool nv_adguard_capture(bool enabled,unsigned port,const char *address,const char *credentials,struct nv_adguard *out){
    return nv_adguard_capture_extended(enabled,false,port,address,credentials,out);
}
