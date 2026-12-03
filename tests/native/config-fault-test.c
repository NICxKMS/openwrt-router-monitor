#define _GNU_SOURCE
#include "config.h"
#include "credential.h"
#include "clock.h"
#include "spool.h"
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define CHECK(expr) do { if(!(expr)){fprintf(stderr,"%s:%d: %s\n",__FILE__,__LINE__,#expr);abort();} } while(0)
static const char base[]="config telemetry 'main'\n option enabled '1'\n option protocol_version '2'\n option endpoint 'https://fixture.invalid'\n option device_id '12345678-1234-4123-8123-123456789abc'\n option logs_enabled '1'\n option diagnostics_enabled '1'\n option v2_remote_diagnostics '0'\n";
static uint32_t rng=UINT32_C(0x73ed9841);
static uint32_t next(void){rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;return rng;}
static bool check(int fd,const char *dir,const char *data,size_t len){
    int f=openat(fd,"nicx-telemetry",O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC|O_NOFOLLOW,0600);
    CHECK(f>=0&&write(f,data,len)==(ssize_t)len&&!close(f));
    struct nv_configuration c,original;
    memset(&c,0xa5,sizeof c);memcpy(&original,&c,sizeof c);
    bool ok=nv_load_configuration(dir,&c);
    if(ok){
        if(c.local.enabled){
            for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)CHECK(nv_validate(i+1,&c.policies[i]));
            CHECK(c.local.protocol_v2&&nv_origin_valid(c.local.origin)&&nv_uuid(c.local.device));
        }else{
            // Master disable is a stop-only snapshot; no collection policies
            // are consumed or validated in that branch.
            CHECK(!c.local.private_allowed&&!c.local.protocol_v2&&!c.local.origin[0]&&!c.local.device[0]);
            for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
                const struct nv_policy *p=&c.policies[i];
                CHECK(!p->enabled&&!p->publish_s&&!p->sample_s&&!p->points);
            }
        }
        CHECK(!(c.local.private_allowed&~NV_PRIVATE_MASK));
        if(!c.local.enabled)CHECK(!c.local.private_allowed);
    }else CHECK(!memcmp(&c,&original,sizeof c));
    return ok;
}
int main(void){
    char path[]="/dev/shm/nicx-config-fault.XXXXXX";CHECK(mkdtemp(path));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);CHECK(fd>=0);
    CHECK(check(fd,path,base,sizeof base-1));
    const char *const suffix[]={
        " option v2_cpu_sample '4294967296'\n",
        " option v2_cpu_publish '-1'\n",
        " list enabled '1'\n",
        " option enabled 'true'\n",
        " option v2_remote_diagnostics '2'\n",
        " option endpoint 'http://fixture.invalid'\n",
        " option device_id 'not-a-uuid'\n",
        " option log_severity '8'\n",
        " option v2_memory_sample '00010'\n"
    };
    char data[16385];
    for(size_t i=0;i<sizeof suffix/sizeof suffix[0];i++){
        int n=snprintf(data,sizeof data,"%s%s",base,suffix[i]);CHECK(n>0&&(size_t)n<sizeof data);
        CHECK(!check(fd,path,data,(size_t)n));
    }
    int disabled=snprintf(data,sizeof data,"%s option enabled '0'\n option log_severity 'invalid'\n option v2_cpu_publish '-1'\n",base);
    CHECK(disabled>0&&(size_t)disabled<sizeof data&&check(fd,path,data,(size_t)disabled));
    memset(data,'x',sizeof data);CHECK(!check(fd,path,data,sizeof data));
    memcpy(data,base,sizeof base);CHECK(!check(fd,path,data,sizeof base));
    for(unsigned i=0;i<1024;i++){
        size_t n=i%4==0?next()%sizeof base:sizeof base-1;
        memcpy(data,base,n);
        for(unsigned j=0;j<4&&n;j++)data[next()%n]=(char)(next()&255u);
        (void)check(fd,path,data,n);
    }
    CHECK(check(fd,path,base,sizeof base-1));
    CHECK(!unlinkat(fd,"nicx-telemetry",0)&&!close(fd)&&!rmdir(path));
    puts("PASS 1024 deterministic committed UCI mutations, 11 invalid cases, atomic output and recovery (seed 0x73ed9841)");
    return 0;
}
