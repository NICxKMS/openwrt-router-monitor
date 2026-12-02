#define _GNU_SOURCE
#include "control-wire.h"
#include "clock.h"
#include "event.h"
#include "http-protocol.h"
#include <assert.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static uint32_t rng=UINT32_C(0x2c29d47b);
static uint32_t random_word(void){
    rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;return rng;
}
static const char device[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char producer[]="22222222-2222-4222-8222-222222222222";
static const char batch[]="33333333-3333-4333-8333-333333333333";
static const char item[]="{\"stream\":\"memory\",\"seq\":1,\"policy_revision\":1,\"source_ms\":10000,\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"values\":{\"mem_total_kb\":100,\"mem_available_kb\":50}}";
static const char valid_receipt[]="{\"schema_version\":2,\"device_id\":\"12345678-1234-4123-8123-123456789abc\",\"batch_id\":\"33333333-3333-4333-8333-333333333333\",\"items\":[{\"stream\":\"memory\",\"seq\":1,\"status\":\"stored\"}]}";
static const char valid_fence[]="{\"schema_version\":2,\"device_id\":\"12345678-1234-4123-8123-123456789abc\",\"batch_id\":\"33333333-3333-4333-8333-333333333333\",\"abandoned\":true}";
static void controls(const char *data,size_t len){
    char id[37];memset(id,0xa5,sizeof id);
    if(nv_control_challenge(data,len,id))assert(nv_uuid(id));
    bool active=false;
    (void)nv_control_registered(data,len,&active);
    struct nv_diagnostic_job job;
    if(nv_control_diagnostic(data,len,&job))assert(!job.kind||nv_uuid(job.id));
    enum nv_server_error error=nv_control_error(data,len);
    assert(error>=NV_SERVER_UNKNOWN&&error<=NV_SERVER_PRODUCER_INACTIVE);
    struct nv_log_event e;
    enum nv_log_parse parsed=nv_log_parse_event(random_word(),random_word()%192u,false,data,len,&e);
    assert(parsed>=NV_LOG_INVALID&&parsed<=NV_LOG_SAFE);
    if(parsed==NV_LOG_SAFE)assert(nv_log_event_valid(&e));
}
/* Mutate exact-length buffers, including embedded NUL and invalid UTF-8.
 * Allocation immediately adjacent to ASan redzones tests accidental
 * C-string assumptions in length-delimited input. */
static void mutate(const char *seed,size_t count){
    size_t n=strlen(seed);
    for(size_t i=0;i<count;i++){
        size_t len=i%4==0?random_word()%513u:n;
        char *data=malloc(len?len:1);assert(data);
        for(size_t j=0;j<len;j++)data[j]=j<n?seed[j]:(char)(random_word()&255u);
        if(len)for(unsigned j=0;j<1+random_word()%8u;j++)data[random_word()%len]=(char)(random_word()&255u);
        controls(data,len);
        free(data);
    }
}
static void receipt_faults(void){
    char path[]="/dev/shm/nicx-parser-fault.XXXXXX";assert(mkdtemp(path));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    struct nv_spool q;
    assert(nv_spool_open(&q,fd,device,boot,producer,true));
    const char *const malformed[]={
        "{\"stream\":\"memory\",\"seq\":1,\"seq\":1,\"policy_revision\":1,\"source_ms\":10000}",
        "{\"stream\":\"memory\",\"seq\":1,\"policy_revision\":1,\"source_ms\":10000,\"detail\":{\"__proto__\":{}}}",
        "{\"stream\":\"memory\",\"seq\":1,\"policy_revision\":1,\"source_ms\":10000,\"detail\":{\"bad\":\"\xff\"}}",
        "{\"stream\":\"memory\",\"seq\":1,\"policy_revision\":1,\"source_ms\":10000,\"detail\":{\"too\":9007199254740992}}",
        "{\"stream\":\"memory\",\"seq\":1,\"policy_revision\":1,\"source_ms\":10000,\"detail\":{\"deep\":[[[[[[[[[[0]]]]]]]]]]}}"
    };
    for(size_t i=0;i<sizeof malformed/sizeof malformed[0];i++)
        assert(nv_spool_put(&q,2,1,1,10000,10000,malformed[i],strlen(malformed[i]))==NV_SPOOL_ERROR);
    assert(!q.state.count&&!q.state.highwater[1]&&!q.poisoned);
    assert(nv_spool_put(&q,2,1,1,10000,10000,item,sizeof item-1)==NV_SPOOL_STORED);
    assert(nv_spool_seal(&q,batch,10000,false,128)==NV_SPOOL_STORED);
    const struct nv_spool_state before=q.state;
    char pending[4096],again[4096];size_t len,got;
    assert(nv_spool_read_pending(&q,pending,sizeof pending,&len));
    // Guaranteed-invalid prefixes/trailing bytes and wrong identities.
    // Never submit an otherwise valid mutated disposition: stored,
    // duplicate and rejected have distinct legitimate meanings.
    for(size_t i=0;i<sizeof valid_receipt-1;i++){
        assert(!nv_spool_receipt(&q,valid_receipt,i));
        assert(!nv_spool_abandoned(&q,valid_fence,i<sizeof valid_fence-1?i:0));
    }
    for(unsigned i=0;i<2048;i++){
        char raw[sizeof valid_receipt+8];
        memcpy(raw,valid_receipt,sizeof valid_receipt-1);
        raw[sizeof valid_receipt-1]=0;
        raw[sizeof valid_receipt]=(char)(random_word()&255u);
        assert(!nv_spool_receipt(&q,raw,sizeof valid_receipt+1));
        char *wrong=strstr(raw,device);assert(wrong);wrong[0]='f';
        assert(!nv_spool_receipt(&q,raw,sizeof valid_receipt-1));
        assert(!memcmp(&before,&q.state,sizeof before)&&!q.poisoned);
    }
    assert(nv_spool_read_pending(&q,again,sizeof again,&got)&&got==len&&!memcmp(again,pending,len));
    assert(nv_spool_receipt(&q,valid_receipt,sizeof valid_receipt-1)&&!q.state.pending&&!q.state.count);
    nv_spool_close(&q);
    assert(!unlinkat(fd,"spool-state",0)&&!unlinkat(fd,"spool.lock",0)&&!close(fd)&&!rmdir(path));
}
int main(void){
    static const char *const seeds[]={
        "{\"challenge\":\"33333333-3333-4333-8333-333333333333\"}",
        "{\"schema_version\":2,\"active\":true,\"producer_key\":\"9223372036854775807\"}",
        "{\"request\":{\"id\":\"33333333-3333-4333-8333-333333333333\",\"kind\":\"system\",\"expires_at\":\"2028-02-29T12:00:00Z\"}}",
        "{\"request\":null}","{\"error\":\"invalid_gzip\"}",
        "dnsmasq[123]: query[A] private.example from 192.168.1.2",
        "daemon: Authorization: Bearer synthetic-secret",
        "kernel: peer fe80::1 link changed",valid_receipt,valid_fence
    };
    for(size_t i=0;i<sizeof seeds/sizeof seeds[0];i++)mutate(seeds[i],2048);
    struct nv_log_event e;
    const char raw[]="daemon: password=synthetic-secret";
    assert(nv_log_parse_event(1,3,false,raw,sizeof raw-1,&e)==NV_LOG_SAFE&&!strstr(e.message,"synthetic-secret"));
    const char query[]="dnsmasq[1]: query[A] private.example from 192.168.1.2";
    assert(nv_log_parse_event(1,3,false,query,sizeof query-1,&e)==NV_LOG_FILTERED);
    char big[4097];memset(big,'a',sizeof big);
    assert(nv_log_parse_event(1,3,true,big,4096,&e)==NV_LOG_SAFE&&nv_log_event_valid(&e));
    assert(nv_log_parse_event(1,3,true,big,4097,&e)==NV_LOG_INVALID);
    receipt_faults();
    puts("PASS deterministic 20480 control/log mutations, 4096 invalid receipt variants, truncations, unchanged pending and valid settlement (seed 0x2c29d47b)");
    return 0;
}
