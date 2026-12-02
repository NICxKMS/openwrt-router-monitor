#define _GNU_SOURCE
#include "sender.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <unistd.h>

static const char origin[]="https://fixture.invalid",device[]="12345678-1234-4123-8123-123456789abc";
static struct nv_credential cred;
static struct nv_sender sender;
static struct nv_http_reply last;
static char reply[NV_RECEIPT_BYTES+1],big[40000],max_body[NV_BATCH_BYTES];
static struct uloop_timeout watchdog,stop_timer,reap_timer,tick;
static unsigned ticks,completions;
static void done(void *arg,const struct nv_http_reply *r,const char *body){
    (void)arg;last=*r;completions++;
    assert(nv_sender_idle(&sender));
    if(r->length){assert(body);memcpy(reply,body,r->length);}
    reply[r->length]=0;uloop_end();
}
static void expire(struct uloop_timeout *t){(void)t;assert(!"HTTPS test deadline");}
static void cancel(struct uloop_timeout *t){(void)t;nv_sender_stop(&sender);}
static void reap(struct uloop_timeout *t){if(nv_sender_reaped(&sender))uloop_end();else assert(!uloop_timeout_set(t,10));}
static void heartbeat(struct uloop_timeout *t){ticks++;assert(!uloop_timeout_set(t,10));}
static void wait_reap(void){
    nv_sender_stop(&sender);
    if(nv_sender_reaped(&sender))return;
    assert(!uloop_timeout_set(&watchdog,3000)&&!uloop_timeout_set(&reap_timer,10));
    assert(uloop_run()>=0&&nv_sender_reaped(&sender));
    assert(!uloop_timeout_cancel(&watchdog));
}
static void request(const char *body,size_t len,bool gzip,bool cancelled){
    unsigned previous=completions;
    assert(nv_sender_submit(&sender,&cred,NV_ROUTE_TELEMETRY,body,len,gzip,done,NULL));
    assert(!nv_sender_submit(&sender,&cred,NV_ROUTE_TELEMETRY,body,len,gzip,done,NULL));
    assert(!uloop_timeout_set(&watchdog,10000));
    if(cancelled)assert(!uloop_timeout_set(&stop_timer,150));
    assert(uloop_run()>=0&&completions==previous+1);
    assert(!uloop_timeout_cancel(&watchdog));
}
static uint32_t crc(const char *body,size_t len){
    uint32_t v=UINT32_MAX;
    for(size_t i=0;i<len;i++){
        v^=(unsigned char)body[i];for(unsigned j=0;j<8;j++)v=(v>>1)^((v&1)?UINT32_C(0xedb88320):0);
    }
    return ~v;
}
static void request_file(const char *body,size_t len,bool gzip,bool bad_crc){
    char path[]="/dev/shm/nicx-http-body.XXXXXX";
    int fd=mkstemp(path);assert(fd>=0&&!fchmod(fd,0600));
    assert(write(fd,body,len)==(ssize_t)len&&!close(fd));
    fd=open(path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW);assert(fd>=0);
    unsigned previous=completions;
    assert(nv_sender_submit_file(&sender,&cred,fd,len,crc(body,len)^(bad_crc?1u:0u),gzip,false,done,NULL));
    assert(!close(fd)&&!uloop_timeout_set(&watchdog,10000));
    assert(uloop_run()>=0&&completions==previous+1);
    assert(!uloop_timeout_cancel(&watchdog)&&!unlink(path));
}
static void file(int d,const char *name,const char *data,mode_t mode){
    int fd=openat(d,name,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,mode);
    assert(fd>=0&&!fchmod(fd,mode));
    size_t n=strlen(data);assert(write(fd,data,n)==(ssize_t)n&&!close(fd));
}
static void credentials(void){
    const char *invalid[]={"http://fixture.invalid","https://127.0.0.1","https://[::1]","https://fixture.invalid:443",
        "https://u@fixture.invalid","https://fixture.invalid/path","https://fixture.invalid?x","https://fixture.invalid#x",
        "https://a..invalid","https://-a.invalid","https://a-.invalid","https://a.localhost","https://localhost",
        "https://fixture.invalid\n","https://fixture.invalid.","https://a.123"};
    for(size_t i=0;i<sizeof invalid/sizeof invalid[0];i++)assert(!nv_origin_valid(invalid[i]));
    assert(nv_origin_valid(origin)&&nv_origin_valid("https://router-beta.nicx.me"));
    char dir[]="/tmp/nicx-auth-fixture.XXXXXX";assert(mkdtemp(dir));
    int d=open(dir,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(d>=0);
    // Synthetic test token only. Nothing from the installed configuration.
    char token[NV_TOKEN_BYTES];memcpy(token,"nxd_",4);memset(token+4,'a',64);token[68]=0;
    char data[512];int n=snprintf(data,sizeof data,"%s\n%s\n%s\n",token,origin,device);assert(n>0&&(size_t)n<sizeof data);
    file(d,"good",data,0600);assert(nv_credential_load(d,"good",origin,device,&cred)&&!strcmp(cred.token,token));
    struct nv_credential bad;
    assert(!nv_credential_load(d,"good","https://other.invalid",device,&bad)&&!bad.token[0]);
    assert(!nv_credential_load(d,"good",origin,"12345678-1234-4123-8123-123456789abd",&bad));
    assert(!linkat(d,"good",d,"hard",0)&&!nv_credential_load(d,"good",origin,device,&bad));
    assert(!unlinkat(d,"hard",0));
    assert(!symlinkat("good",d,"symlink")&&!nv_credential_load(d,"symlink",origin,device,&bad));
    assert(!mkfifoat(d,"fifo",0600)&&!nv_credential_load(d,"fifo",origin,device,&bad));
    file(d,"world",data,0644);assert(!nv_credential_load(d,"world",origin,device,&bad));
    file(d,"extra",strcat(data,"extra\n"),0600);assert(!nv_credential_load(d,"extra",origin,device,&bad));
    assert(!nv_credential_load(d,"../good",origin,device,&bad));
    const char *names[]={"good","symlink","fifo","world","extra"};
    for(size_t i=0;i<sizeof names/sizeof names[0];i++)assert(!unlinkat(d,names[i],0));
    assert(!close(d)&&!rmdir(dir));
}
int main(int argc,char **argv){
    assert(argc==3);
    credentials();
    assert(!uloop_init()&&nv_sender_init(&sender,argv[1]));
    watchdog.cb=expire;stop_timer.cb=cancel;reap_timer.cb=reap;tick.cb=heartbeat;
    if(!strcmp(argv[2],"bad-tls")){
        request("ok",2,false,false);assert(last.error==NV_HTTP_NETWORK&&!last.status&&!last.length);
        wait_reap();
        puts("PASS TLS refusal");
    }else{
        assert(!strcmp(argv[2],"good"));
        request("ok",2,false,false);assert(last.error==NV_HTTP_OK&&last.status==200&&last.connections==1&&!strcmp(reply,"ok"));
        int cap=0;socklen_t caplen=sizeof cap;
        assert(!getsockopt(sender.io.fd,SOL_SOCKET,SO_SNDBUF,&cap,&caplen));
        assert(cap>=(int)(NV_HTTP_INLINE_BYTES+sizeof(struct nv_http_request)+4096u)&&
               cap<=(int)(NV_HTTP_INLINE_BYTES+sizeof(struct nv_http_request)+8193u));
        memset(max_body,'m',sizeof max_body);
        assert(!nv_sender_submit(&sender,&cred,NV_ROUTE_TELEMETRY,max_body,sizeof max_body,false,done,NULL));
        request_file(max_body,sizeof max_body,false,true);
        assert(last.error==NV_HTTP_LOCAL&&!last.status&&!last.length);
        request_file(max_body,sizeof max_body,true,true);
        assert(last.error==NV_HTTP_LOCAL&&!last.status&&!last.length);
        request_file(max_body,sizeof max_body,false,false);
        assert(last.status==200&&last.length==NV_RECEIPT_BYTES&&last.connections==0);
        for(size_t i=0;i<NV_RECEIPT_BYTES;i++)assert(reply[i]=='r');
        // A deterministic incompressible payload must fall back to its
        // exact original bytes, not a partial deflate output.
        uint32_t random=UINT32_C(0xa135b792);
        for(size_t i=0;i<sizeof max_body;i++){
            random^=random<<13;random^=random>>17;random^=random<<5;
            max_body[i]=(char)(random&255u);
        }
        request_file(max_body,sizeof max_body,true,false);
        assert(last.status==200&&!last.gzip&&last.connections==0&&!strcmp(reply,"ok"));
        memset(big,'a',sizeof big);memcpy(big,"gzip",4);
        request_file(big,sizeof big,true,false);assert(last.status==200&&last.gzip==1&&last.connections==0&&!strcmp(reply,"ok"));
        request("retry",5,false,false);assert(last.status==429&&last.retry_after==900);
        request("duplicate",9,false,false);assert(last.status==429&&last.retry_after==0);
        request("redirect",8,false,false);assert(last.status==302);
        request("oversize",8,false,false);assert(last.error==NV_HTTP_LIMIT&&!last.length);
        assert(!uloop_timeout_set(&tick,10));
        unsigned before=ticks;request("slow",4,false,true);
        assert(last.error==NV_HTTP_CANCELLED&&ticks>=3&&nv_sender_reaped(&sender));
        assert(!uloop_timeout_cancel(&tick)&&ticks>before);
        request("ok",2,false,false);assert(last.status==200&&last.connections==1);
        wait_reap();
        puts("PASS bound credential, persistent TLS reuse, gzip, Retry-After, no redirect, reply cap, async cancellation and restart");
    }
    nv_secret_clear(&cred,sizeof cred);uloop_done();return 0;
}
