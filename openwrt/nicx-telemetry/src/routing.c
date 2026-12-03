#define _GNU_SOURCE
#include "routing.h"
#include "readers.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *const protocols[]={"other","static","dhcp","dhcpv6","pppoe","wireguard","wwan","qmi","mbim","ncm","3g","pptp","l2tp","6in4","6rd","dslite","none"};
const char *nv_route_protocol(unsigned i){return i<sizeof protocols/sizeof protocols[0]?protocols[i]:NULL;}
unsigned nv_route_protocol_code(const char *name){
    if(name)for(unsigned i=1;i<sizeof protocols/sizeof protocols[0];i++)if(!strcmp(name,protocols[i]))return i;
    return 0;
}
bool nv_route_name(const char *name,size_t cap){
    if(!name)return false;
    size_t n=strnlen(name,cap);
    if(!n||n==cap||!strcmp(name,".")||!strcmp(name,".."))return false;
    unsigned dots=0;
    for(size_t i=0;i<n;i++){
        char c=name[i];
        if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='_'||c=='-'||c=='.'))return false;
        if(c=='.'&&++dots>=3)return false;
    }
    return !strcasestr(name,"nxd_")&&!strcasestr(name,"nxe_")&&!strcasestr(name,"sb_secret_")&&!strstr(name,"eyJ");
}
static int compare(const struct nv_route_row *a,const struct nv_route_row *b){
    if(a->priority!=b->priority)return a->priority<b->priority?-1:1;
    return strcmp(a->name,b->name);
}
bool nv_route_insert(struct nv_routing *r,const struct nv_route_row *row){
    if(!r||!row||r->reported>NV_ROUTE_ROWS||r->total>=256||!nv_route_name(row->name,sizeof row->name)||!nv_route_protocol(row->protocol))return false;
    for(unsigned i=0;i<r->reported;i++)if(!strcmp(row->name,r->route[i].name))return false;
    unsigned pos=0;
    while(pos<r->reported&&compare(&r->route[pos],row)<0)pos++;
    r->total++;
    if(pos>=NV_ROUTE_ROWS)return true;
    if(r->reported<NV_ROUTE_ROWS)r->reported++;
    for(unsigned i=r->reported-1;i>pos;i--)r->route[i]=r->route[i-1];
    r->route[pos]=*row;return true;
}
static bool tokens(const char *s,const char *end,uint64_t out[16]){
    for(unsigned i=0;i<16;i++){
        while(s<end&&(*s==' '||*s=='\t'))s++;
        const char *start=s;
        while(s<end&&*s>='0'&&*s<='9')s++;
        if(!nv_decimal_u64(start,(size_t)(s-start),&out[i]))return false;
        if(s<end&&*s!=' '&&*s!='\t')return false;
    }
    while(s<end&&(*s==' '||*s=='\t'))s++;
    return s==end;
}
bool nv_link_errors_parse(const char *s,size_t n,struct nv_routing *out){
    if(!s||!n||n>NV_PROC_SCRATCH_MAX||memchr(s,0,n)||!out)return false;
    const char *end=s+n,*line=s;char seen[256][16];unsigned count=0,reported=0,total=0,lines=0;
    struct nv_link_error rows[NV_ROUTE_ROWS]={0};
    for(unsigned header=0;header<2;header++){
        const char *e=memchr(line,'\n',(size_t)(end-line));
        if(!e)return false;
        size_t len=(size_t)(e-line);
        if(header==0?(!memmem(line,len,"Receive",7)||!memmem(line,len,"Transmit",8)):(!memmem(line,len,"errs",4)||!memmem(line,len,"colls",5)))return false;
        line=e+1;
    }
    while(line<end){
        const char *e=memchr(line,'\n',(size_t)(end-line));
        if(!e||++lines>256)return false;
        while(line<e&&(*line==' '||*line=='\t'))line++;
        const char *colon=memchr(line,':',(size_t)(e-line));
        if(!colon||colon==line||colon-line>=16)return false;
        char name[16]={0};memcpy(name,line,(size_t)(colon-line));
        if(!nv_route_name(name,sizeof name)){line=e+1;continue;}
        for(unsigned i=0;i<count;i++)if(!strcmp(seen[i],name))return false;
        memcpy(seen[count++],name,sizeof name);
        uint64_t v[16];if(!tokens(colon+1,e,v))return false;
        if(strcmp(name,"lo")){
            total++;
            if(reported<NV_ROUTE_ROWS){
                static const unsigned indices[]={2,3,4,10,11,12,13,14};
                struct nv_link_error *r=&rows[reported++];memcpy(r->name,name,sizeof name);
                for(unsigned i=0;i<8;i++)r->counts[i]=v[indices[i]];
            }
        }
        line=e+1;
    }
    out->link_ok=true;out->link_total=total;out->link_reported=reported;memcpy(out->link,rows,sizeof rows);return true;
}
static bool scalar(int fd,const char *key,uint64_t *v){
    char s[64];size_t n;
    return nv_read_at(fd,key,s,sizeof s,&n)&&n>1&&s[n-1]=='\n'&&nv_decimal_u64(s,n-1,v);
}
static bool exists(int fd,const char *name){struct stat st;return !fstatat(fd,name,&st,AT_SYMLINK_NOFOLLOW);}
bool nv_capture_link_errors(int netfd,int sysfd,struct nv_routing *out){
    if(!out)return false;
    out->link_ok=false;out->link_reported=out->link_total=0;
    char text[NV_PROC_SCRATCH_MAX];size_t n;
    if(nv_read_at(netfd,"dev",text,sizeof text,&n)&&nv_link_errors_parse(text,n,out)){
        for(unsigned i=0;i<out->link_reported;i++){
            struct nv_link_error *r=&out->link[i];
            // sysfs interface entries are symlinks; no writes.
            int fd=openat(sysfd,r->name,O_RDONLY|O_DIRECTORY|O_CLOEXEC);
            if(fd<0)continue;
            uint64_t v;
            if(scalar(fd,"type",&v)&&v==1&&exists(fd,"device")&&!exists(fd,"phy80211")&&!exists(fd,"wireless")){
                r->ethernet=true;
                if(scalar(fd,"carrier",&v)&&v<=1){r->have_carrier=true;r->carrier=v==1;}
                if(r->carrier){
                    if(scalar(fd,"speed",&v)&&v&&v<=NV_JSON_INT_MAX){r->speed=v;r->have_speed=true;}
                    char duplex[16];size_t len;
                    if(nv_read_at(fd,"duplex",duplex,sizeof duplex,&len)&&len==5){
                        if(!memcmp(duplex,"full\n",5))r->duplex=1;
                        if(!memcmp(duplex,"half\n",5))r->duplex=2;
                    }
                }
            }
            close(fd);
        }
    }
    return nv_boot_ms(&out->link_ms);
}
