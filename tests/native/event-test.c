#define _GNU_SOURCE
#include "event.h"
#include <assert.h>
#include <fcntl.h>
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static struct nv_spool q;
static struct nv_log_buffer b;
static struct nv_log_event parse(uint32_t id,unsigned sev,bool kernel,const char *s){
    struct nv_log_event e;
    assert(nv_log_parse_event(id,sev,kernel,s,strlen(s),&e)==NV_LOG_SAFE&&nv_log_event_valid(&e));
    return e;
}
int main(void){
    struct nv_log_event e={0};
    const char *dns="dnsmasq[42]: query[A] private.example from 192.0.2.1";
    assert(nv_log_parse_event(1,5,false,dns,strlen(dns),&e)==NV_LOG_FILTERED);
    const char *ad="AdGuardHome: request private.example";
    assert(nv_log_parse_event(1,5,false,ad,strlen(ad),&e)==NV_LOG_FILTERED);
    assert(nv_log_parse_event(1,192,false,"x",1,&e)==NV_LOG_INVALID);
    assert(nv_log_parse_event(1,5,false,"a\0b",3,&e)==NV_LOG_INVALID);
    e=parse(1,5,false,"daemon[1]: peer 192.0.2.1 aa:bb:cc:dd:ee:ff aa-bb-cc-dd-ee-ff; fe80::1%eth0 private.example");
    assert(!strcmp(e.service,"daemon")&&!strstr(e.message,"192.0.2.1")&&!strstr(e.message,"aa:bb")&&!strstr(e.message,"aa-bb")&&!strstr(e.message,"fe80")&&!strstr(e.message,"private.example"));
    e=parse(2,5,false,"daemon: lookup example.test. version 2.90.");
    assert(!strstr(e.message,"example.test")&&strstr(e.message,"2.90."));
    e=parse(2,5,false,"daemon: access key abcdefghijklmnop");
    assert(!strcmp(e.message,"[credential-bearing log redacted]"));
    e=parse(3,5,false,"dnsmasq[7]: started, version 2.90 cachesize 1000");
    assert(!strcmp(e.service,"dnsmasq")&&!strcmp(e.message,"started, version 2.90 cachesize 1000"));
    // Explicit wrap, duplicate and a missing ID: do not fabricate a loss count.
    assert(nv_log_observe_id(&b,UINT32_MAX)&&nv_log_observe_id(&b,0));
    assert(!nv_log_observe_id(&b,0)&&b.uncertain&&b.dropped==0);
    nv_log_discard(&b);
    for(uint32_t i=1;i<=80;i++){e=parse(i,5,false,"netifd: interface link up");nv_log_add(&b,&e,10000,5);}
    assert(b.count==1&&b.rows[0].count==80);
    for(uint32_t i=81;i<=85;i++){e.id=i;nv_log_add(&b,&e,10000,5);}
    assert(b.dropped==5&&b.rows[0].count==80);
    e=parse(86,3,true,"Out of memory: Killed process 42");
    nv_log_add(&b,&e,10000,5);e.id=87;nv_log_add(&b,&e,10001,5);
    assert(b.count==2&&b.rows[1].count==2);
    // No duplicate replay on the same logd connection.
    nv_log_add(&b,&e,10002,5);assert(b.rows[1].count==2&&b.uncertain);
    struct nv_log_buffer boundary={0};
    e=parse(1,3,true,"boundary event");nv_log_add(&boundary,&e,14999,5);
    e.id=2;nv_log_add(&boundary,&e,15000,5);
    assert(boundary.count==2&&boundary.rows[0].source==14999&&boundary.rows[1].source==15000);
    char path[]="/dev/shm/nicx-events.XXXXXX";assert(mkdtemp(path));
    int dir=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(dir>=0);
    assert(nv_spool_open(&q,dir,"12345678-1234-4123-8123-123456789abc","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",true));
    assert(nv_log_flush(&b,&q,1,15000)&&q.state.count==2&&b.count==0&&b.dropped==5);
    assert(q.state.item[0].code==20&&q.state.item[0].due==15000);
    assert(q.state.item[1].code==19&&q.state.item[1].due==60000);
    // Escaped byte-budget overflow preserves occurrence count.
    char large[1025];memset(large,'"',1024);large[1024]=0;
    e=parse(88,5,true,large);nv_log_add(&b,&e,16000,5);
    // One independent critical event also exceeds its escaped wire byte
    // budget; source count and priority survive without the unsafe text.
    e=parse(89,3,true,large);nv_log_add(&b,&e,16001,5);
    assert(nv_log_flush(&b,&q,1,20000)&&q.state.count==4);
    assert(nv_spool_seal(&q,"33333333-3333-4333-8333-333333333333",60000,false,4)==NV_SPOOL_STORED);
    char body[NV_BATCH_BYTES];size_t len;
    assert(nv_spool_read_pending(&q,body,sizeof body,&len)&&fwrite(body,1,len,stdout)==len&&putchar('\n')!=EOF);
    assert(nv_log_flush(&boundary,&q,2,60000)&&q.state.count==6);
    assert(q.state.item[4].due==15000&&q.state.item[5].due==30000);
    nv_spool_close(&q);
    assert(nv_spool_open(&q,dir,"12345678-1234-4123-8123-123456789abc","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",false)&&nv_spool_audit(&q));
    char replay[NV_BATCH_BYTES];size_t used;
    assert(nv_spool_read_pending(&q,replay,sizeof replay,&used)&&used==len&&!memcmp(body,replay,len));
    assert(nv_spool_withdraw(&q,(1u<<18)|(1u<<19))&&q.state.pending&&q.state.withdraw_mask);
    nv_spool_close(&q);close(dir);
    // Remove only files in our new isolated fixture directory.
    DIR *d=opendir(path);assert(d);
    struct dirent *de;
    while((de=readdir(d))){
        if(!strcmp(de->d_name,".")||!strcmp(de->d_name,".."))continue;
        assert(!unlinkat(dirfd(d),de->d_name,0));
    }
    assert(!closedir(d)&&!rmdir(path));
    return 0;
}
