#define _GNU_SOURCE
#include "connectivity.h"
#include "clock.h"
#include "readers.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
static bool address(const char *s,int family){
    struct in6_addr v;
    return s&&inet_pton(family,s,&v)==1;
}
bool nv_probe_config_valid(const struct nv_probe_config *p){
    return p&&strnlen(p->ipv4,sizeof p->ipv4)<sizeof p->ipv4&&strnlen(p->ipv6,sizeof p->ipv6)<sizeof p->ipv6&&
        address(p->ipv4,AF_INET)&&address(p->ipv6,AF_INET6);
}
static bool word(const char **p,const char *end,const char **s,size_t *len){
    while(*p<end&&(**p==' '||**p=='\t'))++*p;
    *s=*p;while(*p<end&&**p!=' '&&**p!='\t'&&**p!='\r')++*p;
    *len=(size_t)(*p-*s);return *len!=0;
}
static bool hex(const char *s,size_t n,uint32_t *out){
    if(!n||n>8)return false;
    uint32_t v=0;
    for(size_t i=0;i<n;i++){
        char c=s[i];unsigned d;
        if(c>='0'&&c<='9')d=(unsigned)(c-'0');
        else if(c>='A'&&c<='F')d=(unsigned)(c-'A')+10;
        else if(c>='a'&&c<='f')d=(unsigned)(c-'a')+10;
        else return false;
        v=(v<<4)|d;
    }
    *out=v;return true;
}
bool nv_gateway_parse(const char *text,size_t len,char ip[16],char iface[16]){
    if(!text||!len||len>16384||memchr(text,0,len)||!ip||!iface)return false;
    const char *end=text+len,*line=memchr(text,'\n',len);
    if(!line||!memmem(text,(size_t)(line-text),"Gateway",7))return false;
    line++;uint64_t best=UINT64_MAX;uint32_t gateway=0;unsigned rows=0;
    while(line<end){
        const char *e=memchr(line,'\n',(size_t)(end-line));if(!e||++rows>256)return false;
        const char *p=line,*s;size_t n;uint32_t dest=0,gw=0,flags=0,mask=0;uint64_t metric=0;char name[16]={0};
        for(unsigned i=0;i<=7;i++){
            if(!word(&p,e,&s,&n))return false;
            if(i==0){if(!n||n>=sizeof name)return false;memcpy(name,s,n);}
            if(i==1&&!hex(s,n,&dest))return false;
            if(i==2&&!hex(s,n,&gw))return false;
            if(i==3&&!hex(s,n,&flags))return false;
            if(i==6&&!nv_decimal_u64(s,n,&metric))return false;
            if(i==7&&!hex(s,n,&mask))return false;
        }
        if(!dest&&!mask&&(flags&3u)==3u&&gw&&metric<best){best=metric;gateway=gw;memcpy(iface,name,sizeof name);}
        line=e+1;
    }
    if(!gateway)return false;
    struct in_addr a;unsigned char bytes[4];
    for(unsigned i=0;i<4;i++)bytes[i]=(unsigned char)(gateway>>(8*i));
    memcpy(&a,bytes,4);return inet_ntop(AF_INET,&a,ip,16)!=NULL;
}
bool nv_resolver_parse(const char *text,size_t len,char ip[46]){
    if(!text||!len||len>4096||memchr(text,0,len)||!ip)return false;
    const char *end=text+len;
    for(const char *line=text;line<end;){
        const char *e=memchr(line,'\n',(size_t)(end-line));if(!e)e=end;
        const char *p=line,*s;size_t n;
        if(word(&p,e,&s,&n)&&n==10&&!memcmp(s,"nameserver",10)&&word(&p,e,&s,&n)&&n<46){
            char name[46]={0};memcpy(name,s,n);
            if(address(name,AF_INET)||address(name,AF_INET6)){memcpy(ip,name,n+1);return true;}
        }
        line=e==end?end:e+1;
    }
    return false;
}
static uint16_t get16(const unsigned char *p){return (uint16_t)((unsigned)p[0]*256u+p[1]);}
static void put16(unsigned char *p,uint16_t v){p[0]=(unsigned char)(v>>8);p[1]=(unsigned char)v;}
static const unsigned char question[]={7,'e','x','a','m','p','l','e',3,'c','o','m',0,0,1,0,1};
_Static_assert(sizeof question+12==NV_DNS_QUERY,"DNS query size");
void nv_dns_query(unsigned char out[NV_DNS_QUERY],uint16_t id){
    memset(out,0,NV_DNS_QUERY);put16(out,id);out[2]=1;out[5]=1;memcpy(out+12,question,sizeof question);
}
/* Canonical uncompressed DNS wire labels, ASCII case-folded. Keep names
 * local to this parser. The strictly backward pointers and bounded label
 * expansion reject cycles, oversized names and truncated encodings. */
#define DNS_NAME_BYTES 255u
#define DNS_RR_MAX 128u
struct dns_name {unsigned char data[DNS_NAME_BYTES];size_t len;};
static bool decode_name(const unsigned char *p,size_t n,size_t *pos,struct dns_name *out){
    size_t at=*pos,resume=0,used=0;bool jumped=false;unsigned steps=0;
    while(at<n&&++steps<=DNS_RR_MAX){
        unsigned z=p[at++];
        if(!z){
            if(used>=sizeof out->data)return false;
            out->data[used++]=0;out->len=used;*pos=jumped?resume:at;return true;
        }
        if((z&192u)==192u){
            if(at>=n)return false;
            size_t to=((size_t)(z&63u)<<8)|p[at++];
            if(to<12||to>=at-2)return false;
            if(!jumped){resume=at;jumped=true;}at=to;continue;
        }
        if(z>63||z>n-at||used+z+1>=sizeof out->data)return false;
        out->data[used++]=(unsigned char)z;
        for(unsigned i=0;i<z;i++){
            unsigned char c=p[at++];
            out->data[used++]=c>='A'&&c<='Z'?(unsigned char)(c+('a'-'A')):c;
        }
    }
    return false;
}
static bool same_name(const struct dns_name *a,const struct dns_name *b){
    return a->len==b->len&&!memcmp(a->data,b->data,a->len);
}
/* Store only answer offsets, not 128 expanded names. All offsets fit
 * uint16_t under the 4096-byte packet cap. Walk a single reachable
 * alias chain; a repeated owner, conflicting target or A+CNAME at the
 * same owner cannot establish a positive answer. */
struct dns_answer {uint16_t owner,rdata;bool cname;};
enum nv_dns_result nv_dns_reply(const unsigned char *p,size_t n,uint16_t id){
    if(!p||n<NV_DNS_QUERY||n>4096||get16(p)!=id||!(p[2]&128u)||(p[2]&120u)||get16(p+4)!=1)return NV_DNS_IGNORE;
    struct dns_name question_name={.len=sizeof question-4},owner;
    memcpy(question_name.data,question,question_name.len);
    size_t pos=12;
    if(!decode_name(p,n,&pos,&owner)||!same_name(&question_name,&owner)||
       n-pos<4||memcmp(p+pos,question+sizeof question-4,4))return NV_DNS_IGNORE;
    pos+=4;
    if(p[2]&2u)return NV_DNS_UNKNOWN;
    unsigned rcode=p[3]&15u,answers=get16(p+6),ns=get16(p+8),additional=get16(p+10);
    if(answers+ns+additional>DNS_RR_MAX)return NV_DNS_UNKNOWN;
    struct dns_answer relevant[DNS_RR_MAX];unsigned count=0;
    for(unsigned i=0;i<answers+ns+additional;i++){
        size_t start=pos;
        if(!decode_name(p,n,&pos,&owner)||n-pos<10)return NV_DNS_UNKNOWN;
        unsigned type=get16(p+pos),klass=get16(p+pos+2),len=get16(p+pos+8);
        pos+=10;if(len>n-pos)return NV_DNS_UNKNOWN;
        if(klass==1&&type==5){
            size_t end=pos;struct dns_name target;
            if(!decode_name(p,n,&end,&target)||end!=pos+len)return NV_DNS_UNKNOWN;
        }
        if(klass==1&&type==1&&len!=4)return NV_DNS_UNKNOWN;
        if(i<answers&&klass==1&&(type==5||type==1))
            relevant[count++]=(struct dns_answer){(uint16_t)start,(uint16_t)pos,type==5};
        pos+=len;
    }
    if(pos!=n)return NV_DNS_UNKNOWN;
    if(rcode)return NV_DNS_FAILED;
    struct dns_name current=question_name;
    bool visited[DNS_RR_MAX]={0};
    for(unsigned step=0;step<=count;step++){
        bool have_a=false,have_alias=false;unsigned alias=0;
        struct dns_name target={0};
        for(unsigned i=0;i<count;i++){
            size_t at=relevant[i].owner;
            if(!decode_name(p,n,&at,&owner))return NV_DNS_UNKNOWN;
            if(!same_name(&current,&owner))continue;
            if(!relevant[i].cname){have_a=true;continue;}
            if(visited[i])return NV_DNS_UNKNOWN;
            at=relevant[i].rdata;struct dns_name next;
            if(!decode_name(p,n,&at,&next))return NV_DNS_UNKNOWN;
            if(have_alias&&!same_name(&target,&next))return NV_DNS_UNKNOWN;
            if(!have_alias){target=next;alias=i;have_alias=true;}
        }
        if(have_a)return have_alias?NV_DNS_UNKNOWN:NV_DNS_OK;
        if(!have_alias)return NV_DNS_FAILED;
        visited[alias]=true;current=target;
    }
    return NV_DNS_UNKNOWN;
}
static bool time_us(uint64_t *out){
    struct timespec t;
    if(clock_gettime(CLOCK_BOOTTIME,&t)||t.tv_sec<0||t.tv_nsec<0||t.tv_nsec>=1000000000L||
       (uint64_t)t.tv_sec>NV_WIRE_TIME_MAX/1000)return false;
    *out=(uint64_t)t.tv_sec*1000000+(uint64_t)t.tv_nsec/1000;return true;
}
static bool random_bytes(void *p,size_t n){
    unsigned char *s=p;
    while(n){ssize_t z=getrandom(s,n,GRND_NONBLOCK);if(z<0&&errno==EINTR)continue;if(z<=0)return false;s+=z;n-=(size_t)z;}
    return true;
}
static int open_connected(const char *ip,bool dns,const char *iface){
    struct sockaddr_storage sa={0};socklen_t len;int family;
    struct sockaddr_in *a=(struct sockaddr_in *)(void *)&sa;
    struct sockaddr_in6 *b=(struct sockaddr_in6 *)(void *)&sa;
    if(inet_pton(AF_INET,ip,&a->sin_addr)==1){family=AF_INET;a->sin_family=AF_INET;a->sin_port=dns?htons(53):0;len=sizeof *a;}
    else if(inet_pton(AF_INET6,ip,&b->sin6_addr)==1){family=AF_INET6;b->sin6_family=AF_INET6;b->sin6_port=dns?htons(53):0;len=sizeof *b;}
    else return -1;
    int proto=dns?IPPROTO_UDP:family==AF_INET?IPPROTO_ICMP:IPPROTO_ICMPV6;
    int fd=socket(family,SOCK_DGRAM|SOCK_NONBLOCK|SOCK_CLOEXEC,proto);
    if(fd<0)return -1;
    if((iface&&(!*iface||setsockopt(fd,SOL_SOCKET,SO_BINDTODEVICE,iface,(socklen_t)(strlen(iface)+1))))||connect(fd,(struct sockaddr *)&sa,len)){close(fd);return -1;}
    return fd;
}
struct run {
    int fd;bool ipv6,bad;
    unsigned sent,got;
    uint64_t stamp[2],rtt[2];
    unsigned char cookie[16];
};
static void send_ping(struct run *r,uint64_t now){
    if(r->fd<0||r->bad||r->sent>=2)return;
    unsigned char p[NV_PROBE_PACKET]={0};
    p[0]=r->ipv6?128:8;put16(p+6,(uint16_t)(r->sent+1));memcpy(p+8,r->cookie,sizeof r->cookie);
    ssize_t n=send(r->fd,p,sizeof p,0);
    if(n!=(ssize_t)sizeof p){r->bad=true;return;}
    r->stamp[r->sent++]=now;
}
static void receive_ping(struct run *r){
    for(unsigned i=0;i<8;i++){
        unsigned char p[128];ssize_t n=recv(r->fd,p,sizeof p,MSG_DONTWAIT);
        if(n<0){if(errno==EINTR)continue;if(errno!=EAGAIN&&errno!=EWOULDBLOCK)r->bad=true;break;}
        if(n!=NV_PROBE_PACKET||p[0]!=(r->ipv6?129:0)||p[1]||memcmp(p+8,r->cookie,sizeof r->cookie))continue;
        unsigned seq=get16(p+6);uint64_t now;
        if(!seq||seq>r->sent||(r->got&(1u<<(seq-1)))||!time_us(&now)||now<r->stamp[seq-1]||now-r->stamp[seq-1]>2000000)continue;
        r->got|=1u<<(seq-1);r->rtt[seq-1]=now-r->stamp[seq-1];
    }
}
static bool resolver(const char *path,char ip[46]){
    int fd=path?open(path,O_RDONLY|O_CLOEXEC|O_NONBLOCK):-1;
    if(fd<0)return false;
    struct stat st;char b[4097];size_t n=0;bool ok=!fstat(fd,&st)&&S_ISREG(st.st_mode);
    while(ok&&n<sizeof b){
        ssize_t r=read(fd,b+n,sizeof b-n);
        if(r<0&&errno==EINTR)continue;
        if(r<0){ok=false;break;}
        if(!r)break;
        n+=(size_t)r;
    }
    close(fd);return ok&&n<=4096&&nv_resolver_parse(b,n,ip);
}
bool nv_capture_connectivity(const struct nv_probe_config *config,int netfd,const char *resolv,struct nv_connectivity *out){
    if(!out||!nv_probe_config_valid(config))return false;
    memset(out,0,sizeof *out);out->disabled=!config->enabled;
    if(out->disabled)return nv_boot_ms(&out->source_ms);
    char gateway[16]={0},iface[16]={0},dns[46]={0},text[16384];size_t n;
    if(nv_read_at(netfd,"route",text,sizeof text,&n))(void)nv_gateway_parse(text,n,gateway,iface);
    (void)resolver(resolv,dns);
    const char *targets[]={config->ipv4,config->ipv6,gateway};
    struct run runs[3]={0};
    struct pollfd fds[4]={0};
    for(unsigned i=0;i<3;i++){
        runs[i].fd=-1;runs[i].ipv6=i==1;
        if(targets[i][0]&&random_bytes(runs[i].cookie,sizeof runs[i].cookie))runs[i].fd=open_connected(targets[i],false,i==2?iface:NULL);
        fds[i]=(struct pollfd){.fd=runs[i].fd,.events=POLLIN};
    }
    uint16_t id=0;int dfd=-1;bool dns_sent=false;
    enum nv_dns_result dr=NV_DNS_IGNORE;
    if(dns[0]&&random_bytes(&id,sizeof id))dfd=open_connected(dns,true,NULL);
    fds[3]=(struct pollfd){.fd=dfd,.events=POLLIN};
    uint64_t start,now;bool ok=time_us(&start);uint64_t dns_time=0;
    if(ok){
        for(unsigned i=0;i<3;i++)send_ping(&runs[i],start);
        if(dfd>=0){
            unsigned char q[NV_DNS_QUERY];nv_dns_query(q,id);
            dns_sent=send(dfd,q,sizeof q,0)==(ssize_t)sizeof q;
            if(!dns_sent)fds[3].fd=-1;
        }
        bool second=false,finished=false;
        for(unsigned cycles=0;cycles<128;cycles++){
            if(!time_us(&now)||now<start){ok=false;break;}
            uint64_t elapsed=now-start;
            if(elapsed>=2500000){finished=true;break;}
            if(!second&&elapsed>=1000000){for(unsigned i=0;i<3;i++)send_ping(&runs[i],now);second=true;}
            bool pending=dns_sent&&dr==NV_DNS_IGNORE;
            for(unsigned i=0;i<3;i++){
                if(runs[i].bad||runs[i].got==3)fds[i].fd=-1;
                else if(fds[i].fd>=0)pending=true;
            }
            if(!pending){finished=true;break;}
            uint64_t deadline=second?2500000:1000000;
            int ms=(int)((deadline-elapsed+999)/1000);
            int rc=poll(fds,4,ms);
            if(rc<0&&errno==EINTR)continue;
            if(rc<0){ok=false;break;}
            for(unsigned i=0;i<3;i++)if(fds[i].revents&POLLIN)receive_ping(&runs[i]);
            for(unsigned i=0;i<3;i++)if(fds[i].revents&(POLLERR|POLLNVAL|POLLHUP))runs[i].bad=true;
            if(fds[3].revents&POLLIN){
                unsigned char p[4097];ssize_t z=recv(dfd,p,sizeof p,MSG_DONTWAIT);
                if(z>0)dr=nv_dns_reply(p,(size_t)z,id);
                if(dr!=NV_DNS_IGNORE){
                    if(!time_us(&now)||now<start){ok=false;break;}
                    dns_time=now-start;fds[3].fd=-1;
                }
            }
            if(fds[3].revents&(POLLERR|POLLNVAL|POLLHUP)){dr=NV_DNS_UNKNOWN;fds[3].fd=-1;}
        }
        // A flood of irrelevant replies must not turn a prematurely
        // exhausted iteration budget into a false reachability failure.
        if(!finished){for(unsigned i=0;i<3;i++)if(runs[i].got!=3)runs[i].bad=true;if(dr==NV_DNS_IGNORE)dr=NV_DNS_UNKNOWN;}
    }
    for(unsigned i=0;i<3;i++)if(runs[i].fd>=0)close(runs[i].fd);
    if(dfd>=0)close(dfd);
    if(!ok||!nv_boot_ms(&out->source_ms))return false;
    for(unsigned i=0;i<3;i++){
        struct nv_probe *p=&out->row[i];const struct run *r=&runs[i];p->source_ms=out->source_ms;
        if(r->bad||r->sent!=2)continue;
        p->available=true;p->sent=r->sent;p->received=(r->got&1u?1u:0u)+(r->got&2u?1u:0u);p->reachable=p->received>0;
        if(p->received){p->have_latency=true;p->latency_ms=(double)(r->rtt[0]+r->rtt[1])/(1000.0*p->received);}
        if(p->received==2){p->have_spread=true;p->spread_ms=(double)(r->rtt[0]>r->rtt[1]?r->rtt[0]-r->rtt[1]:r->rtt[1]-r->rtt[0])/1000.0;}
    }
    struct nv_probe *p=&out->row[3];p->source_ms=out->source_ms;
    if(dns_sent&&dr!=NV_DNS_UNKNOWN){
        p->available=true;p->reachable=dr==NV_DNS_OK;
        if(p->reachable){p->have_latency=true;p->latency_ms=(double)dns_time/1000.0;}
    }
    return true;
}
