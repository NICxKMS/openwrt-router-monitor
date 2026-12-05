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
    if(root)json_object_put(root);
    json_tokener_free(t);
    if(ok)*out=r;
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
bool nv_adguard_capture(bool enabled,unsigned port,const char *address,const char *credentials,struct nv_adguard *out){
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
    OPT(CURLOPT_CONNECTTIMEOUT_MS,500L);OPT(CURLOPT_TIMEOUT_MS,2000L);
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
    curl_easy_cleanup(c);curl_global_cleanup();
done:
    if(auth>=0)close(auth);
    if(dir>=0)close(dir);
    return nv_boot_ms(&out->source_ms);
}
