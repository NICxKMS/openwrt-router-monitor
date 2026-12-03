/* Matched local SDK feasibility workload, not the production daemon.
 * Fixed fixture sources, bounded queue, monotonic clock, verified HTTPS.
 */
#define _POSIX_C_SOURCE 200809L
#include "core.h"
#include "clock.h"
#include "readers.h"
#include <curl/curl.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

enum { SAMPLES=128, BATCH=16, CAP=8192 };
struct response { char data[32]; size_t len; };
static size_t receive(char *data,size_t size,size_t n,void *arg){
    struct response *r=arg;
    if(size&&n>SIZE_MAX/size)return 0;
    size_t len=size*n;
    if(len>sizeof r->data-r->len)return 0;
    memcpy(r->data+r->len,data,len);r->len+=len;return len;
}
static bool post(CURL *c,const char *url,const char *ca,const char *body,size_t len){
    struct response r={0};long status=0;
#define OPT(k,v) if(curl_easy_setopt(c,k,v)!=CURLE_OK)return false
    OPT(CURLOPT_URL,url);OPT(CURLOPT_CAINFO,ca);
    OPT(CURLOPT_PROTOCOLS_STR,"https");OPT(CURLOPT_FOLLOWLOCATION,0L);
    OPT(CURLOPT_SSL_VERIFYPEER,1L);OPT(CURLOPT_SSL_VERIFYHOST,2L);
    OPT(CURLOPT_PROXY,"");OPT(CURLOPT_NOSIGNAL,1L);
    OPT(CURLOPT_CONNECTTIMEOUT_MS,1000L);OPT(CURLOPT_TIMEOUT_MS,3000L);
    OPT(CURLOPT_POSTFIELDS,body);OPT(CURLOPT_POSTFIELDSIZE,(long)len);
    OPT(CURLOPT_WRITEFUNCTION,receive);OPT(CURLOPT_WRITEDATA,&r);
#undef OPT
    return curl_easy_perform(c)==CURLE_OK&&curl_easy_getinfo(c,CURLINFO_RESPONSE_CODE,&status)==CURLE_OK&&status==200&&r.len==2&&!memcmp(r.data,"ok",2);
}
int main(int argc,char **argv){
    if(argc!=4||strncmp(argv[2],"https://127.0.0.1:",sizeof("https://127.0.0.1:")-1))return 2;
    if(curl_global_init(CURL_GLOBAL_DEFAULT)!=CURLE_OK)return 2;
    CURL *c=curl_easy_init();if(!c)return 2;
    static char scratch[NV_PROC_SCRATCH_MAX],body[CAP];
    struct timespec deadline;if(clock_gettime(CLOCK_MONOTONIC,&deadline))return 2;
    size_t used=0;int rc=1;
    for(unsigned i=0;i<SAMPLES;i++){
        char path[1024];int n=snprintf(path,sizeof path,"%s/%u",argv[1],i);
        if(n<=0||(size_t)n>=sizeof path)goto done;
        int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(fd<0)goto done;
        struct nv_cpu_capture cpu;struct nv_memory mem;uint64_t when;bool valid;
        bool ok=nv_capture_cpu(fd,scratch,sizeof scratch,&cpu)&&cpu.stat_valid&&cpu.load_valid&&
            nv_capture_memory(fd,scratch,sizeof scratch,&when,&mem,&valid)&&valid;
        close(fd);if(!ok||!mem.present[NV_MEM_TOTAL]||!mem.present[NV_MEM_AVAILABLE]||!cpu.stat.count||cpu.stat.rows[0].id!=-1)goto done;
        uint64_t ticks=0;
        for(unsigned j=0;j<8;j++){
            if(cpu.stat.rows[0].ticks[j]>UINT64_MAX-ticks)goto done;
            ticks+=cpu.stat.rows[0].ticks[j];
        }
        if(!used)body[used++]='[';
        n=snprintf(body+used,sizeof body-used,"%s[%u,%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%.2f]",i%BATCH?",":"",i,ticks,mem.value[NV_MEM_TOTAL],mem.value[NV_MEM_AVAILABLE],cpu.load1);
        if(n<=0||(size_t)n>=sizeof body-used-1)goto done;
        used+=(size_t)n;
        if(i==0){puts("first");fflush(stdout);}
        if(i%BATCH==BATCH-1){
            body[used++]=']';body[used]='\0';
            if(!post(c,argv[2],argv[3],body,used))goto done;
            used=0;
        }
        deadline.tv_nsec+=20000000L;
        if(deadline.tv_nsec>=1000000000L){deadline.tv_nsec-=1000000000L;deadline.tv_sec++;}
        int e;do{e=clock_nanosleep(CLOCK_MONOTONIC,TIMER_ABSTIME,&deadline,NULL);}while(e==EINTR);
        if(e)goto done;
    }
    puts("done");rc=0;
done:
    curl_easy_cleanup(c);curl_global_cleanup();return rc;
}
