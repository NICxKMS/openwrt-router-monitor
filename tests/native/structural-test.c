#define _GNU_SOURCE
#include "structural.h"
#include "package-graph.h"
#include "clock.h"
#include <assert.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static const char dev[]="12345678-1234-4123-8123-123456789abc";
static const char boot[]="11111111-1111-4111-8111-111111111111";
static const char prod[]="22222222-2222-4222-8222-222222222222";
static struct nv_memory_reply m;
static struct nv_spool q;
static struct nv_runtime r;
static void ack(unsigned num,bool rejected,uint64_t now){
    char batch[37],reply[1024],body[NV_BATCH_BYTES];size_t len;
    assert(snprintf(batch,sizeof batch,"33333333-3333-4333-8333-%012u",num)==36);
    assert(nv_spool_seal(&q,batch,now,false,1)==NV_SPOOL_STORED);
    assert(nv_spool_read_pending(&q,body,sizeof body,&len));
    assert(q.state.count==1&&q.state.item[0].pinned);
    assert(fwrite(body,1,len,stdout)==len&&putchar('\n')!=EOF);
    int n=snprintf(reply,sizeof reply,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"items\":[{\"stream\":\"structural\",\"seq\":%" PRIu64 ",\"status\":\"%s\"%s}]}",dev,batch,q.state.item[0].seq,rejected?"rejected":"stored",rejected?",\"reason\":\"capacity_priority\"":"");
    assert(n>0&&(size_t)n<sizeof reply&&nv_spool_receipt(&q,reply,(size_t)n));
    assert(!q.state.count&&!q.state.pending&&!nv_spool_receipt(&q,reply,(size_t)n));
}
static void reopen(int fd){nv_spool_close(&q);assert(nv_spool_open(&q,fd,dev,boot,prod,false)&&nv_spool_audit(&q));}
int main(void){
    char path[]="/dev/shm/nicx-struct.XXXXXX";assert(mkdtemp(path));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    assert(nv_spool_open(&q,fd,dev,boot,prod,true));
    r.state.revision=1;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){r.state.row[i].policy=nv_default(i+1);r.state.row[i].policy.enabled=false;}
    r.state.row[0].policy.enabled=true;r.state.row[1].policy=(struct nv_policy){true,NV_COUNT,60,0,5};
    assert(nv_structural_cadence(&q,&r,1000)&&q.state.count==1);
    reopen(fd);assert(nv_structural_cadence(&q,&r,1100)&&q.state.count==1);
    ack(1,false,2000);reopen(fd);
    assert(q.state.structural[NV_STRUCT_CADENCE].accepted&&nv_structural_cadence(&q,&r,3000)&&q.state.count==0);
    assert(nv_structural_cadence(&q,&r,1801000)&&q.state.count==1);ack(2,true,1802000);
    assert(!q.state.structural[NV_STRUCT_CADENCE].seq&&nv_structural_cadence(&q,&r,1803000)&&q.state.count==1);ack(3,false,1804000);
    r.state.revision=2;r.state.row[0].policy.enabled=false;
    assert(nv_structural_cadence(&q,&r,1805000)&&q.state.count==1);ack(4,false,1806000);
    char db[]="/dev/shm/nicx-graph.XXXXXX";int f=mkstemp(db);assert(f>=0);
    const char data[]="P:app\nV:1-r1\nD:lib>=1 missing !conflict\n\nP:lib\nV:2-r1\nD:app worker\n\nP:worker\nV:3-r1\n\n";
    assert(write(f,data,sizeof data-1)==(ssize_t)(sizeof data-1)&&!close(f));
    m.roots.count=3;
    m.roots.row[0]=(struct nv_service_root){.pid=7,.start=1,.name="app",.package="app-1-r1"};
    m.roots.row[1]=(struct nv_service_root){.pid=8,.start=1,.name="worker",.package="worker-3-r1"};
    m.roots.row[2]=m.roots.row[0];m.roots.row[2].pid=9;
    assert(nv_capture_package_graph(db,&m.roots,&m.graph)&&m.graph.available&&m.graph.count==2&&!m.graph.omitted);
    assert(m.graph.row[0].root==0&&m.graph.row[0].resolved==2&&m.graph.row[0].unresolved==1&&m.graph.row[0].count==1&&m.graph.row[0].related[0]==1);
    m.memory.source_ms=1807000;
    assert(nv_structural_packages(&q,&m,2)&&q.state.count==1);ack(5,false,1808000);
    assert(nv_structural_packages(&q,&m,2)&&!q.state.count);
    memcpy(m.roots.row[1].package,"worker-4-r1",12);
    assert(nv_capture_package_graph(db,&m.roots,&m.graph)&&!m.graph.available);
    assert(nv_structural_packages(&q,&m,2)&&!q.state.count);
    assert(!unlink(db));
    struct nv_metadata meta={.zone="Asia/Kolkata",.sqm_status=NV_SQM_QUERY_FAILED};
    assert(nv_structural_metadata(&q,&meta,2,1809000)&&q.state.count==2);
    /* A valid timezone and a failed configuration read are independent. */
    char batch[37]="33333333-3333-4333-8333-000000000006",body[NV_BATCH_BYTES];size_t len;
    assert(nv_spool_seal(&q,batch,1810000,false,2)==NV_SPOOL_STORED);
    assert(nv_spool_read_pending(&q,body,sizeof body,&len));
    assert(fwrite(body,1,len,stdout)==len&&putchar('\n')!=EOF);
    char response[1024];
    int n=snprintf(response,sizeof response,"{\"schema_version\":2,\"device_id\":\"%s\",\"batch_id\":\"%s\",\"items\":[{\"stream\":\"structural\",\"seq\":%" PRIu64 ",\"status\":\"stored\"},{\"stream\":\"structural\",\"seq\":%" PRIu64 ",\"status\":\"stored\"}]}",dev,batch,q.state.item[0].seq,q.state.item[1].seq);
    assert(n>0&&(size_t)n<sizeof response&&nv_spool_receipt(&q,response,(size_t)n)&&!q.state.count);
    assert(nv_structural_metadata(&q,&meta,2,1811000)&&!q.state.count);
    meta.sqm_status=NV_SQM_OBSERVED;meta.total=13;meta.count=1;
    meta.queues[0]=(struct nv_sqm_queue){.section="@queue[0]",.interface="eth0",.enabled=1,.ingress_kbps=30000,.egress_kbps=-1,.qdisc="cake"};
    assert(nv_structural_metadata(&q,&meta,2,1812000)&&q.state.count==1);ack(7,false,1813000);

    uint64_t seq;
    assert(nv_spool_reserve_event(&q,19,&seq)&&nv_spool_fail_event(&q,19,seq,NV_FAILED));
    assert(!nv_spool_fail_event(&q,19,seq,NV_FAILED)&&q.state.loss[18][NV_FAILED]==1);
    reopen(fd);assert(q.state.loss[18][NV_FAILED]==1);
    // All 17 supported periodic streams, including an independent count
    // schedule, must survive source -> structural spool -> wire -> receipt.
    r.state.revision=3;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)r.state.row[i].policy=nv_default(i+1);
    r.state.row[1].policy=(struct nv_policy){true,NV_COUNT,60,0,5};
    assert(nv_structural_cadence(&q,&r,1814000)&&q.state.count==1);
    ack(8,false,1815000);
    assert(q.state.structural[NV_STRUCT_CADENCE].accepted);
    // Independent positive SQM egress and script after the earlier
    // legitimately absent fields; never turn missing into zero.
    meta.queues[0].egress_kbps=25000;
    strcpy(meta.queues[0].script,"piece_of_cake.qos");
    assert(nv_structural_metadata(&q,&meta,3,1816000)&&q.state.count==1);
    ack(9,false,1817000);
    nv_spool_close(&q);
    assert(!unlinkat(fd,"spool-state",0)&&!unlinkat(fd,"spool.lock",0)&&!close(fd)&&!rmdir(path));
    fprintf(stderr,"PASS structural witness restart, ACK/reject, heartbeat, policy revision, bounded dependency graph and exact event loss\n");
    return 0;
}
