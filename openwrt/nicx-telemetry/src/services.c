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
            if(*v<'0'||*v>'9')return false;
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
