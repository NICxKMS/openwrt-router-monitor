#define _GNU_SOURCE
#include "driver.h"
#include "clock.h"
#include <assert.h>
#include <dirent.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static struct nv_runtime r;
static struct nv_spool q;
static struct nv_driver d;
static struct uloop_timeout tick,watchdog;
static int wan,usb,extra1,extra2;
static unsigned phase,items;
static int spool_dir;
static char retained[NV_BATCH_BYTES];
static size_t retained_len;
static void replace(int fd,const char *name,const char *text){
    int f=openat(fd,"counter.new",O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);
    assert(f>=0);size_t n=strlen(text);
    assert(write(f,text,n)==(ssize_t)n&&!close(f)&&!renameat(fd,"counter.new",fd,name));
}
static void timeout_cb(struct uloop_timeout *t){(void)t;assert(!"traffic driver deadline");}
static void drain(void){
    if(!q.state.pending||phase==2||phase==3)return;
    char body[NV_BATCH_BYTES];size_t n;assert(nv_spool_read_pending(&q,body,sizeof body,&n));
    if(retained_len){
        assert(n==retained_len&&!memcmp(body,retained,n));
        retained_len=0;
    }
    assert(fwrite(body,1,n,stdout)==n&&putchar('\n')!=EOF&&!fflush(stdout));
    char reply[1024];
    int k=snprintf(reply,sizeof reply,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"items\":[",q.device,q.state.batch);
    assert(k>0&&(size_t)k<sizeof reply);size_t used=(size_t)k;bool comma=false;
    for(size_t i=0;i<q.state.count;i++){
        const struct nv_spool_item *a=&q.state.item[i];if(!a->pinned)continue;
        assert(a->code==3);
        k=snprintf(reply+used,sizeof reply-used,"%s{\"stream\":\"traffic\",\"seq\":%" PRIu64 ",\"status\":\"stored\"}",comma?",":"",a->seq);
        assert(k>0&&(size_t)k<sizeof reply-used-2);used+=(size_t)k;comma=true;items++;
    }
    reply[used++]=']';reply[used++]='}';
    assert(comma&&nv_spool_receipt(&q,reply,used));
    // Production daemon settled() wakes publication after an ACK.
    assert(nv_loop_kick(&d.loop));
}
static void poll(struct uloop_timeout *t){
    drain();
    if(!nv_runtime_active(&r)&&q.state.highwater[2]==phase+1&&phase<4){
        assert(d.have_traffic&&d.traffic.discovery_complete&&d.traffic.count==4);
        if(phase==0){
            replace(wan,"rx_bytes","9007199254741000\n");replace(wan,"tx_bytes","5\n");
            replace(usb,"rx_bytes","9007199254741004\n");replace(usb,"tx_bytes","1\n");
            replace(extra1,"rx_bytes","9007199254741006\n");replace(extra1,"tx_bytes","2\n");
            replace(extra2,"rx_bytes","9007199254741008\n");replace(extra2,"tx_bytes","3\n");
        }else if(phase==1){
            // A WAN reset must not erase the independently measured USB interval.
            replace(wan,"rx_bytes","1\n");replace(wan,"tx_bytes","0\n");
            replace(usb,"rx_bytes","9007199254741017\n");replace(usb,"tx_bytes","3\n");
            replace(extra1,"rx_bytes","9007199254741020\n");replace(extra1,"tx_bytes","4\n");
            replace(extra2,"rx_bytes","9007199254741022\n");replace(extra2,"tx_bytes","5\n");
        }else if(phase==2){
            // A confirmed logical replacement keeps prior observations
            // under the old ID. Reset baseline before collecting new ID.
            uint64_t now;assert(nv_boot_ms(&now));
            // Persist and pin the old accounting membership, then
            // reopen the spool exactly as restart recovery does.
            if(!q.state.pending){
                assert(nv_spool_release_retired(&q,1u<<2,r.state.revision+1,now));
                char batch[37];assert(nv_random_uuid(batch));
                assert(nv_spool_seal(&q,batch,now,false,128)==NV_SPOOL_STORED);
            }
            assert(nv_spool_read_pending(&q,retained,sizeof retained,&retained_len));
            assert(retained_len>0);
            struct nv_uplink_config next=d.src.uplinks;
            strcpy(next.scopes[0].id,"uplink:55555555555555555555555555555555");
            assert(nv_driver_set_uplinks(&d,&next)&&!d.have_traffic);
            char device[37];memcpy(device,q.device,sizeof device);
            nv_spool_close(&q);
            assert(nv_spool_open(&q,spool_dir,device,r.boot,r.producer,false));
            char replay[NV_BATCH_BYTES];size_t n;
            assert(nv_spool_read_pending(&q,replay,sizeof replay,&n));
            assert(n==retained_len&&!memcmp(replay,retained,n));
        }else{
            struct nv_policy p[NV_PERIODIC_COUNT];
            for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=r.state.row[i].policy;p[i].enabled=false;}
            assert(nv_driver_reload(&d,p,(struct nv_offload){NV_OFF,NV_UNKNOWN}));
        }
        phase++;
    }
    if(phase==4&&items==4){
        assert(!q.state.pending&&!q.state.count&&!nv_runtime_active(&r)&&!retained_len);
        nv_loop_stop(&d.loop);return;
    }
    assert(!uloop_timeout_set(t,10));
}
static void clean(int fd){
    int scan=dup(fd);assert(scan>=0);DIR *dir=fdopendir(scan);assert(dir);
    struct dirent *e;while((e=readdir(dir)))if(strcmp(e->d_name,".")&&strcmp(e->d_name,".."))assert(!unlinkat(fd,e->d_name,0));
    assert(!closedir(dir));
}
int main(int argc,char **argv){
    assert(argc==4);
    char path[]="/dev/shm/nicx-traffic-driver.XXXXXX";assert(mkdtemp(path));
    int root=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(root>=0);
    assert(!mkdirat(root,"runtime",0700)&&!mkdirat(root,"spool",0700));
    int rt=openat(root,"runtime",O_RDONLY|O_DIRECTORY|O_CLOEXEC),sp=openat(root,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    int net=open(argv[3],O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(rt>=0&&sp>=0&&net>=0);spool_dir=sp;
    wan=openat(net,"eth0/statistics",O_RDONLY|O_DIRECTORY|O_CLOEXEC);usb=openat(net,"usb0/statistics",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    extra1=openat(net,"eth2/statistics",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    extra2=openat(net,"eth3/statistics",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(wan>=0&&usb>=0&&extra1>=0&&extra2>=0);
    struct nv_policy p[NV_PERIODIC_COUNT];for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){p[i]=nv_default(i+1);p[i].enabled=false;}
    p[2].enabled=true;p[2].sample_s=5;p[2].publish_s=15;
    uint64_t now;assert(nv_boot_ms(&now));
    // Allow at least three seconds for the first capture before a slot closes.
    if(now%5000>2000){usleep((useconds_t)((5010-now%5000)*1000));assert(nv_boot_ms(&now));}
    assert(nv_runtime_open(&r,rt,"11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",p,now,true));
    assert(nv_spool_open(&q,sp,"12345678-1234-4123-8123-123456789abc",r.boot,r.producer,true));
    struct nv_driver_sources src={.proc=-1,.zone=-1,.netfilter=-1,.overlay=-1,.tmp=-1,
        .helper=argv[1],.ubus_socket=argv[2],.net_class=argv[3]};
    src.uplinks.enabled=true;src.uplinks.count=4;
    const char *const logical[]={"wan","usbwan","backup_1","backup_2"};
    for(unsigned i=0;i<4;i++){
        strcpy(src.uplinks.scopes[i].interface,logical[i]);
        int n=snprintf(src.uplinks.scopes[i].id,sizeof src.uplinks.scopes[i].id,"uplink:%032u",i+1);
        assert(n==39);
    }
    assert(!uloop_init()&&nv_driver_init(&d,&r,&q,&src));
    tick.cb=poll;watchdog.cb=timeout_cb;
    assert(!uloop_timeout_set(&tick,10)&&!uloop_timeout_set(&watchdog,25000));
    assert(uloop_run()>=0&&phase==4&&items==4&&!d.loop.failed&&nv_driver_destroy(&d));
    assert(!uloop_timeout_cancel(&watchdog));uloop_done();
    assert(!r.state.row[2].failed&&!r.state.row[2].skipped&&r.state.revision==2);
    nv_spool_close(&q);nv_runtime_close(&r);
    clean(rt);clean(sp);assert(!close(rt)&&!close(sp)&&!close(wan)&&!close(usb)&&!close(extra1)&&!close(extra2)&&!close(net));
    assert(!unlinkat(root,"runtime",AT_REMOVEDIR)&&!unlinkat(root,"spool",AT_REMOVEDIR)&&!close(root)&&!rmdir(path));
    fprintf(stderr,"PASS native scoped traffic driver: four real netifd uplinks, reset, replacement baseline, restart-exact pinned old envelope, real scheduler/spool and ACK\n");
    return 0;
}
