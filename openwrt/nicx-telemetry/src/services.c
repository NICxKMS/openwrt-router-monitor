#define _GNU_SOURCE
#include "services.h"
#include <errno.h>
#include <fcntl.h>
#include <linux/netfilter.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nf_tables.h>
#include <linux/netlink.h>
#include <poll.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
#include <limits.h>
#include <sys/stat.h>
#include <time.h>
#include <stdlib.h>
#include "clock.h"

static const char *const names[]={"dnsmasq","odhcpd","sysntpd","https-dns-proxy","adguardhome","hostapd","rpcd","network","uhttpd","firewall","adblock-fast","cake-autorate"};
const char *nv_service_name(unsigned i){return i<NV_SERVICE_FLAGS?names[i]:NULL;}
/* Refuse dynamic blocks, continuations and multiline shell strings.
 * Only a bounded, single-line assignment format is supported. */
static bool literal_assignment(const char *line){
    if(!*line||*line=='#'||(*line=='\r'&&!line[1]))return true;
    const char *p=line;
    if(!((*p>='a'&&*p<='z')||(*p>='A'&&*p<='Z')||*p=='_'))return false;
    do{p++;}while((*p>='a'&&*p<='z')||(*p>='A'&&*p<='Z')||(*p>='0'&&*p<='9')||*p=='_');
    if(*p++!='=')return false;
    char quote=0;unsigned parentheses=0;bool space=false;
    for(;*p;p++){
        char c=*p;
        if(!quote&&!parentheses&&c=='#'&&space)break;
        if(c=='\\'||c=='$'||c==96||c==';'||c=='|'||c=='&'||c=='<'||c=='>')return false;
        if(quote){if(c==quote)quote=0;}
        else if(c=='\''||c=='"')quote=c;
        else if(c=='('){if(parentheses)return false;parentheses=1;}
        else if(c==')'){if(!parentheses)return false;parentheses=0;}
        space=c==' '||c=='\t'||c=='\r';
    }
    return !quote&&!parentheses;
}
/* Literal values only; never source or execute controller configuration.
 * Observed means static file literals, not the running shell's effective state. */
bool nv_autorate_parse(const char *data,size_t len,struct nv_autorate_config *out){
    if(!out)return false;
    *out=(struct nv_autorate_config){.status=NV_AUTORATE_UNSUPPORTED};
    if(!data||!len||len>NV_AUTORATE_CONFIG_LIMIT||memchr(data,0,len))return false;
    static const char *const keys[6]={"min_dl_shaper_rate_kbps","base_dl_shaper_rate_kbps","max_dl_shaper_rate_kbps",
        "min_ul_shaper_rate_kbps","base_ul_shaper_rate_kbps","max_ul_shaper_rate_kbps"};
    struct nv_autorate_config result={.status=NV_AUTORATE_OBSERVED};unsigned seen=0;
    char buf[NV_AUTORATE_CONFIG_LIMIT+1];memcpy(buf,data,len);buf[len]=0;
    char *save=NULL;
    for(char *line=strtok_r(buf,"\n",&save);line;line=strtok_r(NULL,"\n",&save)){
        while(*line==' '||*line=='\t')line++;
        if(!literal_assignment(line))return false;
        for(unsigned i=0;i<6;i++){
            size_t n=strlen(keys[i]);
            if(strncmp(line,keys[i],n))continue;
            if(line[n]!='=')continue;
            if(seen&(1u<<i))return false;
            const char *v=line+n+1;uint32_t value=0;
            if(*v<'1'||*v>'9')return false;
            do{uint32_t digit=(uint32_t)(*v-'0');if(value>(1000000000u-digit)/10u)return false;value=value*10u+digit;v++;}while(*v>='0'&&*v<='9');
            if(*v&&*v!=' '&&*v!='\t'&&*v!='\r')return false;
            while(*v==' '||*v=='\t'||*v=='\r')v++;
            if(*v&&*v!='#')return false;
            if(!value)return false;
            result.rate[i/3][i%3]=value;seen|=1u<<i;
        }
    }
    if(seen!=63u)return false;
    for(unsigned d=0;d<2;d++)if(result.rate[d][0]>result.rate[d][1]||result.rate[d][1]>result.rate[d][2])return false;
    *out=result;return true;
}
void nv_autorate_capture(struct nv_autorate_config *out){
    if(!out)return;
    *out=(struct nv_autorate_config){.status=NV_AUTORATE_UNAVAILABLE};
    int fd=open("/etc/cake-autorate/config.primary.sh",O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return;
    struct stat st;char buf[NV_AUTORATE_CONFIG_LIMIT+1];size_t len=0;
    if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_uid!=0||(st.st_mode&022)||st.st_size<=0||st.st_size>NV_AUTORATE_CONFIG_LIMIT)goto done;
    while(len<sizeof buf){
        ssize_t n=read(fd,buf+len,sizeof buf-len);
        if(n<0&&errno==EINTR)continue;
        if(n<0)goto done;
        if(!n){(void)nv_autorate_parse(buf,len,out);break;}
        len+=(size_t)n;
    }
done:
    close(fd);
}
/* SUMMARY rows from installed CAKE-autorate 3.2.2. Never emit
 * reflector identities, text, raw log records, or an inferred RTT. */
static bool log_integer(const char *p,int64_t min,int64_t max,int64_t *out){
    if(!p||!*p||(*p!='-'&&(*p<'0'||*p>'9')))return false;
    char *end=NULL;errno=0;long long v=strtoll(p,&end,10);
    if(errno||end==p||*end||v<min||v>max)return false;
    *out=(int64_t)v;return true;
}
static bool log_epoch(char *p,uint64_t *out){
    char *dot=strchr(p,'.');
    if(dot){
        *dot++=0;
        size_t n=strlen(dot);
        if(!n||n>9||strspn(dot,"0123456789")!=n)return false;
    }
    int64_t v;
    if(!log_integer(p,1,INT64_C(9999999999),&v))return false;
    *out=(uint64_t)v;return true;
}
static bool summary_row(char *line,uint64_t *stamp,struct nv_autorate_log *out){
    char *field[13],*p=line;
    for(unsigned i=0;i<13;i++){
        field[i]=p;char *end=strchr(p,';');
        if((i<12)!=!!end)return false;
        if(end){*end=0;p=end+1;}
        while(*field[i]==' '||*field[i]=='\t')field[i]++;
        size_t n=strlen(field[i]);while(n&&(field[i][n-1]==' '||field[i][n-1]=='\t'||field[i][n-1]=='\r'))field[i][--n]=0;
    }
    if(strcmp(field[0],"SUMMARY")||!log_epoch(field[2],stamp))return false;
    struct nv_autorate_log r={.status=NV_AL_OBSERVED};
    for(unsigned d=0;d<2;d++){
        int64_t achieved,delay_count,delta,shaper;
        if(!log_integer(field[3+d],0,1000000000,&achieved)||
           !log_integer(field[5+d],0,1000000,&delay_count)||
           !log_integer(field[7+d],-200000000,200000000,&delta)||
           !log_integer(field[11+d],1,1000000000,&shaper))return false;
        r.achieved[d]=(uint32_t)achieved;r.delay_count[d]=(uint32_t)delay_count;
        r.delta_us[d]=(int32_t)delta;r.shaper[d]=(uint32_t)shaper;
    }
    *out=r;return true;
}
/* A SHAPER record announces an attempted change, not successful tc
 * application. Ignore the interface label and all other free-form text. */
static bool change_row(char *line,uint64_t *stamp,uint32_t *rate){
    char *date=strchr(line,';');if(!date)return false;
    char *epoch=strchr(date+1,';');if(!epoch)return false;
    char *message=strchr(epoch+1,';');if(!message)return false;
    *message++=0;epoch++;
    while(*epoch==' ')epoch++;
    size_t n=strlen(epoch);while(n&&epoch[n-1]==' ')epoch[--n]=0;
    if(!log_epoch(epoch,stamp))return false;
    while(*message==' ')message++;
    static const char prefix[]="tc qdisc change root dev ";
    if(strncmp(message,prefix,sizeof prefix-1))return false;
    const char *iface=message+sizeof prefix-1;const char *p=iface;
    while((*p>='a'&&*p<='z')||(*p>='A'&&*p<='Z')||(*p>='0'&&*p<='9')||*p=='_'||*p=='-'||*p=='.')p++;
    if(p==iface||(size_t)(p-iface)>15||strncmp(p," cake bandwidth ",16))return false;
    p+=16;size_t digits=strspn(p,"0123456789");
    if(!digits||digits>10||strcmp(p+digits,"Kbit"))return false;
    char number[11];memcpy(number,p,digits);number[digits]=0;int64_t value;
    if(!log_integer(number,1,1000000000,&value))return false;
    *rate=(uint32_t)value;return true;
}
void nv_autorate_log_parse(const char *data,size_t len,bool partial_start,uint64_t now_s,struct nv_autorate_log *out,struct nv_autorate_changes *changes){
    if(!out||!changes)return;
    *out=(struct nv_autorate_log){.status=NV_AL_NO_RECORD};
    *changes=(struct nv_autorate_changes){.status=NV_AL_NO_RECORD};
    if(!data||len>NV_AUTORATE_TAIL_LIMIT||memchr(data,0,len)){out->status=changes->status=NV_AL_UNAVAILABLE;return;}
    struct nv_autorate_log last={0};uint64_t stamp=0;
    size_t start=0;
    if(partial_start){while(start<len&&data[start]!='\n')start++;if(start<len)start++;}
    while(start<len){
        size_t end=start;while(end<len&&data[end]!='\n')end++;
        if(end==len)break; /* never read an incomplete final line */
        if(end-start<512&&end-start>=8&&!memcmp(data+start,"SUMMARY;",8)){
            char line[512];memcpy(line,data+start,end-start);line[end-start]=0;
            struct nv_autorate_log r;uint64_t t;
            if(summary_row(line,&t,&r)){last=r;stamp=t;}
            else {last=(struct nv_autorate_log){0};stamp=0;}
        }
        if(end-start<512&&end-start>=7&&!memcmp(data+start,"SHAPER;",7)){
            char line[512];memcpy(line,data+start,end-start);line[end-start]=0;
            uint64_t t;uint32_t rate;
            if(change_row(line,&t,&rate)){
                if(now_s&&t<=now_s&&now_s-t<=120){
                    changes->status=NV_AL_OBSERVED;changes->count++;
                    changes->age_s=(uint32_t)(now_s-t);changes->last_rate_kbps=rate;
                }else if(changes->status!=NV_AL_OBSERVED)changes->status=NV_AL_STALE;
            }
        }
        start=end+1;
    }
    if(!stamp)return;
    /* Device wall time is only used to reject old/future log rows;
     * it does not establish trusted event time. */
    if(!now_s||stamp>now_s||now_s-stamp>120){out->status=NV_AL_STALE;return;}
    last.age_s=(uint32_t)(now_s-stamp);*out=last;
}
void nv_autorate_log_capture(struct nv_autorate_log *out,struct nv_autorate_changes *changes){
    *out=(struct nv_autorate_log){.status=NV_AL_UNAVAILABLE};
    *changes=(struct nv_autorate_changes){.status=NV_AL_UNAVAILABLE};
    int fd=open("/var/log/cake-autorate.primary.log",O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return;
    struct stat st;char buf[NV_AUTORATE_TAIL_LIMIT];
    if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_uid!=0||(st.st_mode&022)||st.st_nlink!=1||st.st_size<0)goto done;
    off_t start=st.st_size>(off_t)sizeof buf?st.st_size-(off_t)sizeof buf:0;
    size_t want=(size_t)(st.st_size-start);
    char previous=0;
    if(start&&pread(fd,&previous,1,start-1)!=1)goto done;
    ssize_t got=pread(fd,buf,want,start);
    struct stat after;
    if(got<0||(size_t)got!=want||fstat(fd,&after)||after.st_size<st.st_size)goto done;
    time_t now=time(NULL);
    nv_autorate_log_parse(buf,want,start!=0&&previous!='\n',now>0?(uint64_t)now:0,out,changes);
done:
    close(fd);
}
enum nv_adblock_check nv_adblock_state(const char *s){
    if(!s)return NV_ADBLOCK_UNAVAILABLE;
    if(!strcmp(s,"statusSuccess"))return NV_ADBLOCK_SUCCESS;
    if(!strcmp(s,"statusStopped"))return NV_ADBLOCK_STOPPED;
    if(!strcmp(s,"statusFail"))return NV_ADBLOCK_FAILED;
    const char *const transitioning[]={"statusStarting","statusRestarting","statusForceReloading","statusDownloading","statusProcessing","statusTriggerBootWait","statusTriggerStartWait"};
    for(size_t i=0;i<sizeof transitioning/sizeof transitioning[0];i++)if(!strcmp(s,transitioning[i]))return NV_ADBLOCK_TRANSITION;
    return NV_ADBLOCK_UNAVAILABLE;
}
/* GETTABLE is a read-only nftables request with one exact table name.
 * No rule dump, no policy change, no command or error text export. */
enum nv_firewall_check nv_nft_table_status(void){
    int fd=socket(AF_NETLINK,SOCK_RAW|SOCK_CLOEXEC|SOCK_NONBLOCK,NETLINK_NETFILTER);
    if(fd<0)return errno==EPROTONOSUPPORT||errno==EAFNOSUPPORT?NV_NFT_UNAVAILABLE:NV_NFT_UNKNOWN;
    enum nv_firewall_check result=NV_NFT_UNKNOWN;
    struct sockaddr_nl addr={.nl_family=AF_NETLINK};
    if(bind(fd,(struct sockaddr *)&addr,sizeof addr))goto done;
    struct {
        struct nlmsghdr h;
        struct nfgenmsg g;
        struct nlattr a;
        char name[4];
    } req={.h={.nlmsg_len=sizeof req,.nlmsg_type=(NFNL_SUBSYS_NFTABLES<<8)|NFT_MSG_GETTABLE,
        .nlmsg_flags=NLM_F_REQUEST|NLM_F_ACK,.nlmsg_seq=1},.g={.nfgen_family=NFPROTO_INET,.version=NFNETLINK_V0},
        .a={.nla_len=sizeof(struct nlattr)+4,.nla_type=NFTA_TABLE_NAME},.name="fw4"};
    if(sendto(fd,&req,sizeof req,0,(struct sockaddr *)&addr,sizeof addr)!=(ssize_t)sizeof req)goto done;
    uint64_t start,now;if(!nv_boot_ms(&start))goto done;
    bool found=false;
    for(unsigned tries=0;tries<8;tries++){
        if(!nv_boot_ms(&now)||now<start||now-start>=750)break;
        struct pollfd p={.fd=fd,.events=POLLIN};int rc=poll(&p,1,(int)(750-(now-start)));
        if(rc<0&&errno==EINTR)continue;
        if(rc<=0||!(p.revents&POLLIN))break;
        union {struct nlmsghdr align;unsigned char bytes[8192];} buf;
        struct sockaddr_nl from={0};
        struct iovec iov={.iov_base=buf.bytes,.iov_len=sizeof buf.bytes};
        struct msghdr msg={.msg_name=&from,.msg_namelen=sizeof from,.msg_iov=&iov,.msg_iovlen=1};
        ssize_t n=recvmsg(fd,&msg,0);
        if(n<=0||(msg.msg_flags&MSG_TRUNC)||from.nl_pid!=0||from.nl_family!=AF_NETLINK)break;
        size_t left=(size_t)n;unsigned char *cur=buf.bytes;
        while(left>=sizeof(struct nlmsghdr)){
            struct nlmsghdr *h=(struct nlmsghdr *)(void *)cur;
            size_t len=h->nlmsg_len,aligned=(len+3u)&~(size_t)3u;
            if(len<sizeof *h||aligned>left||h->nlmsg_seq!=1)goto done;
            if(h->nlmsg_type==NLMSG_ERROR){
                if(len<NLMSG_LENGTH(sizeof(struct nlmsgerr)))goto done;
                struct nlmsgerr e;memcpy(&e,NLMSG_DATA(h),sizeof e);
                if(e.error==0&&found)result=NV_NFT_PRESENT;
                else if(e.error==-ENOENT&&!found)result=NV_NFT_ABSENT;
                goto done;
            }
            if(h->nlmsg_type==((NFNL_SUBSYS_NFTABLES<<8)|NFT_MSG_NEWTABLE)){
                if(len<NLMSG_LENGTH(sizeof(struct nfgenmsg)))goto done;
                const struct nfgenmsg *g=NLMSG_DATA(h);
                if(g->nfgen_family!=NFPROTO_INET)goto done;
                size_t remaining=len-NLMSG_LENGTH(sizeof *g);
                const unsigned char *a=(const unsigned char *)g+sizeof *g;
                while(remaining>=sizeof(struct nlattr)){
                    struct nlattr attr;memcpy(&attr,a,sizeof attr);
                    size_t z=attr.nla_len,padded=(z+3u)&~(size_t)3u;
                    if(z<sizeof attr||padded>remaining)goto done;
                    if((attr.nla_type&NLA_TYPE_MASK)==NFTA_TABLE_NAME){
                        if(z!=sizeof attr+4||memcmp(a+sizeof attr,"fw4",4)||found)goto done;
                        found=true;
                    }
                    a+=padded;remaining-=padded;
                }
                if(remaining)goto done;
            }
            cur+=aligned;left-=aligned;
        }
        if(left)break;
    }
done:
    close(fd);return result;
}
