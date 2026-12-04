#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <linux/gen_stats.h>
#include <linux/pkt_sched.h>
#include <linux/rtnetlink.h>
#include <stdio.h>
#include <string.h>
struct buffer {unsigned char data[4096];size_t n;};
static size_t attr(struct buffer *b,unsigned type,const void *p,size_t len){
    size_t start=b->n,z=sizeof(struct nlattr)+len,pad=(z+3u)&~(size_t)3u;
    assert(start+pad<=sizeof b->data&&z<=65535&&type<=65535);
    struct nlattr a={.nla_type=(uint16_t)type,.nla_len=(uint16_t)z};
    memset(b->data+start,0,pad);memcpy(b->data+start,&a,sizeof a);
    if(len)memcpy(b->data+start+sizeof a,p,len);
    b->n+=pad;return start;
}
static void end(struct buffer *b,size_t at){
    uint16_t len=(uint16_t)(b->n-at);memcpy(b->data+at,&len,2);
}
static void v32(struct buffer *b,unsigned k,uint32_t v){(void)attr(b,k,&v,4);}
static void v64(struct buffer *b,unsigned k,uint64_t v){(void)attr(b,k,&v,8);}
static void basics(struct buffer *b){
    unsigned char data[16]={0};uint64_t bytes=9007199254740993ULL;uint32_t packets=2;
    memcpy(data,&bytes,8);memcpy(data+8,&packets,4);
    attr(b,TCA_STATS_BASIC,data,sizeof data);v64(b,TCA_STATS_PKT64,4294967298ULL);
    struct gnet_stats_queue q={.qlen=2,.backlog=1500,.drops=4,.requeues=5,.overlimits=6};
    attr(b,TCA_STATS_QUEUE,&q,sizeof q);
}
static struct nv_qdiscs q;
static void emit(unsigned code,size_t cap){
    char out[16385];size_t n;struct nv_meta m={.seq=1,.revision=1,.source_ms=q.source_ms};
    assert(nv_wire_qdiscs(code,&m,&q,out,cap,&n));
    assert(fwrite(out,1,n,stdout)==n&&putchar('\n')!=EOF);
}
int main(void){
    struct buffer b={0};attr(&b,TCA_KIND,"cake",5);
    size_t opts=attr(&b,TCA_OPTIONS,NULL,0);
    v64(&b,TCA_CAKE_BASE_RATE64,3750000);v32(&b,TCA_CAKE_AUTORATE,1);end(&b,opts);
    size_t stats=attr(&b,TCA_STATS2,NULL,0);basics(&b);
    size_t app=attr(&b,TCA_STATS_APP,NULL,0);v64(&b,TCA_CAKE_STATS_CAPACITY_ESTIMATE64,4000000);
    size_t tins=attr(&b,TCA_CAKE_STATS_TIN_STATS,NULL,0);
    for(unsigned i=0;i<3;i++){
        size_t t=attr(&b,i+1,NULL,0);
        v32(&b,TCA_CAKE_TIN_STATS_SENT_PACKETS,i+1);v64(&b,TCA_CAKE_TIN_STATS_SENT_BYTES64,9007199254740993ULL+i);
        v32(&b,TCA_CAKE_TIN_STATS_DROPPED_PACKETS,i);v32(&b,TCA_CAKE_TIN_STATS_ECN_MARKED_PACKETS,0);
        v32(&b,TCA_CAKE_TIN_STATS_AVG_DELAY_US,1000+i*500);v32(&b,TCA_CAKE_TIN_STATS_PEAK_DELAY_US,3000+i*1000);
        end(&b,t);
    }
    end(&b,tins);end(&b,app);end(&b,stats);
    assert(nv_qdisc_parse(b.data,b.n,"ifb4wan",0x10000,TC_H_ROOT,&q.row[0])==NV_QPARSE_ROW);
    assert(q.row[0].tin_count==3&&q.row[0].value[NV_Q_BANDWIDTH].value==30000000&&q.row[0].rate==NV_RATE_AUTORATE);
    struct nv_qdisc_row tmp;
    assert(nv_qdisc_parse(b.data,b.n-1,"ifb4wan",0x10000,TC_H_ROOT,&tmp)==NV_QPARSE_INVALID);
    assert(nv_qdisc_parse(b.data,b.n,"192.0.2.1",0x10000,TC_H_ROOT,&tmp)==NV_QPARSE_OMITTED);
    struct buffer missing={0};attr(&missing,TCA_KIND,"cake",5);
    size_t empty=attr(&missing,TCA_STATS2,NULL,0);end(&missing,empty);
    assert(nv_qdisc_parse(missing.data,missing.n,"",0x10000,TC_H_ROOT,&tmp)==NV_QPARSE_INVALID);
    b=(struct buffer){0};attr(&b,TCA_KIND,"fq_codel",9);
    stats=attr(&b,TCA_STATS2,NULL,0);basics(&b);
    struct tc_fq_codel_xstats x={.type=TCA_FQ_CODEL_XSTATS_QDISC,.qdisc_stats={.ecn_mark=9}};
    attr(&b,TCA_STATS_APP,&x,sizeof x);end(&b,stats);
    assert(nv_qdisc_parse(b.data,b.n,"eth0",0,0x10001,&q.row[1])==NV_QPARSE_ROW);
    struct nv_qdiscs capped={0};
    for(unsigned i=0;i<NV_QDISC_MAX+1;i++){
        assert(nv_qdisc_parse(b.data,b.n,"eth0",(i+1)<<16,TC_H_ROOT,&tmp)==NV_QPARSE_ROW);
        assert(nv_qdisc_collect_row(&capped,&tmp));
        assert(capped.count==(i<NV_QDISC_MAX?i+1:NV_QDISC_MAX));
        assert(capped.incomplete==(i==NV_QDISC_MAX));
    }
    assert(nv_qdisc_collect_row(&capped,&q.row[0]));
    assert(capped.count==NV_QDISC_MAX&&capped.incomplete);
    assert(capped.row[NV_QDISC_MAX-2].handle==NV_QDISC_MAX-1);
    assert(capped.row[NV_QDISC_MAX-1].kind==NV_QDISC_CAKE&&capped.tin_count==1);
    q.status=NV_QDISC_OBSERVED;q.source_ms=1000;q.count=2;q.incomplete=true;q.tin_total=q.tin_count=1;q.tin[0]=q.row[0];
    emit(8,16385);emit(9,16385);emit(8,300);
    q.count=q.tin_count=q.tin_total=0;emit(8,16385);emit(9,16385);
    q.status=NV_QDISC_FAILED;emit(8,16385);emit(9,16385);
    // A full set of wide counters exceeds the normal SQM stream budget.
    // Put CAKE last to verify that reporting it does not depend on dump order.
    struct nv_qdisc_row cake=q.row[0],fq=q.row[1];
    q.status=NV_QDISC_OBSERVED;q.count=NV_QDISC_MAX;q.incomplete=false;
    for(unsigned i=0;i<q.count;i++){
        struct nv_qdisc_row *row=&q.row[i];
        *row=i==q.count-1?cake:fq;
        row->handle=i+1;
        assert(snprintf(row->name,sizeof row->name,"if-long-name-%02u",i)==15);
        for(unsigned k=NV_Q_BYTES;k<NV_Q_BANDWIDTH;k++)row->value[k]=(struct nv_value){.present=true,.value=UINT64_MAX};
    }
    emit(8,16385);
    q.tin_total=q.tin_count=2;q.tin[0]=cake;q.tin[1]=cake;q.tin[1].handle++;
    emit(9,1000);
    // Real GETQDISC is read-only and runs on the local test machine, not
    // the router. No configuration or namespace changes.
    assert(nv_capture_qdiscs(&q)&&q.source_ms>0);
    fprintf(stderr,"PASS native qdisc attributes, wide counters, rates/tins, malformed and bounded local GETQDISC (status=%u)\n",(unsigned)q.status);
    return 0;
}
