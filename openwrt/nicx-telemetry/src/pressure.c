#define _GNU_SOURCE
#include "pressure.h"
#include "readers.h"
#include "clock.h"
#include <dirent.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

const char *const nv_vm_names[NV_VM_COUNT]={
    "pgmajfault","pgfault","pswpin","pswpout","oom_kill","pgscan_kswapd","pgsteal_kswapd",
    "pgscan_direct","pgsteal_direct","pgscan_proactive","pgsteal_proactive","compact_stall",
    "compact_fail","compact_success","workingset_refault_anon","workingset_refault_file",
    "allocstall_dma","allocstall_dma32","allocstall_normal","allocstall_movable",
    "allocstall_highmem","allocstall_device"};
const char *const nv_psi_resource[NV_PSI_COUNT]={"cpu","memory","memory","io","io"};
const char *const nv_psi_scope[NV_PSI_COUNT]={"some","some","full","some","full"};
struct slice {const char *p;size_t n;};
static bool ws(char c){return c==' '||c=='\t'||c=='\r'||c=='\n';}
static struct slice take(struct slice *s,bool lines){
    size_t n=0;
    if(!lines)while(s->n&&ws(*s->p)){s->p++;s->n--;}
    while(n<s->n&&(lines?s->p[n]!='\n':!ws(s->p[n])))n++;
    struct slice r={s->p,n};
    size_t used=n+(lines&&n<s->n?1u:0u);
    s->p+=used;s->n-=used;return r;
}
static bool eq(struct slice s,const char *v){return strlen(v)==s.n&&!memcmp(s.p,v,s.n);}
static bool input(const char *s,size_t n,size_t max){return s&&n&&n<=max&&!memchr(s,0,n);}
static struct nv_value decimal(struct slice s,uint64_t max){
    struct nv_value v={0};
    v.present=nv_decimal_u64(s.p,s.n,&v.value)&&v.value<=max;
    if(!v.present)v.value=0;
    return v;
}
static bool fields(const char *text,size_t len,const char *const *keys,size_t count,bool kb,struct nv_value *out){
    if(!input(text,len,NV_PROC_SCRATCH_MAX)||count>32)return false;
    struct nv_value tmp[32]={0};uint32_t seen=0;
    struct slice s={text,len};
    while(s.n){
        struct slice line=take(&s,true),key=take(&line,false);
        for(size_t i=0;i<count;i++)if(eq(key,keys[i])){
            uint32_t bit=UINT32_C(1)<<i;
            struct nv_value v=decimal(take(&line,false),NV_JSON_INT_MAX);
            if(kb&&!eq(take(&line,false),"kB"))v.present=false;
            if(take(&line,false).n)v.present=false;
            if(seen&bit)v.present=false;
            seen|=bit;tmp[i]=v;break;
        }
    }
    memcpy(out,tmp,count*sizeof *out);return true;
}
bool nv_pressure_vm(const char *text,size_t len,struct nv_pressure *out){
    return out&&fields(text,len,nv_vm_names,NV_VM_COUNT,false,out->vm);
}
bool nv_pressure_mem(const char *text,size_t len,struct nv_pressure *out){
    static const char *const keys[]={"Slab:","SReclaimable:","SUnreclaim:","SwapTotal:","SwapFree:"};
    return out&&fields(text,len,keys,NV_PRESSURE_GAUGES,true,out->gauge);
}
static bool percent(struct slice s,double *out){
    if(!s.n||s.n>24)return false;
    double value=0,scale=1;bool dot=false,digit=false;
    for(size_t i=0;i<s.n;i++){
        char c=s.p[i];
        if(c=='.'&&!dot&&digit&&i+1<s.n){dot=true;continue;}
        if(c<'0'||c>'9')return false;
        digit=true;
        if(dot){scale*=0.1;value+=(double)(c-'0')*scale;}
        else value=value*10+(double)(c-'0');
        if(value>100)return false;
    }
    *out=value;return digit;
}
bool nv_pressure_psi(unsigned resource,const char *text,size_t len,struct nv_pressure *out){
    if(!out||resource>2||!input(text,len,4096))return false;
    unsigned first=resource==0?0:resource==1?1:3, count=resource==0?1:2;
    struct nv_psi rows[2]={0};bool seen[2]={0};
    struct slice s={text,len};
    while(s.n){
        struct slice l=take(&s,true),scope=take(&l,false);
        unsigned i=eq(scope,"some")?0u:eq(scope,"full")?1u:2u;
        if(i>=count)continue;
        if(seen[i]){rows[i]=(struct nv_psi){0};continue;}
        seen[i]=true;unsigned keys=0;
        while(l.n){
            struct slice t=take(&l,false);const char *equal=memchr(t.p,'=',t.n);
            if(!equal)continue;
            size_t n=(size_t)(equal-t.p);
            struct slice k={t.p,n},v={equal+1,t.n-n-1};
            unsigned f=eq(k,"avg10")?0u:eq(k,"avg60")?1u:eq(k,"avg300")?2u:eq(k,"total")?3u:4u;
            if(f==4)continue;
            unsigned bit=1u<<f;
            if(f==3){rows[i].total=decimal(v,NV_JSON_INT_MAX);if(keys&bit)rows[i].total.present=false;}
            else rows[i].avg_present[f]=!(keys&bit)&&percent(v,&rows[i].avg[f]);
            keys|=bit;
        }
    }
    memcpy(out->psi+first,rows,count*sizeof rows[0]);return true;
}
static bool zname(const char *name){
    if(!name||strncmp(name,"zram",4))return false;
    size_t n=strnlen(name,11);
    if(n<5||n>10)return false;
    for(size_t i=4;i<n;i++)if(name[i]<'0'||name[i]>'9')return false;
    return true;
}
bool nv_pressure_zram(const char *name,const char *mm,size_t mm_len,const char *io,size_t io_len,struct nv_pressure *out){
    if(!out||out->zram_count>=NV_ZRAM_MAX||!zname(name)||!input(mm,mm_len,1024))return false;
    for(size_t i=0;i<out->zram_count;i++)if(!strcmp(out->zram[i].name,name))return false;
    struct nv_zram z={0};memcpy(z.name,name,strlen(name)+1);
    struct slice s={mm,mm_len};
    for(unsigned i=0;i<9;i++)z.field[i]=decimal(take(&s,false),NV_JSON_INT_MAX);
    for(unsigned i=0;i<3;i++)if(!z.field[i].present)return false;
    if(input(io,io_len,1024)){
        s=(struct slice){io,io_len};
        for(unsigned i=9;i<13;i++)z.field[i]=decimal(take(&s,false),NV_JSON_INT_MAX);
    }
    out->zram[out->zram_count++]=z;return true;
}
static bool hex32(struct slice s,uint32_t *out){
    if(!s.n||s.n>8)return false;
    uint32_t v=0;
    for(size_t i=0;i<s.n;i++){
        char c=s.p[i];unsigned d;
        if(c>='0'&&c<='9')d=(unsigned)(c-'0');
        else if(c>='a'&&c<='f')d=(unsigned)(c-'a')+10;
        else if(c>='A'&&c<='F')d=(unsigned)(c-'A')+10;
        else return false;
        v=v*16+d;
    }
    *out=v;return true;
}
const struct nv_softnet_row *nv_pressure_find(const struct nv_pressure *p,uint32_t cpu){
    if(p)for(size_t i=0;i<p->core_count;i++)if(p->core[i].cpu==cpu)return &p->core[i];
    return NULL;
}
bool nv_pressure_softnet(const char *text,size_t len,struct nv_pressure *out){
    if(!out||!input(text,len,NV_PROC_SCRATCH_MAX))return false;
    struct nv_softnet_row rows[NV_SOFTNET_MAX]={0};
    unsigned char seen[512]={0};size_t count=0;uint32_t invalid=0,omitted=0;
    struct slice s={text,len};
    while(s.n){
        struct slice l=take(&s,true);uint32_t v[15];bool ok=true;
        for(unsigned i=0;i<15;i++)if(!hex32(take(&l,false),&v[i])){ok=false;break;}
        if(!ok||take(&l,false).n||v[12]>4095){invalid++;continue;}
        unsigned id=v[12],bit=1u<<(id%8);
        if(seen[id/8]&bit){invalid++;continue;}
        seen[id/8]|=(unsigned char)bit;
        if(count==NV_SOFTNET_MAX){omitted++;continue;}
        struct nv_softnet_row *r=&rows[count++];
        r->cpu=id;
        const unsigned fields[]={0,1,2,9,10};
        for(unsigned i=0;i<5;i++)r->counter[i]=(struct nv_value){true,v[fields[i]]};
        r->gauge[0]=v[11];r->gauge[1]=v[13];r->gauge[2]=v[14];
    }
    memcpy(out->core,rows,sizeof rows);out->core_count=count;
    out->invalid_rows=invalid;out->omitted_rows=omitted;out->softnet_read=true;return true;
}
bool nv_pressure_softirq(const char *text,size_t len,struct nv_pressure *out){
    if(!out||out->core_count>NV_SOFTNET_MAX||!input(text,len,NV_PROC_SCRATCH_MAX))return false;
    struct slice s={text,len},l=take(&s,true),t;
    uint32_t ids[64];size_t count=0;
    while((t=take(&l,false)).n){
        if(count==64||t.n<4||memcmp(t.p,"CPU",3))return false;
        struct nv_value id=decimal((struct slice){t.p+3,t.n-3},4095);
        if(!id.present)return false;
        for(size_t i=0;i<count;i++)if(ids[i]==id.value)return false;
        ids[count++]=(uint32_t)id.value;
    }
    if(!count)return false;
    struct nv_value values[2][NV_SOFTNET_MAX]={0};bool seen[2]={0};
    while(s.n){
        l=take(&s,true);t=take(&l,false);
        unsigned k=eq(t,"NET_RX:")?0u:eq(t,"NET_TX:")?1u:2u;
        if(k==2)continue;
        if(seen[k])return false;
        seen[k]=true;
        for(size_t i=0;i<count;i++){
            t=take(&l,false);
            if(!t.n)return false;
            struct nv_value v=decimal(t,UINT32_MAX);
            for(size_t j=0;j<out->core_count;j++)if(out->core[j].cpu==ids[i])values[k][j]=v;
        }
        if(take(&l,false).n)return false;
    }
    for(size_t i=0;i<out->core_count;i++)for(unsigned j=0;j<2;j++)out->core[i].counter[5+j]=values[j][i];
    return true;
}
struct nv_value nv_pressure_delta(struct nv_value old,struct nv_value now,bool wrap32){
    if(!old.present||!now.present)return (struct nv_value){0};
    if(wrap32&&(old.value>UINT32_MAX||now.value>UINT32_MAX))return (struct nv_value){0};
    if(now.value>=old.value)return (struct nv_value){true,now.value-old.value};
    if(wrap32&&old.value>=UINT64_C(4026531840)&&now.value<=UINT64_C(268435455))
        return (struct nv_value){true,UINT64_C(4294967296)-old.value+now.value};
    return (struct nv_value){0};
}
static void read_zram(int block,struct nv_pressure *p){
    if(block<0)return;
    int fd=openat(block,".",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    if(fd<0)return;
    DIR *d=fdopendir(fd);if(!d){close(fd);return;}
    // Bounded scan, deterministic lexicographically smallest names.
    char names[NV_ZRAM_MAX][11]={{0}};size_t count=0;
    struct dirent *e;unsigned scanned=0;
    while(scanned++<256&&(e=readdir(d))){
        if(!zname(e->d_name))continue;
        size_t i=0;while(i<count&&strcmp(names[i],e->d_name)<0)i++;
        if(i>=NV_ZRAM_MAX||(i<count&&!strcmp(names[i],e->d_name)))continue;
        if(count<NV_ZRAM_MAX)count++;
        for(size_t j=count-1;j>i;j--)memcpy(names[j],names[j-1],11);
        memset(names[i],0,11);memcpy(names[i],e->d_name,strlen(e->d_name)+1);
    }
    closedir(d);
    for(size_t i=0;i<count;i++){
        int z=openat(block,names[i],O_RDONLY|O_DIRECTORY|O_CLOEXEC);
        if(z<0)continue;
        char mm[1024],io[1024];size_t ml=0,il=0;
        if(nv_read_at(z,"mm_stat",mm,sizeof mm,&ml)){
            bool have=nv_read_at(z,"io_stat",io,sizeof io,&il);
            (void)nv_pressure_zram(names[i],mm,ml,have?io:NULL,have?il:0,p);
        }
        close(z);
    }
}
bool nv_capture_pressure(int proc,int psi,int net,int block,char *scratch,size_t cap,struct nv_pressure *out){
    if(!out||!scratch||!cap||cap>NV_PROC_SCRATCH_MAX)return false;
    struct nv_pressure p={0};size_t n;
    if(nv_read_at(proc,"vmstat",scratch,cap,&n))(void)nv_pressure_vm(scratch,n,&p);
    if(nv_read_at(proc,"meminfo",scratch,cap,&n))(void)nv_pressure_mem(scratch,n,&p);
    for(unsigned i=0;i<3;i++){
        const char *name=i==0?"cpu":i==1?"memory":"io";
        if(nv_read_at(psi,name,scratch,cap,&n))(void)nv_pressure_psi(i,scratch,n,&p);
    }
    read_zram(block,&p);
    if(nv_read_at(net,"softnet_stat",scratch,cap,&n))(void)nv_pressure_softnet(scratch,n,&p);
    if(p.softnet_read&&nv_read_at(proc,"softirqs",scratch,cap,&n))(void)nv_pressure_softirq(scratch,n,&p);
    if(!nv_boot_ms(&p.source_ms))return false;
    *out=p;return true;
}
