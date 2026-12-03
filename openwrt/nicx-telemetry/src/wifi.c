#define _GNU_SOURCE
#include "wifi.h"
#include "clock.h"
#include "routing.h"
#include <errno.h>
#include <fcntl.h>
#include <linux/genetlink.h>
#include <linux/nl80211.h>
#include <net/if.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/random.h>
#include <sys/syscall.h>
#include <linux/fs.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef NV_HOST_CRYPTO
#include <openssl/evp.h>
#else
#include <mbedtls/sha256.h>
#endif
static void wipe(void *p,size_t n){volatile unsigned char *s=p;while(n--)*s++=0;}
static bool salt_ok(const char salt[65]){
    if(!salt||salt[64])return false;
    for(unsigned i=0;i<64;i++)if(!((salt[i]>='0'&&salt[i]<='9')||(salt[i]>='a'&&salt[i]<='f')))return false;
    return true;
}
bool nv_wifi_client_id(const char salt[65],const unsigned char mac[6],char id[33]){
    if(!id||!mac||!salt_ok(salt))return false;
    char text[146];unsigned char digest[32];
    int n=snprintf(text,sizeof text,"%s%02x:%02x:%02x:%02x:%02x:%02x%s",salt,mac[0],mac[1],mac[2],mac[3],mac[4],mac[5],salt);
    bool ok=n==145;
#ifdef NV_HOST_CRYPTO
    unsigned size=0;
    ok=ok&&EVP_Digest(text,145,digest,&size,EVP_sha256(),NULL)==1&&size==32;
#else
    ok=ok&&mbedtls_sha256((const unsigned char *)text,145,digest,0)==0;
#endif
    if(ok){static const char hex[]="0123456789abcdef";for(unsigned i=0;i<16;i++){id[2*i]=hex[digest[i]>>4];id[2*i+1]=hex[digest[i]&15];}id[32]=0;}
    wipe(text,sizeof text);wipe(digest,sizeof digest);return ok;
}
bool nv_wifi_reservation_id(const char salt[65],const char *node,char id[29]){
    if(!id||!salt_ok(salt)||!node||!node[0]||strnlen(node,256)>=256)return false;
    char text[400];unsigned char digest[32];
    int n=snprintf(text,sizeof text,"%s:reservation:%s:%s",salt,node,salt);
    bool ok=n>0&&(size_t)n<sizeof text;
#ifdef NV_HOST_CRYPTO
    unsigned size=0;
    ok=ok&&EVP_Digest(text,(size_t)n,digest,&size,EVP_sha256(),NULL)==1&&size==32;
#else
    ok=ok&&mbedtls_sha256((const unsigned char *)text,(size_t)n,digest,0)==0;
#endif
    if(ok){
        static const char hex[]="0123456789abcdef";memcpy(id,"reservation-",12);
        for(unsigned i=0;i<8;i++){id[12+i*2]=hex[digest[i]>>4];id[13+i*2]=hex[digest[i]&15];}
        id[28]=0;
    }
    wipe(text,sizeof text);wipe(digest,sizeof digest);return ok;
}
static bool private_file(const struct stat *s){return S_ISREG(s->st_mode)&&s->st_uid==geteuid()&&(s->st_mode&0777)==0600&&s->st_nlink==1&&s->st_size==65;}
bool nv_wifi_load_salt(const char *directory,char salt[65]){
    if(!salt)return false;
    wipe(salt,65);
    if(!directory)return false;
    int dir=open(directory,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(dir<0)return false;
    int fd=-1;struct stat parent,a,b,c;char buf[66];size_t used=0;bool ok=false;
    if(fstat(dir,&parent)||parent.st_uid!=geteuid()||(parent.st_mode&022))goto done;
    fd=openat(dir,"privacy-salt",O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0||fstat(fd,&a)||!private_file(&a))goto done;
    while(used<sizeof buf){ssize_t n=read(fd,buf+used,sizeof buf-used);if(n<0&&errno==EINTR)continue;if(n<0)goto done;if(!n)break;used+=(size_t)n;}
    if(used!=65||buf[64]!='\n'||fstat(fd,&b)||!private_file(&b)||fstatat(dir,"privacy-salt",&c,AT_SYMLINK_NOFOLLOW)||!private_file(&c))goto done;
    if(a.st_dev!=b.st_dev||a.st_ino!=b.st_ino||b.st_dev!=c.st_dev||b.st_ino!=c.st_ino||
       a.st_mtim.tv_sec!=b.st_mtim.tv_sec||a.st_mtim.tv_nsec!=b.st_mtim.tv_nsec||
       b.st_mtim.tv_sec!=c.st_mtim.tv_sec||b.st_mtim.tv_nsec!=c.st_mtim.tv_nsec||
       a.st_ctim.tv_sec!=b.st_ctim.tv_sec||a.st_ctim.tv_nsec!=b.st_ctim.tv_nsec||
       b.st_ctim.tv_sec!=c.st_ctim.tv_sec||b.st_ctim.tv_nsec!=c.st_ctim.tv_nsec)goto done;
    buf[64]=0;
    if(salt_ok(buf)){memcpy(salt,buf,65);ok=true;}
done:
    wipe(buf,sizeof buf);if(fd>=0)close(fd);close(dir);return ok;
}
bool nv_wifi_provision_salt(const char *directory){
    if(!directory||directory[0]!='/')return false;
    int dir=open(directory,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(dir<0)return false;
    struct stat st;
    bool ok=false;char existing[65]={0},secret[65]={0},name[64]={0};
    unsigned char random[48]={0};int fd=-1;
    if(fstat(dir,&st)||st.st_uid!=geteuid()||(st.st_mode&022))goto done;
    if(!fstatat(dir,"privacy-salt",&st,AT_SYMLINK_NOFOLLOW)){
        ok=nv_wifi_load_salt(directory,existing);goto done;
    }
    if(errno!=ENOENT)goto done;
    size_t used=0;
    while(used<sizeof random){
        ssize_t n=getrandom(random+used,sizeof random-used,GRND_NONBLOCK);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)goto done;
        used+=(size_t)n;
    }
    static const char hex[]="0123456789abcdef";
    for(unsigned i=0;i<32;i++){secret[2*i]=hex[random[i]>>4];secret[2*i+1]=hex[random[i]&15];}
    secret[64]='\n';
    memcpy(name,".salt-",6);
    for(unsigned i=0;i<16;i++){name[6+2*i]=hex[random[32+i]>>4];name[7+2*i]=hex[random[32+i]&15];}
    fd=openat(dir,name,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(fd<0){name[0]=0;goto done;}
    used=0;
    while(used<sizeof secret){
        ssize_t n=write(fd,secret+used,sizeof secret-used);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)goto done;
        used+=(size_t)n;
    }
    if(fchmod(fd,0600)||fsync(fd))goto done;
    if(close(fd)){fd=-1;goto done;}fd=-1;
    if(syscall(SYS_renameat2,dir,name,dir,"privacy-salt",RENAME_NOREPLACE)){
        if(errno==EEXIST)ok=nv_wifi_load_salt(directory,existing);
        goto done;
    }
    name[0]=0;
    ok=!fsync(dir)&&nv_wifi_load_salt(directory,existing);
done:
    if(fd>=0)close(fd);
    if(name[0])(void)unlinkat(dir,name,0);
    wipe(random,sizeof random);wipe(secret,sizeof secret);wipe(existing,sizeof existing);
    close(dir);return ok;
}
/* Bounded and alignment-safe native-endian netlink decoding. */
struct attr {const unsigned char *p;size_t n;};
static bool attrs(const void *data,size_t len,struct attr *out,size_t count,unsigned pad){
    if(!data||len>32768)return false;
    const unsigned char *p=data;memset(out,0,count*sizeof *out);
    while(len){
        struct nlattr h;if(len<sizeof h)return false;memcpy(&h,p,sizeof h);
        size_t n=h.nla_len,step=(n+3u)&~(size_t)3u;unsigned t=(unsigned)(h.nla_type&NLA_TYPE_MASK);
        if(n<sizeof h||step>len)return false;
        if(t&&t!=pad&&t<count){if(out[t].p)return false;out[t]=(struct attr){p+sizeof h,n-sizeof h};}
        p+=step;len-=step;
    }
    return true;
}
static bool uint_attr(struct attr a,size_t n,uint64_t *v){
    if(!a.p||a.n!=n)return false;
    switch(n){case 1:*v=*a.p;return true;case 2:{uint16_t x;memcpy(&x,a.p,2);*v=x;return true;}case 4:{uint32_t x;memcpy(&x,a.p,4);*v=x;return true;}case 8:memcpy(v,a.p,8);return true;default:return false;}
}
static bool opt(struct attr a,size_t n,struct nv_value *v){
    if(!a.p)return true;
    if(!uint_attr(a,n,&v->value))return false;
    v->present=true;return true;
}
static bool signed_attr(struct attr a,bool *present,int *v){
    if(!a.p)return true;
    if(a.n!=1)return false;
    int8_t s;memcpy(&s,a.p,1);
    if(s>0||s< -127)return true;
    *present=true;*v=s;return true;
}
static bool rate(struct attr raw,struct nv_value *value,char phy[48]){
    if(!raw.p)return true;
    struct attr a[NL80211_RATE_INFO_MAX+1];if(!attrs(raw.p,raw.n,a,sizeof a/sizeof a[0],0))return false;
    struct nv_value short_rate={0},long_rate={0};
    if(!opt(a[NL80211_RATE_INFO_BITRATE],2,&short_rate)||!opt(a[NL80211_RATE_INFO_BITRATE32],4,&long_rate))return false;
    *value=long_rate.present?long_rate:short_rate;
    if(value->value>1000000)value->present=false;
    static const unsigned mcs[]={NL80211_RATE_INFO_MCS,NL80211_RATE_INFO_VHT_MCS,NL80211_RATE_INFO_HE_MCS,NL80211_RATE_INFO_EHT_MCS};
    static const unsigned nss[]={0,NL80211_RATE_INFO_VHT_NSS,NL80211_RATE_INFO_HE_NSS,NL80211_RATE_INFO_EHT_NSS};
    static const unsigned gi[]={0,0,NL80211_RATE_INFO_HE_GI,NL80211_RATE_INFO_EHT_GI};
    static const char *const mode[]={"HT","VHT","HE","EHT"};
    unsigned found=0,kind=0;
    for(unsigned i=0;i<4;i++)if(a[mcs[i]].p){found++;kind=i;}
    if(found!=1)return true;
    uint64_t m=0,ns=0,g=0;
    if(!uint_attr(a[mcs[kind]],1,&m)||m>76)return false;
    if(nss[kind]&&a[nss[kind]].p&&(!uint_attr(a[nss[kind]],1,&ns)||ns<1||ns>16))return false;
    if(gi[kind]&&a[gi[kind]].p&&(!uint_attr(a[gi[kind]],1,&g)||g>2))return false;
    static const unsigned widths[]={NL80211_RATE_INFO_5_MHZ_WIDTH,NL80211_RATE_INFO_10_MHZ_WIDTH,NL80211_RATE_INFO_40_MHZ_WIDTH,NL80211_RATE_INFO_80_MHZ_WIDTH,NL80211_RATE_INFO_80P80_MHZ_WIDTH,NL80211_RATE_INFO_160_MHZ_WIDTH,NL80211_RATE_INFO_320_MHZ_WIDTH};
    static const char *const labels[]={"5","10","40","80","80+80","160","320"};
    const char *width="20";unsigned count=0;
    for(unsigned i=0;i<sizeof widths/sizeof widths[0];i++)if(a[widths[i]].p){if(a[widths[i]].n)return false;count++;width=labels[i];}
    if(count>1)return true;
    char nss_text[12]="",gi_text[12]="";
    if(ns)snprintf(nss_text,sizeof nss_text,"/NSS%u",(unsigned)ns);
    if(gi[kind]&&a[gi[kind]].p)snprintf(gi_text,sizeof gi_text,"/GI%u",(unsigned)g);
    else if(kind<2&&a[NL80211_RATE_INFO_SHORT_GI].p){if(a[NL80211_RATE_INFO_SHORT_GI].n)return false;memcpy(gi_text,"/short-GI",10);}
    char width_text[12]="";
    if(!a[NL80211_RATE_INFO_HE_RU_ALLOC].p&&!a[NL80211_RATE_INFO_EHT_RU_ALLOC].p)snprintf(width_text,sizeof width_text,"/%sMHz",width);
    int n=snprintf(phy,48,"%s/MCS%u%s%s%s",mode[kind],(unsigned)m,nss_text,width_text,gi_text);
    return n>0&&n<48;
}
bool nv_wifi_parse_station(const void *data,size_t len,uint32_t index,const char salt[65],struct nv_wifi_station *out,unsigned char mac[6]){
    if(!out||!mac)return false;
    struct attr a[NL80211_ATTR_MAX+1];uint64_t idx;
    if(!attrs(data,len,a,sizeof a/sizeof a[0],NL80211_ATTR_PAD)||!uint_attr(a[NL80211_ATTR_IFINDEX],4,&idx)||idx!=index||
       !a[NL80211_ATTR_MAC].p||a[NL80211_ATTR_MAC].n!=6||!a[NL80211_ATTR_STA_INFO].p)return false;
    struct attr s[NL80211_STA_INFO_MAX+1];
    if(!attrs(a[NL80211_ATTR_STA_INFO].p,a[NL80211_ATTR_STA_INFO].n,s,sizeof s/sizeof s[0],NL80211_STA_INFO_PAD))return false;
    struct nv_wifi_station row={0};memcpy(mac,a[NL80211_ATTR_MAC].p,6);
    if(salt_ok(salt)&&!nv_wifi_client_id(salt,mac,row.id))return false;
    static const unsigned narrow[]={NL80211_STA_INFO_RX_BYTES,NL80211_STA_INFO_TX_BYTES,NL80211_STA_INFO_TX_RETRIES,NL80211_STA_INFO_TX_FAILED};
    static const unsigned wide[]={NL80211_STA_INFO_RX_BYTES64,NL80211_STA_INFO_TX_BYTES64};
    for(unsigned i=0;i<NV_WIFI_COUNTERS;i++){
        if(!opt(s[narrow[i]],4,&row.counter[i]))return false;
        if(i<2&&s[wide[i]].p){row.counter[i].present=false;if(!opt(s[wide[i]],8,&row.counter[i]))return false;row.wide|=1u<<i;}
    }
    if(!opt(s[NL80211_STA_INFO_CONNECTED_TIME],4,&row.connected)||
       !signed_attr(s[NL80211_STA_INFO_SIGNAL],&row.signal_present,&row.signal)||
       !rate(s[NL80211_STA_INFO_RX_BITRATE],&row.rate[0],row.phy[0])||
       !rate(s[NL80211_STA_INFO_TX_BITRATE],&row.rate[1],row.phy[1]))return false;
    *out=row;return true;
}
struct socket_state {int fd;uint32_t seq;uint64_t start;};
typedef bool (*visit_fn)(const void *,size_t,void *);
static bool query(struct socket_state *s,uint16_t family,uint8_t cmd,uint8_t response,bool dump,unsigned type,const void *value,size_t len,visit_fn visit,void *arg){
    unsigned char req[128]={0};struct nlmsghdr h={.nlmsg_type=family,.nlmsg_flags=(uint16_t)(NLM_F_REQUEST|(dump?NLM_F_DUMP:0)),.nlmsg_seq=++s->seq};
    struct genlmsghdr g={.cmd=cmd,.version=1};size_t used=sizeof h+sizeof g;
    if(type){if(len>sizeof req-used-sizeof(struct nlattr)-3)return false;struct nlattr a={.nla_type=(uint16_t)type,.nla_len=(uint16_t)(sizeof a+len)};memcpy(req+used,&a,sizeof a);memcpy(req+used+sizeof a,value,len);used+=(sizeof a+len+3)&~(size_t)3;}
    h.nlmsg_len=(uint32_t)used;memcpy(req,&h,sizeof h);memcpy(req+sizeof h,&g,sizeof g);
    struct sockaddr_nl kernel={.nl_family=AF_NETLINK};
    if(sendto(s->fd,req,used,0,(struct sockaddr *)&kernel,sizeof kernel)!=(ssize_t)used)return false;
    unsigned messages=0;size_t total=0;
    for(unsigned packets=0;packets<128;packets++){
        uint64_t now;if(!nv_boot_ms(&now)||now<s->start||now-s->start>=3500)return false;
        struct pollfd p={.fd=s->fd,.events=POLLIN};int rc=poll(&p,1,(int)(3500-(now-s->start)));
        if(rc<0&&errno==EINTR)continue;
        if(rc<=0||!(p.revents&POLLIN))return false;
        unsigned char buffer[32768];struct sockaddr_nl from={0};struct iovec iov={buffer,sizeof buffer};
        struct msghdr msg={.msg_name=&from,.msg_namelen=sizeof from,.msg_iov=&iov,.msg_iovlen=1};
        ssize_t n=recvmsg(s->fd,&msg,0);
        if(n<=0||from.nl_family!=AF_NETLINK||from.nl_pid||msg.msg_flags&MSG_TRUNC||(size_t)n>262144-total)return false;
        total+=(size_t)n;size_t left=(size_t)n;const unsigned char *cur=buffer;
        while(left){
            if(left<sizeof h)return false;
            memcpy(&h,cur,sizeof h);size_t size=h.nlmsg_len,step=(size+3u)&~(size_t)3u;
            if(size<sizeof h||step>left||h.nlmsg_seq!=s->seq||h.nlmsg_flags&NLM_F_DUMP_INTR||++messages>512)return false;
            if(h.nlmsg_type==NLMSG_DONE){int err=0;if(size>=sizeof h+sizeof err)memcpy(&err,cur+sizeof h,sizeof err);return dump&&!err&&step==left;}
            if(h.nlmsg_type!=family||size<sizeof h+sizeof g)return false;
            memcpy(&g,cur+sizeof h,sizeof g);
            if(g.cmd!=response||!visit(cur+sizeof h+sizeof g,size-sizeof h-sizeof g,arg))return false;
            if(!dump)return step==left;
            cur+=step;left-=step;
        }
    }
    return false;
}
static bool family_row(const void *p,size_t len,void *arg){
    struct attr a[CTRL_ATTR_MAX+1];uint64_t v;
    if(!attrs(p,len,a,sizeof a/sizeof a[0],0)||!uint_attr(a[CTRL_ATTR_FAMILY_ID],2,&v)||v<NLMSG_MIN_TYPE)return false;
    *(uint16_t *)arg=(uint16_t)v;return true;
}
static uint32_t channel_width(uint64_t w){
    switch(w){case NL80211_CHAN_WIDTH_20_NOHT:case NL80211_CHAN_WIDTH_20:return 20;case NL80211_CHAN_WIDTH_40:return 40;case NL80211_CHAN_WIDTH_80:case NL80211_CHAN_WIDTH_80P80:return 80;case NL80211_CHAN_WIDTH_160:return 160;case NL80211_CHAN_WIDTH_320:return 320;case NL80211_CHAN_WIDTH_5:return 5;case NL80211_CHAN_WIDTH_10:return 10;default:return 0;}
}
bool nv_wifi_parse_interface(const void *p,size_t len,struct nv_wifi *w){
    if(!w)return false;
    struct attr a[NL80211_ATTR_MAX+1];uint64_t idx,freq=0,width=0;
    if(!attrs(p,len,a,sizeof a/sizeof a[0],NL80211_ATTR_PAD))return false;
    if(!a[NL80211_ATTR_IFINDEX].p&&!a[NL80211_ATTR_IFNAME].p){
        uint64_t type;return uint_attr(a[NL80211_ATTR_IFTYPE],4,&type)&&type==NL80211_IFTYPE_P2P_DEVICE;
    }
    if(!uint_attr(a[NL80211_ATTR_IFINDEX],4,&idx)||!idx||
       !a[NL80211_ATTR_IFNAME].p||a[NL80211_ATTR_IFNAME].n<2||a[NL80211_ATTR_IFNAME].n>16)return false;
    struct attr name=a[NL80211_ATTR_IFNAME];if(name.p[name.n-1]||memchr(name.p,0,name.n-1))return false;
    if(!nv_route_name((const char *)name.p,name.n)){w->interfaces_complete=false;return true;}
    for(unsigned i=0;i<w->radios;i++)if(w->radio[i].index==idx||!strcmp(w->radio[i].name,(const char *)name.p))return false;
    if(w->radios==NV_WIFI_RADIOS){w->interfaces_complete=false;return true;}
    if(a[NL80211_ATTR_WIPHY_FREQ].p&&!uint_attr(a[NL80211_ATTR_WIPHY_FREQ],4,&freq))return false;
    if(a[NL80211_ATTR_CHANNEL_WIDTH].p&&!uint_attr(a[NL80211_ATTR_CHANNEL_WIDTH],4,&width))return false;
    struct nv_wifi_radio *r=&w->radio[w->radios++];memcpy(r->name,name.p,name.n);r->index=(uint32_t)idx;
    r->frequency=(uint32_t)freq;r->width=a[NL80211_ATTR_CHANNEL_WIDTH].p?channel_width(width):0;return true;
}
static bool interface_row(const void *p,size_t len,void *arg){return nv_wifi_parse_interface(p,len,arg);}
bool nv_wifi_parse_country(const void *p,size_t len,char country[3]){
    if(!country)return false;
    struct attr a[NL80211_ATTR_MAX+1];if(!attrs(p,len,a,sizeof a/sizeof a[0],NL80211_ATTR_PAD))return false;
    struct attr c=a[NL80211_ATTR_REG_ALPHA2];if(c.p&&c.n==3&&!c.p[2]&&c.p[0]>='A'&&c.p[0]<='Z'&&c.p[1]>='A'&&c.p[1]<='Z')memcpy(country,c.p,2);return true;
}
static bool reg_row(const void *p,size_t len,void *arg){return nv_wifi_parse_country(p,len,arg);}
struct station_context {struct nv_wifi *w;struct nv_wifi_radio *r;const char *salt;unsigned char seen[256][6];};
static bool station_row(const void *p,size_t len,void *arg){
    struct station_context *c=arg;struct nv_wifi_station s;unsigned char mac[6];
    if(c->r->stations>=256||!nv_wifi_parse_station(p,len,c->r->index,c->salt,&s,mac))return false;
    for(unsigned i=0;i<c->r->stations;i++)if(!memcmp(c->seen[i],mac,6))return false;
    memcpy(c->seen[c->r->stations++],mac,6);wipe(mac,sizeof mac);
    if(s.signal_present){c->r->signal_samples++;c->r->signal_sum+=s.signal;}
    if(s.id[0]&&c->w->clients<NV_WIFI_CLIENTS){c->w->station[c->w->clients++]=s;c->r->clients++;}
    return true;
}
static bool survey_row(const void *p,size_t len,void *arg){
    struct nv_wifi_radio *r=arg;struct attr a[NL80211_ATTR_MAX+1];uint64_t idx,freq;
    if(!attrs(p,len,a,sizeof a/sizeof a[0],NL80211_ATTR_PAD)||!uint_attr(a[NL80211_ATTR_IFINDEX],4,&idx)||idx!=r->index||!a[NL80211_ATTR_SURVEY_INFO].p)return false;
    struct attr s[NL80211_SURVEY_INFO_MAX+1];if(!attrs(a[NL80211_ATTR_SURVEY_INFO].p,a[NL80211_ATTR_SURVEY_INFO].n,s,sizeof s/sizeof s[0],NL80211_SURVEY_INFO_PAD))return false;
    if(!s[NL80211_SURVEY_INFO_IN_USE].p)return true;
    if(s[NL80211_SURVEY_INFO_IN_USE].n||r->survey_frequency||!uint_attr(s[NL80211_SURVEY_INFO_FREQUENCY],4,&freq)||!freq)return false;
    r->survey_frequency=(uint32_t)freq;
    return opt(s[NL80211_SURVEY_INFO_TIME],8,&r->active)&&opt(s[NL80211_SURVEY_INFO_TIME_BUSY],8,&r->busy)&&signed_attr(s[NL80211_SURVEY_INFO_NOISE],&r->noise_present,&r->noise);
}
static bool fresh_socket(struct socket_state *s){
    if(s->fd>=0)close(s->fd);
    s->fd=socket(AF_NETLINK,SOCK_RAW|SOCK_NONBLOCK|SOCK_CLOEXEC,NETLINK_GENERIC);
    struct sockaddr_nl local={.nl_family=AF_NETLINK};
    return s->fd>=0&&!bind(s->fd,(struct sockaddr *)&local,sizeof local);
}
static bool same_interface(const struct nv_wifi_radio *r){char name[IF_NAMESIZE];return if_indextoname(r->index,name)&&!strcmp(name,r->name);}
bool nv_wifi_survey_matches(const struct nv_wifi_radio *r){return r&&r->frequency&&r->survey_frequency==r->frequency;}
bool nv_capture_wifi(const char *directory,struct nv_wifi *out){
    if(!out)return false;
    memset(out,0,sizeof *out);struct socket_state s={.fd=socket(AF_NETLINK,SOCK_RAW|SOCK_NONBLOCK|SOCK_CLOEXEC,NETLINK_GENERIC)};
    if(s.fd<0)return nv_boot_ms(&out->source_ms);
    struct sockaddr_nl local={.nl_family=AF_NETLINK};uint16_t family=0;
    char salt[65]={0};(void)nv_wifi_load_salt(directory,salt);
    if(bind(s.fd,(struct sockaddr *)&local,sizeof local)||!nv_boot_ms(&s.start)||
       !query(&s,GENL_ID_CTRL,CTRL_CMD_GETFAMILY,CTRL_CMD_NEWFAMILY,false,CTRL_ATTR_FAMILY_NAME,"nl80211",8,family_row,&family))goto done;
    out->interfaces_complete=true;
    if(!query(&s,family,NL80211_CMD_GET_INTERFACE,NL80211_CMD_NEW_INTERFACE,true,0,NULL,0,interface_row,out)){
        memset(out,0,sizeof *out);goto done;
    }
    out->available=true;
    (void)query(&s,family,NL80211_CMD_GET_REG,NL80211_CMD_GET_REG,false,0,NULL,0,reg_row,out->country);
    for(unsigned i=0;i<out->radios;i++){
        struct nv_wifi_radio *r=&out->radio[i];r->first=out->clients;
        struct station_context c={.w=out,.r=r,.salt=salt};
        if(fresh_socket(&s)&&same_interface(r)&&query(&s,family,NL80211_CMD_GET_STATION,NL80211_CMD_NEW_STATION,true,NL80211_ATTR_IFINDEX,&r->index,4,station_row,&c)&&same_interface(r)&&nv_boot_ms(&r->station_ms))r->stations_available=true;
        else{for(unsigned j=r->first;j<out->clients;j++)wipe(&out->station[j],sizeof out->station[j]);out->clients=r->first;r->clients=r->stations=r->signal_samples=0;r->signal_sum=0;}
        wipe(&c,sizeof c);
        if(!fresh_socket(&s)||!same_interface(r)||!query(&s,family,NL80211_CMD_GET_SURVEY,NL80211_CMD_NEW_SURVEY_RESULTS,true,NL80211_ATTR_IFINDEX,&r->index,4,survey_row,r)||
           !same_interface(r)||!nv_wifi_survey_matches(r)||!nv_boot_ms(&r->survey_ms)){
            r->survey_frequency=0;r->active.present=r->busy.present=r->noise_present=false;
        }
    }
done:
    wipe(salt,sizeof salt);if(s.fd>=0)close(s.fd);return nv_boot_ms(&out->source_ms);
}
