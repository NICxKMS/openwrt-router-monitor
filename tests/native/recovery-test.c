#define _GNU_SOURCE
#include "control-wire.h"
#include "retry.h"
#include "clock.h"
#include <assert.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static const char device[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char producer[]="22222222-2222-4222-8222-222222222222";
static void put(struct nv_spool *q,unsigned code,uint64_t seq){
    if(code>NV_PERIODIC_COUNT){uint64_t got;assert(nv_spool_reserve_event(q,code,&got)&&got==seq);}
    char b[512];int n=snprintf(b,sizeof b,"{\"stream\":\"%s\",\"seq\":%" PRIu64 ",\"policy_revision\":1,\"source_ms\":1000,\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"partial\"}",nv_stream(code)->name,seq);
    assert(n>0&&(size_t)n<sizeof b&&nv_spool_put(q,code,seq,1,1000,1000,b,(size_t)n)==NV_SPOOL_STORED);
}
static void seal(struct nv_spool *q,unsigned num){
    char id[37];assert(snprintf(id,sizeof id,"33333333-3333-4333-8333-%012u",num)==36);
    assert(nv_spool_seal(q,id,2000,false,128)==NV_SPOOL_STORED);
}
static size_t pinned(struct nv_spool *q){
    size_t n=0;for(size_t i=0;i<q->state.count;i++)if(q->state.item[i].pinned)n++;
    return n;
}
static enum nv_fence_result fence(struct nv_spool *q){
    char b[256];int n=snprintf(b,sizeof b,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"abandoned\":true}",q->device,q->state.batch);
    assert(n>0&&(size_t)n<sizeof b);
    return nv_spool_resolve_fence(q,b,(size_t)n);
}
static void control(void){
    struct nv_diagnostic_job job;
    const char empty[]="{\"request\":null}";
    const char valid[]="{\"request\":{\"id\":\"11111111-1111-4111-8111-111111111111\",\"kind\":\"ppe\",\"expires_at\":\"2028-02-29T12:00:00+05:30\"}}";
    assert(nv_control_diagnostic(empty,sizeof empty-1,&job)&&job.kind==0);
    assert(nv_control_diagnostic(valid,sizeof valid-1,&job)&&job.kind==NV_DIAG_PPE&&!strcmp(job.id,boot));
    const char packages[]="{\"request\":{\"id\":\"11111111-1111-4111-8111-111111111111\",\"kind\":\"packages\",\"expires_at\":\"2028-01-01T00:00:00Z\"}}";
    assert(nv_control_diagnostic(packages,sizeof packages-1,&job)&&job.kind==NV_DIAG_PACKAGES);
    const char *bad_jobs[]={"{\"request\":null,\"request\":null}","{\"request\":{\"id\":\"11111111-1111-4111-8111-111111111111\",\"kind\":\"ppe\",\"expires_at\":\"2027-02-29T00:00:00Z\"}}","{\"request\":null}{}","{\"request\":{\"id\":\"invalid\",\"kind\":\"system\",\"expires_at\":\"2028-01-01T00:00:00Z\"}}"};
    for(size_t i=0;i<sizeof bad_jobs/sizeof bad_jobs[0];i++)assert(!nv_control_diagnostic(bad_jobs[i],strlen(bad_jobs[i]),&job));

    char challenge[37];bool active=false;
    const char good[]="{ \"challenge\" : \"12345678-1234-4123-8123-123456789abc\" }";
    assert(nv_control_challenge(good,sizeof good-1,challenge)&&!strcmp(challenge,device));
    const char duplicate[]="{\"challenge\":\"12345678-1234-4123-8123-123456789abc\",\"challenge\":\"12345678-1234-4123-8123-123456789abc\"}";
    assert(!nv_control_challenge(duplicate,sizeof duplicate-1,challenge));
    const char reg[]="{\"active\":true,\"schema_version\":2,\"producer_key\":\"9223372036854775807\"}";
    assert(nv_control_registered(reg,sizeof reg-1,&active)&&active);
    const char *bad[]={"{\"active\":1,\"schema_version\":2,\"producer_key\":\"1\"}","{\"active\":true,\"schema_version\":02,\"producer_key\":\"1\"}",
        "{\"active\":true,\"schema_version\":2,\"producer_key\":\"9223372036854775808\"}","{\"active\":true,\"schema_version\":2,\"producer_key\":\"01\"}",
        "{\"active\":true,\"schema_version\":2,\"producer_key\":\"1\"}{}","{\"active\":true,\"schema_version\":2,\"producer_key\":\"1\",\"other\":0}"};
    for(size_t i=0;i<sizeof bad/sizeof bad[0];i++)assert(!nv_control_registered(bad[i],strlen(bad[i]),&active));
    const char err[]="{\"error\":\"registration_daily_quota\"}";
    assert(nv_control_error(err,sizeof err-1)==NV_SERVER_REG_DAILY);
    const char err2[]="{\"error\":\"validation_failed\",\"error\":\"invalid_gzip\"}";
    assert(nv_control_error(err2,sizeof err2-1)==NV_SERVER_UNKNOWN);
    struct nv_retry r;
    nv_retry_reset(&r,1000,false);assert(r.base==5&&r.due_ms==1000&&!r.paused);
    nv_retry_failure(&r,1000,NV_RETRY_TRANSIENT,0,0);assert(r.base==10&&r.due_ms==6000);
    nv_retry_failure(&r,1000,NV_RETRY_QUOTA,180,0);assert(r.base==120&&r.due_ms==181000);
    nv_retry_failure(&r,1000,NV_RETRY_AUTH,0,UINT32_MAX);assert(r.base==900&&r.due_ms==901000&&r.paused);
    nv_retry_reset(&r,NV_WIRE_TIME_MAX-1,true);assert(r.due_ms==NV_WIRE_TIME_MAX&&!r.paused);
}
int main(void){
    control();
    char path[]="/dev/shm/nicx-fence.XXXXXX";assert(mkdtemp(path));
    int d=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(d>=0);
    struct nv_spool q;assert(nv_spool_open(&q,d,device,boot,producer,true));
    for(uint64_t i=1;i<=5;i++)put(&q,2,i);
    put(&q,19,1);seal(&q,1);assert(pinned(&q)==6);
    put(&q,19,2);assert(nv_spool_withdraw(&q,1u<<18));
    assert(q.state.count==6&&q.state.withdraw_mask==(1u<<18)&&q.state.loss[18][NV_PRIVACY]==1);
    char original[NV_BATCH_BYTES],again[NV_BATCH_BYTES];size_t n,m;
    assert(nv_spool_read_pending(&q,original,sizeof original,&n));
    nv_spool_close(&q);assert(nv_spool_open(&q,d,device,boot,producer,false));
    assert(q.state.withdraw_mask==(1u<<18)&&nv_spool_read_pending(&q,again,sizeof again,&m)&&n==m&&!memcmp(original,again,n));
    assert(fence(&q)==NV_FENCE_SETTLED&&!q.state.pending&&q.state.count==5&&q.state.loss[18][NV_PRIVACY]==2);
    assert(fence(&q)==NV_FENCE_INVALID);
    seal(&q,2);assert(pinned(&q)==5);
    assert(nv_spool_request_recovery(&q,true,0)&&fence(&q)==NV_FENCE_SETTLED&&q.state.isolation_limit==3);
    nv_spool_close(&q);assert(nv_spool_open(&q,d,device,boot,producer,false)&&q.state.isolation_limit==3);
    seal(&q,3);assert(pinned(&q)==3);
    assert(nv_spool_request_recovery(&q,true,0)&&fence(&q)==NV_FENCE_SETTLED&&q.state.isolation_limit==2);
    seal(&q,4);assert(pinned(&q)==2);
    assert(nv_spool_request_recovery(&q,true,0)&&fence(&q)==NV_FENCE_SETTLED&&q.state.isolation_limit==1);
    seal(&q,5);assert(pinned(&q)==1);
    assert(nv_spool_request_recovery(&q,true,0)&&fence(&q)==NV_FENCE_SETTLED&&q.state.count==4&&q.state.quarantine_streak==1&&q.state.loss[1][NV_QUARANTINED]==1);
    // Three confirmed singleton failures count once each. Fourth
    // remains retained and review-gated across restarts.
    for(unsigned i=6;i<=8;i++){
        char id[37];assert(snprintf(id,sizeof id,"33333333-3333-4333-8333-%012u",i)==36);
        assert(nv_spool_seal(&q,id,2000,false,1)==NV_SPOOL_STORED&&nv_spool_request_recovery(&q,true,0));
        assert(fence(&q)==(i==8?NV_FENCE_REVIEW:NV_FENCE_SETTLED));
    }
    assert(q.state.review_required&&q.state.pending&&q.state.count==2&&q.state.quarantine_streak==3&&q.state.loss[1][NV_QUARANTINED]==3);
    nv_spool_close(&q);assert(nv_spool_open(&q,d,device,boot,producer,false)&&q.state.review_required);
    assert(fence(&q)==NV_FENCE_REVIEW&&q.state.loss[1][NV_QUARANTINED]==3);
    nv_spool_close(&q);
    // Fixed fixture paths only.
    assert(!unlinkat(d,"spool-state",0)&&!unlinkat(d,"spool.lock",0)&&!unlinkat(d,"pending-body",0));
    assert(!unlinkat(d,"i02-0000000000000004",0)&&!unlinkat(d,"i02-0000000000000005",0));
    assert(!close(d)&&!rmdir(path));
    char split_path[]="/dev/shm/nicx-split.XXXXXX";assert(mkdtemp(split_path));
    d=open(split_path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(d>=0);
    assert(nv_spool_open(&q,d,device,boot,producer,true));
    put(&q,2,1);put(&q,2,2);seal(&q,20);assert(pinned(&q)==2);
    assert(nv_spool_request_recovery(&q,true,0)&&fence(&q)==NV_FENCE_SETTLED);
    seal(&q,21);assert(pinned(&q)==1);
    char reply[512];int rn=snprintf(reply,sizeof reply,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"items\":[{\"stream\":\"memory\",\"seq\":1,\"status\":\"stored\"}]}",device,q.state.batch);
    assert(rn>0&&(size_t)rn<sizeof reply&&nv_spool_receipt(&q,reply,(size_t)rn));
    put(&q,20,1);
    nv_spool_close(&q);assert(nv_spool_open(&q,d,device,boot,producer,false));
    seal(&q,22);assert(pinned(&q)==1&&q.state.count==2);
    for(size_t i=0;i<q.state.count;i++)assert(q.state.item[i].pinned==(q.state.item[i].code==2&&q.state.item[i].seq==2));
    nv_spool_close(&q);
    assert(!unlinkat(d,"spool-state",0)&&!unlinkat(d,"spool.lock",0)&&!unlinkat(d,"pending-body",0));
    assert(!unlinkat(d,"i02-0000000000000002",0)&&!unlinkat(d,"i20-0000000000000001",0));
    assert(!close(d)&&!rmdir(split_path));
    puts("PASS durable withdrawal, restart split limits, exact fenced quarantine/review, strict control replies and retry bounds");
    return 0;
}
