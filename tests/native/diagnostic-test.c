#define _GNU_SOURCE
#include "diagnostic.h"
#include "package-inventory.h"
#include "clock.h"
#include <assert.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/stat.h>
static struct nv_spool q;
static struct nv_diagnostic d;
static struct uloop_timeout watchdog;
static bool consent=true,ready=true,settled,busy;
static unsigned completed;
// Fixture-only sidecar belongs to the test executable's private temp dir.
// The production child launcher deliberately scrubs its environment; never
// forward arbitrary test variables or change production execve behavior.
static char package_mode_path[512];
static void package_mode(const char *exe,const char *mode){
    int n=snprintf(package_mode_path,sizeof package_mode_path,"%s.package-mode",exe);
    assert(n>0&&(size_t)n<sizeof package_mode_path);
    int fd=open(package_mode_path,O_WRONLY|O_CREAT|O_TRUNC|O_NOFOLLOW|O_CLOEXEC,0600);
    assert(fd>=0);
    size_t len=strlen(mode);
    assert(write(fd,mode,len)==(ssize_t)len&&!close(fd));
}
static const char *package_variant(void){
    static char mode[16];
    int fd=open(package_mode_path,O_RDONLY|O_NOFOLLOW|O_CLOEXEC);
    if(fd<0)return "";
    ssize_t n=read(fd,mode,sizeof mode-1);
    assert(n>=0&&n<(ssize_t)sizeof mode&&!close(fd));
    mode[n]=0;return mode;
}

static bool auth(void *arg){(void)arg;return consent;}
static bool available(void *arg){(void)arg;return ready;}
static void lane(void *arg,bool b){(void)arg;busy=b;}
static void done(void *arg,bool ok){(void)arg;assert(ok);settled=true;completed++;uloop_end();}
static void fail(struct uloop_timeout *t){(void)t;assert(!"diagnostic watchdog");}
static struct nv_diagnostic_job job={.id="11111111-1111-4111-8111-111111111111",.kind=NV_DIAG_PPE};
static void wait_done(void){
    assert(!uloop_timeout_set(&watchdog,4000));
    assert(uloop_run()>=0&&settled&&!busy&&!d.busy&&!d.child.active);
    assert(!uloop_timeout_cancel(&watchdog));settled=false;
}
static void emit_and_receipt(unsigned num,bool unavailable,bool accept){
    uint64_t now;assert(nv_boot_ms(&now));
    assert(q.state.count==1&&!nv_diagnostic_ready(&d));
    char batch[37];assert(snprintf(batch,sizeof batch,"33333333-3333-4333-8333-%012u",completed)==36);
    assert(nv_spool_seal(&q,batch,now,false,128)==NV_SPOOL_STORED);
    char body[NV_BATCH_BYTES+1];size_t n;assert(nv_spool_read_pending(&q,body,sizeof body,&n));body[n]=0;
    assert(strstr(body,job.id)&&strstr(body,unavailable?"unavailable_or_oversize":job.kind==NV_DIAG_SYSTEM?"irq_rows":"observed"));
    if(job.kind==NV_DIAG_SYSTEM&&!unavailable){
        assert(strstr(body,"\"conntrack_events\"")&&strstr(body,"8589934590")&&
            strstr(body,"\"cpu_softirq\"")&&strstr(body,"9007199254740994")&&
            strstr(body,"\"cpu_frequency\"")&&strstr(body,"1800000")&&
            strstr(body,"\"steering\""));
    }
    if(job.kind==NV_DIAG_EDMA&&!unavailable){
        assert(strstr(body,"\"kind\":\"edma\"")&&strstr(body,"9007199254740993")&&strstr(body,"tso_max_seg_exceed"));
    }
    if(job.kind==NV_DIAG_PACKAGES&&!unavailable){
        const char *variant=package_variant();
        assert(strstr(body,"\"kind\":\"packages\"")&&!strstr(body,"fixture description"));
        if(variant&&!strcmp(variant,"complete")){
            // Only a completely observed installed DB can establish that
            // some other package name was NOT in this bounded source.
            assert(strstr(body,"\"total_rows\":2")&&
                strstr(body,"\"status\":\"observed\"")&&
                strstr(body,"base-files")&&strstr(body,"busybox")&&!strstr(body,"adguardhome"));
        }else if(variant&&!strcmp(variant,"empty")){
            assert(strstr(body,"\"total_rows\":0")&&
                strstr(body,"\"status\":\"observed\"")&&
                strstr(body,"\"rows\":[]")&&!strstr(body,"base-files"));
        }else{
            assert(strstr(body,"\"total_rows\":3")&&strstr(body,"observed_partial")&&
                strstr(body,"base-files")&&strstr(body,"busybox")&&!strstr(body,"1.2.3.4"));
        }
        char again[NV_BATCH_BYTES+1];size_t m;
        assert(nv_spool_seal(&q,batch,now+1,false,128)==NV_SPOOL_STORED&&
            nv_spool_read_pending(&q,again,sizeof again,&m)&&m==n&&!memcmp(again,body,n));
    }
    assert(fwrite(body,1,n,stdout)==n&&putchar('\n')!=EOF);
    if(accept){
        char receipt[512];int k=snprintf(receipt,sizeof receipt,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"items\":[{\"stream\":\"diagnostics\",\"seq\":%llu,\"status\":\"stored\"}]}",q.device,q.state.batch,(unsigned long long)q.state.item[0].seq);
        assert(k>0&&(size_t)k<sizeof receipt&&nv_spool_receipt(&q,receipt,(size_t)k));
        assert(!q.state.pending&&!q.state.count&&q.state.loss[20][NV_PRIVACY]==num);return;
    }
    assert(nv_spool_abandoned(&q,"",0)==false);
    // Withdraw pinned result only after a verified noncommit fence.
    assert(nv_spool_withdraw(&q,NV_DIAG_MASK)&&q.state.withdraw_mask==NV_DIAG_MASK);
    char fence[256];int k=snprintf(fence,sizeof fence,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"abandoned\":true}",q.device,q.state.batch);
    assert(k>0&&(size_t)k<sizeof fence&&nv_spool_resolve_fence(&q,fence,(size_t)k)==NV_FENCE_SETTLED);
    assert(!q.state.pending&&!q.state.count&&q.state.loss[20][NV_PRIVACY]==num);
}
static int helper(enum nv_diag_kind kind,const char *root){
    if(!strcmp(root,"/hang"))for(;;)pause();
    int fd=open(root,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    struct nv_diag_reply reply;assert(nv_diag_capture(kind,fd,&reply));close(fd);
    assert(fwrite(&reply,1,sizeof reply,stdout)==sizeof reply);return 0;
}
static int package_helper(const char *exe){
    // Production's sanitized child environment must never receive an
    // inherited test selector, token, or daemon secret.
    assert(!getenv("NICX_TEST_PACKAGE_VARIANT"));
    int n=snprintf(package_mode_path,sizeof package_mode_path,"%s.package-mode",exe);
    assert(n>0&&(size_t)n<sizeof package_mode_path);
    char file[]="/tmp/nicx-package-diagnostic.XXXXXX";
    int fd=mkstemp(file);assert(fd>=0);
    const char *variant=package_variant();
    const char *data=variant&&!strcmp(variant,"complete")?
        "P:busybox\nV:1-r1\n\nP:base-files\nV:2:1-r1\n":
        variant&&!strcmp(variant,"empty")?"":
        "P:busybox\nV:1-r1\nT:fixture description\n\nP:base-files\nV:2:1-r1\n\nP:private-version\nV:1.2.3.4\n";
    size_t bytes=strlen(data);
    assert(write(fd,data,bytes)==(ssize_t)bytes&&!close(fd));
    struct nv_diag_reply r;
    assert(nv_package_inventory_capture(file,&r)&&!unlink(file));
    assert(fwrite(&r,1,sizeof r,stdout)==sizeof r);return 0;
}
int main(int argc,char **argv){
    if(argc==2&&!strcmp(argv[1],"packages"))return package_helper(argv[0]);
    if(argc==4&&!strcmp(argv[1],"qualcomm"))return helper(nv_diag_kind(argv[2]),argv[3]);
    if(argc==5&&!strcmp(argv[1],"hardware")){
        // Fixture-only slow source: exercise the real diagnostic child
        // deadline rather than forge an unavailable system observation.
        if(!strcmp(argv[2],"/hang"))for(;;)pause();
        struct nv_hardware h={0};
        const char irq[]=" CPU0 CPU3\n 97: 9007199254740993 100 GIC ce1\n";
        assert(nv_boot_ms(&h.source_ms)&&nv_irq_parse(irq,sizeof irq-1,&h.irq));
        const char conntrack[]="entries insert_failed drop invalid early_drop error icmp_error search_restart clashres chainlength\n00000000 ffffffff 00000001 00000002 00000003 00000004 00000005 00000006 00000007 00000008\n00000000 ffffffff 00000003 00000004 00000005 00000006 00000007 00000008 00000009 0000000a\n";
        const char soft[]=" CPU0 CPU3\nHI: 0 0\nTIMER: 2 3\nNET_TX: 0 1\nNET_RX: 9007199254740993 1\nBLOCK: 0 0\nIRQ_POLL: 0 0\nTASKLET: 4 5\nSCHED: 6 7\nHRTIMER: 8 9\nRCU: 10 11\n";
        assert(nv_ct_events_parse(conntrack,sizeof conntrack-1,&h.ct)&&h.ct.complete);
        assert(nv_softirq_parse(soft,sizeof soft-1,h.softirq));
        h.steering_ok=true;h.steering_seen=2;h.steering_count=2;
        h.steering[0]=(struct nv_steer_row){.name="eth0",.queue="rx-0",.mask="f"};
        h.steering[1]=(struct nv_steer_row){.name="eth0",.queue="tx-0",.mask="3",.tx=true};
        memcpy(h.irq.row[0].affinity,"0-3",4);
        memcpy(h.irq.row[0].effective,"0",2);
        h.freq_count=1;h.freq[0].id=0;
        h.freq[0].value[0]=(struct nv_value){true,1800000};
        h.freq[0].value[1]=(struct nv_value){true,400000};
        h.freq[0].value[2]=(struct nv_value){true,2000000};
        // Same standard Linux /proc/net/sockstat source-shaped fixture as
        // kernel-memory-extra-fixture.py. Exercise the real C socket parser
        // through on-demand SYSTEM helper/child/spool, never fake a JIDU
        // kernel capability or infer any installed optional package.
        const char socks[]="sockets: used 15\nTCP: inuse 1 orphan 0 tw 2 alloc 3 mem 4\nUDP: inuse 2 mem 0\nUDPLITE: inuse 1\nRAW: inuse 0\nFRAG: inuse 1 memory 4\n";
        assert(nv_kmem_sockets(socks,sizeof socks-1,&h.memory));
        h.memory.captured=true;h.memory_ms=h.source_ms;
        struct nv_kernel_memory invalid={0};
        const char corrupt[]="TCP: inuse invalid\n";
        assert(!nv_kmem_sockets(corrupt,sizeof corrupt-1,&invalid));
        assert(!invalid.sockets[1][0].present);
        assert(fwrite(&h,1,sizeof h,stdout)==sizeof h);return 0;
    }
    assert(argc==2);
    char path[]="/dev/shm/nicx-diagnostic.XXXXXX";assert(mkdtemp(path));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    assert(!mkdirat(fd,"debug",0700));
    char debug[128];int k=snprintf(debug,sizeof debug,"%s/debug",path);assert(k>0&&(size_t)k<sizeof debug);
    int dbg=open(debug,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(dbg>=0);
    int f=openat(dbg,"qm",O_WRONLY|O_CREAT|O_EXCL,0600);assert(f>=0);
    const char input[]="QUEUE TX/PEND/DROP: 7/1/0(queue=1)\n";
    assert(write(f,input,sizeof input-1)==(ssize_t)(sizeof input-1)&&!close(f));
    assert(!mkdirat(fd,"spool",0700));
    int sp=openat(fd,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(sp>=0);
    assert(nv_spool_open(&q,sp,"12345678-1234-4123-8123-123456789abc","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",true));
    assert(!uloop_init());watchdog.cb=fail;
    struct nv_diagnostic_ops ops={.authorized=auth,.ready=available,.busy=lane,.settled=done};
    nv_diagnostic_init(&d,&q,argv[1],path,path,debug,&ops,NULL);
    consent=false;assert(!nv_diagnostic_ready(&d)&&nv_diagnostic_start(&d,&job,1)&&!q.state.reserved[3]);
    consent=true;ready=false;assert(nv_diagnostic_start(&d,&job,1)&&!q.state.reserved[3]);ready=true;
    assert(nv_diagnostic_start(&d,&job,1)&&busy&&q.state.reserved[3]==1);
    wait_done();emit_and_receipt(1,false,false);
    d.debug_root="/hang";
    assert(nv_diagnostic_start(&d,&job,2)&&busy);consent=false;
    assert(nv_diagnostic_cancel(&d,true));wait_done();assert(q.state.loss[20][NV_PRIVACY]==2&&!q.state.count);
    consent=true;assert(nv_diagnostic_start(&d,&job,2)&&busy);
    assert(nv_diagnostic_cancel(&d,false));wait_done();assert(q.state.loss[20][NV_FAILED]==1&&!q.state.count);
    assert(nv_diagnostic_start(&d,&job,3)&&busy);assert(!uloop_timeout_set(&d.deadline,10));
    wait_done();emit_and_receipt(3,true,false);
    job.kind=NV_DIAG_SYSTEM;d.debug_root=debug;
    assert(nv_diagnostic_start(&d,&job,4)&&busy);wait_done();emit_and_receipt(3,false,true);
    job.kind=NV_DIAG_PACKAGES;
    assert(!setenv("NICX_TEST_PACKAGE_VARIANT","complete",1));
    consent=false;assert(nv_diagnostic_start(&d,&job,5)&&q.state.reserved[3]==5&&!busy);
    consent=true;ready=false;assert(nv_diagnostic_start(&d,&job,5)&&q.state.reserved[3]==5&&!busy);
    ready=true;assert(nv_diagnostic_start(&d,&job,5)&&busy);wait_done();emit_and_receipt(3,false,true);
    assert(nv_diagnostic_start(&d,&job,5)&&busy);wait_done();emit_and_receipt(4,false,false);
    // Real source-shaped EDMA files through the same capture helper, child,
    // diagnostic queue and immutable spool, not an independently made payload.
    assert(!mkdirat(dbg,"edma",0700));
    int ed=openat(dbg,"edma",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(ed>=0);
    assert(!mkdirat(ed,"stats",0700));
    int stats=openat(ed,"stats",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(stats>=0);
    f=openat(stats,"tx_ring_stats",O_WRONLY|O_CREAT|O_EXCL,0600);assert(f>=0);
    const char tx[]="txdesc[31]:no_desc_avail = 9007199254740993\ntxdesc[31]:tso_max_seg_exceed = 0\n";
    assert(write(f,tx,sizeof tx-1)==(ssize_t)(sizeof tx-1)&&!close(f));
    job.kind=NV_DIAG_EDMA;
    assert(nv_diagnostic_start(&d,&job,5)&&busy);wait_done();emit_and_receipt(4,false,true);
    assert(!unlinkat(stats,"tx_ring_stats",0)&&!close(stats)&&!unlinkat(ed,"stats",AT_REMOVEDIR)&&!close(ed)&&!unlinkat(dbg,"edma",AT_REMOVEDIR));
    // A timed-out EDMA helper is an unavailable diagnostic snapshot, not
    // an observed zero and not evidence that the EDMA feature is absent.
    d.debug_root="/hang";
    assert(nv_diagnostic_start(&d,&job,6)&&busy);
    assert(!uloop_timeout_set(&d.deadline,10));
    wait_done();emit_and_receipt(4,true,true);
    job.kind=NV_DIAG_SYSTEM;d.proc="/hang";
    assert(nv_diagnostic_start(&d,&job,7)&&busy);
    assert(!uloop_timeout_set(&d.deadline,10));
    wait_done();emit_and_receipt(4,true,true);
    d.proc=path;
    job.kind=NV_DIAG_PACKAGES;
    // Three outcomes from the unchanged native installed-APK parser:
    // observed_partial (earlier), observed complete, and observed empty.
    // A missing package is knowably absent ONLY in the latter two sources.
    package_mode(argv[1],"complete");
    assert(nv_diagnostic_start(&d,&job,8)&&busy);
    wait_done();emit_and_receipt(4,false,true);
    package_mode(argv[1],"empty");
    assert(nv_diagnostic_start(&d,&job,9)&&busy);
    wait_done();emit_and_receipt(4,false,true);
    assert(!unlink(package_mode_path)&&!unsetenv("NICX_TEST_PACKAGE_VARIANT"));
    assert(completed==12&&q.state.reserved[3]==12&&!q.poisoned&&nv_spool_audit(&q));
    nv_spool_close(&q);uloop_done();assert(!unlinkat(dbg,"qm",0)&&!close(dbg)&&!unlinkat(fd,"debug",AT_REMOVEDIR));
    DIR *dir=fdopendir(sp);assert(dir);struct dirent *e;
    while((e=readdir(dir)))if(strcmp(e->d_name,".")&&strcmp(e->d_name,".."))assert(!unlinkat(dirfd(dir),e->d_name,0));
    assert(!closedir(dir)&&!unlinkat(fd,"spool",AT_REMOVEDIR)&&!close(fd)&&!rmdir(path));return 0;
}
