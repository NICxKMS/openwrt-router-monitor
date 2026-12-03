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
#include "clock.h"

static const char *const names[]={"dnsmasq","odhcpd","sysntpd","https-dns-proxy","adguardhome","hostapd","rpcd","network","uhttpd","firewall","adblock-fast"};
const char *nv_service_name(unsigned i){return i<NV_SERVICE_FLAGS?names[i]:NULL;}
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
