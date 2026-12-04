#define _GNU_SOURCE
#include "qdisc.h"
#include "clock.h"
#include "routing.h"
#include <errno.h>
#include <linux/gen_stats.h>
#include <linux/pkt_sched.h>
#include <linux/rtnetlink.h>
#include <net/if.h>
#include <poll.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
/* Native-endian UAPI, including unaligned u64 attributes. Reject
 * duplicate relevant fields and malformed nested lengths. Ignore padding. */
struct attr{unsigned type;const unsigned char *data;size_t len;};
struct cursor{const unsigned char *p;size_t left;bool bad;};
static bool next(struct cursor *c,struct attr *a){
    if(!c->left||c->bad)return false;
    struct nlattr h;
    if(c->left<sizeof h){c->bad=true;return false;}
    memcpy(&h,c->p,sizeof h);size_t len=h.nla_len,aligned=(len+3u)&~(size_t)3u;
    if(len<sizeof h||aligned>c->left){c->bad=true;return false;}
    *a=(struct attr){.type=(unsigned)(h.nla_type&NLA_TYPE_MASK),.data=c->p+sizeof h,.len=len-sizeof h};
    c->p+=aligned;c->left-=aligned;return true;
}
static struct cursor inside(struct attr a){return (struct cursor){.p=a.data,.left=a.len};}
static bool unique(uint64_t *seen,unsigned id){
    if(id>=64||(*seen&(UINT64_C(1)<<id)))return false;
    *seen|=UINT64_C(1)<<id;return true;
}
static bool u32(struct attr a,uint64_t *out){
    uint32_t n;if(a.len!=4)return false;memcpy(&n,a.data,4);*out=n;return true;
}
static bool u64(struct attr a,uint64_t *out){
    if(a.len!=8)return false;
    memcpy(out,a.data,8);return true;
}
static bool scalar(struct attr a,struct nv_value *v,bool wide){
    uint64_t value;if(v->present||!(wide?u64(a,&value):u32(a,&value)))return false;
    *v=(struct nv_value){true,value};return true;
}
static bool rate(struct attr a,struct nv_value *v){
    uint64_t n;
    if(v->present||!u64(a,&n))return false;
    if(n>NV_JSON_INT_MAX/8)return false;
    *v=(struct nv_value){true,n*8};return true;
}
static bool cake_options(struct attr a,struct nv_qdisc_row *r){
    struct cursor c=inside(a);struct attr v;bool autorate=false;uint64_t seen=0;
    while(next(&c,&v)){
        if(v.type==TCA_CAKE_BASE_RATE64){
            if(!rate(v,&r->value[NV_Q_BANDWIDTH]))return false;
        }else if(v.type==TCA_CAKE_AUTORATE){
            uint64_t n;
            if(!unique(&seen,v.type)||!u32(v,&n)||n>1)return false;
            autorate=n!=0;
        }
    }
    if(c.bad)return false;
    struct nv_value *b=&r->value[NV_Q_BANDWIDTH];
    if(autorate)r->rate=NV_RATE_AUTORATE;
    else if(b->present)r->rate=b->value?NV_RATE_LIMITED:NV_RATE_UNLIMITED;
    if(b->present&&!b->value)b->present=false;
    return true;
}
static bool tin_stats(struct attr a,struct nv_tin *t){
    struct cursor c=inside(a);struct attr v;
    while(next(&c,&v)){
        unsigned id;
        switch(v.type){
            case TCA_CAKE_TIN_STATS_SENT_PACKETS:id=NV_T_PACKETS;break;
            case TCA_CAKE_TIN_STATS_SENT_BYTES64:id=NV_T_BYTES;break;
            case TCA_CAKE_TIN_STATS_DROPPED_PACKETS:id=NV_T_DROPS;break;
            case TCA_CAKE_TIN_STATS_ECN_MARKED_PACKETS:id=NV_T_ECN;break;
            case TCA_CAKE_TIN_STATS_AVG_DELAY_US:id=NV_T_AVG;break;
            case TCA_CAKE_TIN_STATS_PEAK_DELAY_US:id=NV_T_PEAK;break;
            default:continue;
        }
        if(!scalar(v,&t->value[id],id==NV_T_BYTES))return false;
    }
    return !c.bad;
}
static bool cake_stats(struct attr a,struct nv_qdisc_row *r){
    struct cursor c=inside(a);struct attr v;bool tins=false;
    while(next(&c,&v)){
        if(v.type==TCA_CAKE_STATS_CAPACITY_ESTIMATE64){
            if(!rate(v,&r->value[NV_Q_CAPACITY]))return false;
        }else if(v.type==TCA_CAKE_STATS_TIN_STATS){
            if(tins)return false;
            tins=true;struct cursor tc=inside(v);struct attr t;
            unsigned seen=0;
            while(next(&tc,&t)){
                if(!t.type||t.type>NV_CAKE_TINS||(seen&(1u<<(t.type-1))))return false;
                seen|=1u<<(t.type-1);
                if(!tin_stats(t,&r->tin[t.type-1]))return false;
                if(t.type>r->tin_count)r->tin_count=t.type;
            }
            if(tc.bad||seen!=((1u<<r->tin_count)-1))return false;
        }
    }
    if(c.bad)return false;
    for(unsigned i=0;i<r->tin_count;i++){
        const struct nv_tin *t=&r->tin[i];
        for(unsigned j=0;j<2;j++){
            struct nv_value *max=&r->value[j?NV_Q_PEAK:NV_Q_AVG];
            const struct nv_value *delay=&t->value[j?NV_T_PEAK:NV_T_AVG];
            if(delay->present&&(!max->present||delay->value>max->value))*max=*delay;
        }
    }
    return true;
}
static bool fq_stats(struct attr a,struct nv_qdisc_row *r){
    // The oldest supported UAPI has type + maxpacket/drop_overlimit/ecn_mark.
    if(a.len<16)return false;
    uint32_t type,ecn;memcpy(&type,a.data,4);
    if(type!=TCA_FQ_CODEL_XSTATS_QDISC)return false;
    memcpy(&ecn,a.data+12,4);r->value[NV_Q_ECN]=(struct nv_value){true,ecn};return true;
}
static bool statistics(struct attr a,struct nv_qdisc_row *r,struct attr *app){
    struct cursor c=inside(a);struct attr v;uint64_t seen=0,packets=0;bool wide=false;
    while(next(&c,&v)){
        if(v.type==TCA_STATS_BASIC){
            if(!unique(&seen,v.type)||(v.len!=12&&v.len!=16))return false;
            uint64_t bytes;uint32_t n;memcpy(&bytes,v.data,8);memcpy(&n,v.data+8,4);
            r->value[NV_Q_BYTES]=(struct nv_value){true,bytes};r->value[NV_Q_PACKETS]=(struct nv_value){true,n};
        }else if(v.type==TCA_STATS_PKT64){
            if(!unique(&seen,v.type)||!u64(v,&packets))return false;
            wide=true;
        }else if(v.type==TCA_STATS_QUEUE){
            if(!unique(&seen,v.type)||v.len!=sizeof(struct gnet_stats_queue))return false;
            struct gnet_stats_queue q;memcpy(&q,v.data,sizeof q);
            r->value[NV_Q_DROPS]=(struct nv_value){true,q.drops};r->value[NV_Q_OVERLIMITS]=(struct nv_value){true,q.overlimits};
            r->value[NV_Q_REQUEUES]=(struct nv_value){true,q.requeues};r->value[NV_Q_BACKLOG_BYTES]=(struct nv_value){true,q.backlog};
            r->value[NV_Q_BACKLOG_PACKETS]=(struct nv_value){true,q.qlen};
        }else if(v.type==TCA_STATS_APP){
            if(!unique(&seen,v.type))return false;
            *app=v;
        }
    }
    if(wide&&r->value[NV_Q_PACKETS].present)r->value[NV_Q_PACKETS].value=packets;
    return !c.bad&&r->value[NV_Q_BYTES].present&&r->value[NV_Q_PACKETS].present;
}
enum nv_qparse nv_qdisc_parse(const void *attrs,size_t len,const char *name,uint32_t handle,uint32_t parent,struct nv_qdisc_row *out){
    if(!attrs||!out||len>32768)return NV_QPARSE_INVALID;
    struct cursor c={.p=attrs,.left=len};struct attr v,kind={0},opts={0},stats={0},xstats={0},app={0};
    uint64_t seen=0;
    while(next(&c,&v)){
        struct attr *dest=v.type==TCA_KIND?&kind:v.type==TCA_OPTIONS?&opts:v.type==TCA_STATS2?&stats:v.type==TCA_XSTATS?&xstats:NULL;
        if(!dest)continue;
        if(!unique(&seen,v.type))return NV_QPARSE_INVALID;
        *dest=v;
    }
    if(c.bad||!kind.data||!kind.len||kind.data[kind.len-1]||memchr(kind.data,0,kind.len-1))return NV_QPARSE_INVALID;
    bool cake=kind.len==5&&!memcmp(kind.data,"cake",5),fq=kind.len==9&&!memcmp(kind.data,"fq_codel",9);
    if(!cake&&!fq)return NV_QPARSE_IGNORE;
    if(!stats.data)return NV_QPARSE_INVALID;
    struct nv_qdisc_row r={.kind=cake?NV_QDISC_CAKE:NV_QDISC_FQ_CODEL,.handle=TC_H_MAJ(handle)>>16,
        .parent=parent,.attachment=parent==TC_H_ROOT?NV_ATTACH_ROOT:parent?NV_ATTACH_PARENT:NV_ATTACH_UNKNOWN};
    if(!statistics(stats,&r,&app))return NV_QPARSE_INVALID;
    if(cake){
        if(opts.data&&!cake_options(opts,&r))return NV_QPARSE_INVALID;
        if(app.data&&!cake_stats(app,&r))return NV_QPARSE_INVALID;
    }else if(app.data||xstats.data){
        if(!fq_stats(app.data?app:xstats,&r))return NV_QPARSE_INVALID;
    }
    if(!nv_route_name(name,16))return NV_QPARSE_OMITTED;
    memcpy(r.name,name,strlen(name)+1);
    *out=r;return NV_QPARSE_ROW;
}
static bool same(const struct nv_qdisc_row *a,const struct nv_qdisc_row *b){
    return a->handle==b->handle&&a->kind==b->kind&&a->parent==b->parent&&!strcmp(a->name,b->name);
}
bool nv_qdisc_collect_row(struct nv_qdiscs *out,const struct nv_qdisc_row *row){
    if(!out||!row||out->count>NV_QDISC_MAX||out->tin_count>NV_CAKE_QUEUES)return false;
    for(unsigned i=0;i<out->count;i++)if(same(&out->row[i],row))return false;
    if(out->count<NV_QDISC_MAX)out->row[out->count++]=*row;
    else {
        out->incomplete=true;
        if(row->kind==NV_QDISC_CAKE){
            for(unsigned i=out->count;i>0;i--){
                if(out->row[i-1].kind==NV_QDISC_CAKE)continue;
                memmove(&out->row[i-1],&out->row[i],(out->count-i)*sizeof out->row[0]);
                out->row[out->count-1]=*row;
                break;
            }
        }
    }
    if(row->tin_count){
        out->tin_total++;
        if(out->tin_count<NV_CAKE_QUEUES)out->tin[out->tin_count++]=*row;
    }
    return true;
}
bool nv_capture_qdiscs(struct nv_qdiscs *out){
    if(!out)return false;
    memset(out,0,sizeof *out);out->status=NV_QDISC_FAILED;
    int fd=socket(AF_NETLINK,SOCK_RAW|SOCK_CLOEXEC|SOCK_NONBLOCK,NETLINK_ROUTE);
    if(fd<0){out->status=NV_QDISC_UNAVAILABLE;return nv_boot_ms(&out->source_ms);}
    struct sockaddr_nl kernel={.nl_family=AF_NETLINK};
    if(bind(fd,(struct sockaddr *)&kernel,sizeof kernel))goto done;
    struct {struct nlmsghdr h;struct tcmsg t;} req={.h={.nlmsg_len=sizeof req,.nlmsg_type=RTM_GETQDISC,
        .nlmsg_flags=NLM_F_REQUEST|NLM_F_DUMP,.nlmsg_seq=1},.t={.tcm_family=AF_UNSPEC}};
    if(sendto(fd,&req,sizeof req,0,(struct sockaddr *)&kernel,sizeof kernel)!=(ssize_t)sizeof req)goto done;
    uint64_t start,now;if(!nv_boot_ms(&start))goto done;
    size_t total=0;unsigned messages=0;
    for(unsigned packets=0;packets<128;packets++){
        if(!nv_boot_ms(&now)||now<start||now-start>=2000)goto done;
        struct pollfd p={.fd=fd,.events=POLLIN};int rc=poll(&p,1,(int)(2000-(now-start)));
        if(rc<0&&errno==EINTR)continue;
        if(rc<=0||!(p.revents&POLLIN))goto done;
        union{struct nlmsghdr align;unsigned char bytes[32768];} b;
        struct sockaddr_nl from={0};struct iovec iov={.iov_base=b.bytes,.iov_len=sizeof b.bytes};
        struct msghdr msg={.msg_name=&from,.msg_namelen=sizeof from,.msg_iov=&iov,.msg_iovlen=1};
        ssize_t n=recvmsg(fd,&msg,0);
        if(n<=0||from.nl_pid!=0||from.nl_family!=AF_NETLINK)goto done;
        if((msg.msg_flags&MSG_TRUNC)||(size_t)n>262144-total){out->status=NV_QDISC_OVERSIZE;goto done;}
        total+=(size_t)n;size_t left=(size_t)n;const unsigned char *cur=b.bytes;
        while(left>=sizeof(struct nlmsghdr)){
            struct nlmsghdr h;memcpy(&h,cur,sizeof h);
            size_t len=h.nlmsg_len,aligned=(len+3u)&~(size_t)3u;
            if(len<sizeof h||aligned>left||h.nlmsg_seq!=1||(h.nlmsg_flags&NLM_F_DUMP_INTR)||++messages>512)goto done;
            if(h.nlmsg_type==NLMSG_DONE){
                int error=0;
                if(len>=sizeof h+sizeof error)memcpy(&error,cur+sizeof h,sizeof error);
                if(!error&&aligned==left)out->status=NV_QDISC_OBSERVED;
                goto done;
            }
            if(h.nlmsg_type!=RTM_NEWQDISC||len<NLMSG_LENGTH(sizeof(struct tcmsg)))goto done;
            struct tcmsg t;memcpy(&t,cur+sizeof h,sizeof t);
            char name[IF_NAMESIZE]={0};if(t.tcm_ifindex>0)(void)if_indextoname((unsigned)t.tcm_ifindex,name);
            struct nv_qdisc_row row;
            enum nv_qparse r=nv_qdisc_parse(cur+NLMSG_LENGTH(sizeof t),len-NLMSG_LENGTH(sizeof t),name,t.tcm_handle,t.tcm_parent,&row);
            if(r==NV_QPARSE_INVALID)goto done;
            if(r==NV_QPARSE_OMITTED)out->incomplete=true;
            if(r==NV_QPARSE_ROW&&!nv_qdisc_collect_row(out,&row))goto done;
            cur+=aligned;left-=aligned;
        }
        if(left)goto done;
    }
    out->status=NV_QDISC_OVERSIZE;
done:
    close(fd);
    if(out->status!=NV_QDISC_OBSERVED){out->count=out->tin_count=out->tin_total=0;out->incomplete=false;}
    return nv_boot_ms(&out->source_ms);
}
