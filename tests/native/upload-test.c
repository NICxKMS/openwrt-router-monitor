#define _GNU_SOURCE
#include "upload.h"
#include "core-wire.h"
#include "clock.h"
#include <assert.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char device[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char producer[]="22222222-2222-4222-8222-222222222222";
static const char origin[]="https://fixture.invalid";
static struct nv_spool q;
static struct nv_upload u;
static struct uloop_timeout poller,watchdog;
static unsigned stage,receipts,claims;
static bool diagnostic_ready_flag;
static uint32_t allowed=NV_PRIVATE_MASK;
static bool consent_read_ok=true;
static bool identity_ready=true;
static unsigned identity_checks;
static bool environment_ready(void *arg){(void)arg;identity_checks++;return identity_ready;}
static int credentials_dir;
static char old_batch[37];
static bool consent(void *arg,uint32_t *out){(void)arg;*out=allowed;return consent_read_ok;}
static void settled(void *arg);
static bool diagnostic_ready(void *arg){(void)arg;return diagnostic_ready_flag;}
static bool diagnostic(void *arg,const struct nv_diagnostic_job *job){
    (void)arg;assert(stage==11&&job->kind==NV_DIAG_PPE&&!strcmp(job->id,boot)&&u.have_receipt);
    claims++;return true;
}
static void credential(char digit){
    char token[NV_TOKEN_BYTES];memcpy(token,"nxd_",4);memset(token+4,digit,64);token[68]=0;
    int fd=openat(credentials_dir,"next",O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);assert(fd>=0);
    char text[512];int n=snprintf(text,sizeof text,"%s\n%s\n%s\n",token,origin,device);
    assert(n>0&&(size_t)n<sizeof text&&write(fd,text,(size_t)n)==n&&!close(fd));
    assert(!renameat(credentials_dir,"next",credentials_dir,"auth"));
    nv_secret_clear(token,sizeof token);nv_secret_clear(text,sizeof text);
}
static void memory(uint64_t seq){
    uint64_t now;assert(nv_boot_ms(&now));
    struct nv_memory m={.value={444272,144192},.present={true,true}};
    struct nv_meta meta={seq,1,now,NULL};char item[1025];size_t n;
    assert(nv_wire_memory(&meta,&m,item,sizeof item,&n));
    assert(nv_spool_put(&q,2,seq,1,now,now,item,n)==NV_SPOOL_STORED);
}
static void log_item(void){
    uint64_t now,seq;assert(nv_boot_ms(&now)&&nv_spool_reserve_event(&q,19,&seq));
    char item[1024];int n=snprintf(item,sizeof item,"{\"stream\":\"logs\",\"seq\":%" PRIu64 ",\"policy_revision\":1,\"source_ms\":%" PRIu64 ",\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"severity\":5,\"service\":\"kernel\",\"message\":\"synthetic private fixture\"}}",seq,now);
    assert(n>0&&(size_t)n<sizeof item&&nv_spool_put(&q,19,seq,1,now,now,item,(size_t)n)==NV_SPOOL_STORED);
}
static void timeout(struct uloop_timeout *t){(void)t;fprintf(stderr,"upload timeout stage=%u status=%u http=%u pending=%d count=%zu registered=%d poison=%d withdraw=%u\n",stage,(unsigned)u.status,u.last_http,q.state.pending,q.state.count,u.registered,q.state.recover_poison,q.state.withdraw_mask);assert(!"upload deadline");}
static void expedite(void){
    // Only this fixture advances retry/next-send deadlines, to avoid
    // sleeping through production delays. Retry arithmetic is tested separately.
    uint64_t now;assert(nv_boot_ms(&now));u.retry.due_ms=now;assert(nv_upload_kick(&u));
}
static void settled(void *arg){
    (void)arg;if(u.have_receipt)receipts++;
    assert(!q.state.pending);
    if(stage==1){
        assert(q.state.count==1&&q.state.loss[18][NV_PRIVACY]==1);stage=2;
    }else if(stage==2){
        assert(!q.state.count&&u.have_receipt&&strcmp(old_batch,q.state.last_batch));
        memory(2);memory(3);stage=3;
    }else if(stage==3){
        assert(q.state.count==2&&q.state.isolation_limit==1);stage=4;
    }else if(stage==4){
        assert(q.state.count==1&&q.state.loss[1][NV_QUARANTINED]==1);stage=5;
    }else if(stage==5){
        assert(!q.state.count&&!q.state.quarantine_streak&&u.allowed==0);
        for(uint64_t seq=4;seq<=12;seq++)memory(seq);
        stage=6;
    }else if(stage==7){
        assert(!q.state.count&&u.receipt_encoding_known&&!u.receipt_gzip);memory(13);stage=8;
    }else if(stage==9){
        assert(!q.state.count&&!strcmp(old_batch,q.state.last_batch)&&u.registered&&u.have_receipt&&q.state.loss[18][NV_PRIVACY]==1);
        allowed=1u<<20;assert(nv_upload_reload(&u,allowed));memory(14);stage=10;
    }
    if(stage<10||stage==10)expedite();
}
static void poll(struct uloop_timeout *t){
    (void)t;
    assert(u.status!=NV_UPLOAD_ERROR);
    if(stage==0&&u.status==NV_UPLOAD_BACKOFF&&u.last_http==200&&q.state.pending){
        assert(q.state.count==2&&!q.state.recover_poison&&u.permitted&&u.allowed==NV_PRIVATE_MASK);
        memcpy(old_batch,q.state.batch,37);
        allowed=0;stage=1;expedite();
    }else if(stage==1&&q.state.withdraw_mask){
        assert(q.state.pending&&!strcmp(q.state.batch,old_batch));expedite();
    }else if((stage==3||stage==4)&&q.state.recover_poison&&u.status==NV_UPLOAD_BACKOFF){
        assert(q.state.pending);expedite();
    }else if(stage==6&&u.plain_only&&u.status==NV_UPLOAD_BACKOFF){
        assert(q.state.pending&&!q.state.recover_poison);stage=7;expedite();
    }else if(stage==8&&u.status==NV_UPLOAD_AUTH){
        assert(u.retry.paused&&q.state.pending&&!q.state.recover_poison);
        memcpy(old_batch,q.state.batch,37);
        // Refresh destination identity while auth remains paused. Neither
        // the failed proof nor its recovery should clear the auth status.
        identity_ready=false;identity_checks=0;stage=80;assert(nv_upload_kick(&u));
    }else if(stage==80&&identity_checks){
        assert(u.status==NV_UPLOAD_AUTH&&u.retry.paused&&q.state.pending&&!strcmp(old_batch,q.state.batch));
        assert(!u.sender.busy);
        identity_ready=true;identity_checks=0;stage=81;assert(nv_upload_kick(&u));
    }else if(stage==81&&identity_checks){
        assert(u.status==NV_UPLOAD_AUTH&&u.retry.paused&&q.state.pending&&!strcmp(old_batch,q.state.batch));
        assert(!u.sender.busy);
        credential('b');stage=9;assert(nv_upload_kick(&u));
    }else if(stage==10&&u.registered&&!q.state.pending&&!q.state.count&&!u.sender.busy){
        assert(!claims&&u.route==NV_ROUTE_TELEMETRY&&u.diagnostic_hint==NV_HINT_EMPTY);
        stage=101;diagnostic_ready_flag=true;expedite();
    }else if(stage==101&&!u.sender.busy){
        assert(!claims&&u.route==NV_ROUTE_TELEMETRY&&u.diagnostic_after_receipt&&u.diagnostic_hint==NV_HINT_EMPTY);
        // A still-empty hint suppresses the poll; expired hints permit fallback.
        u.diagnostic_hint_until=0;stage=11;expedite();
    }else if(stage==11&&claims==1&&!u.sender.busy){
        assert(u.diagnostic_due>u.last_receipt_ms&&!u.diagnostic_after_receipt);
        diagnostic_ready_flag=false;memory(15);stage=12;expedite();
    }else if(stage==12&&!q.state.pending&&!q.state.count&&!u.sender.busy){
        assert(u.diagnostic_hint==NV_HINT_PENDING);diagnostic_ready_flag=true;u.diagnostic_due=0;stage=13;expedite();
    }else if(stage==13&&u.route==NV_ROUTE_DIAGNOSTIC_POLL&&!u.sender.busy&&!u.diagnostic_after_receipt){
        assert(claims==1&&u.status==NV_UPLOAD_IDLE&&!u.retry.paused);
        allowed=0;memory(16);stage=14;expedite();
    }else if(stage==14&&!q.state.pending&&!q.state.count&&!u.sender.busy){
        assert(!u.allowed&&claims==1);
        stage=15;nv_upload_stop(&u);
    }else if(stage==15&&nv_upload_reaped(&u)){
        uloop_end();return;
    }
    assert(!uloop_timeout_set(&poller,10));
}
int main(int argc,char **argv){
    assert(argc==2);
    char dir[]="/dev/shm/nicx-upload.XXXXXX";assert(mkdtemp(dir));
    int root=open(dir,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(root>=0);
    assert(!mkdirat(root,"spool",0700)&&!mkdirat(root,"auth",0700));
    int sp=openat(root,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    credentials_dir=openat(root,"auth",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(sp>=0&&credentials_dir>=0);
    credential('a');assert(nv_spool_open(&q,sp,device,boot,producer,true));
    assert(!uloop_init());
    struct nv_upload_ops ops={.environment_ready=environment_ready,.consent=consent,.settled=settled,.diagnostic_ready=diagnostic_ready,.diagnostic=diagnostic};
    assert(nv_upload_init(&u,&q,argv[1],credentials_dir,"auth",origin,allowed,&ops,NULL));
    consent_read_ok=false;assert(nv_upload_reload(&u,NV_PRIVATE_MASK));
    assert(!u.permitted&&u.allowed==NV_PRIVATE_MASK);
    consent_read_ok=true;memory(1);log_item();
    poller.cb=poll;watchdog.cb=timeout;
    assert(!uloop_timeout_set(&watchdog,15000)&&!uloop_timeout_set(&poller,10));
    assert(uloop_run()>=0&&stage==15&&nv_upload_reaped(&u));
    assert(!uloop_timeout_cancel(&watchdog));
    assert(q.state.count==0&&q.state.loss[1][NV_QUARANTINED]==1&&receipts>=7&&claims==1);
    nv_spool_close(&q);uloop_done();
    assert(!unlinkat(sp,"spool-state",0)&&!unlinkat(sp,"spool.lock",0)&&!close(sp));
    assert(!unlinkat(credentials_dir,"auth",0)&&!close(credentials_dir));
    assert(!unlinkat(root,"spool",AT_REMOVEDIR)&&!unlinkat(root,"auth",AT_REMOVEDIR)&&!close(root)&&!rmdir(dir));
    puts("PASS integrated HTTPS registration, invalid ACK, withdrawal fence, poison split/quarantine, gzip fallback, auth pause, credential rotation and receipt-gated diagnostic polling");
    return 0;
}
