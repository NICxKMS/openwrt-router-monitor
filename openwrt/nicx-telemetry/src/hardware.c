#define _GNU_SOURCE
#include "hardware.h"
#include "clock.h"
#include "readers.h"
#include "routing.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

const char *const nv_ct_names[NV_CT_EVENTS]={"insert_failed","drop","early_drop","invalid","error","icmp_error","search_restart","clashres","chainlength"};
const char *const nv_softirq_names[NV_SOFTIRQ_TYPES]={"HI","TIMER","NET_TX","NET_RX","BLOCK","IRQ_POLL","TASKLET","SCHED","HRTIMER","RCU"};
static bool token(const char **p,const char *end,const char **s,size_t *n){
    while(*p<end&&(**p==' '||**p=='\t'))++*p;
    *s=*p;while(*p<end&&**p!=' '&&**p!='\t')++*p;
    *n=(size_t)(*p-*s);return *n!=0;
}
static bool digits(const char *s){if(!*s)return false;for(;*s;s++)if(*s<'0'||*s>'9')return false;return true;}
bool nv_irq_action(const char *s){
    if(!s||strnlen(s,129)>=129)return false;
    if(!strncmp(s,"ce",2))return digits(s+2);
    if(!strncmp(s,"DP_EXT_IRQ",10)){
        for(s+=10;*s;s++)if((*s<'0'||*s>'9')&&*s!='-'&&*s!='_')return false;
        return true;
    }
    const char *const prefixes[]={"ath11k","ppe","edma"};
    for(unsigned i=0;i<3;i++){
        size_t n=strlen(prefixes[i]);
        if(strncmp(s,prefixes[i],n))continue;
        for(s+=n;*s;s++)if(!((*s>='a'&&*s<='z')||(*s>='A'&&*s<='Z')||(*s>='0'&&*s<='9')||*s=='-'||*s=='_'))return false;
        return true;
    }
    return false;
}
static bool bounded(const char *s,size_t n){return s&&n&&n<=NV_PROC_SCRATCH_MAX&&!memchr(s,0,n);}
static bool cpu_header(const char *s,const char *end,uint32_t ids[64],unsigned *count){
    unsigned n=0;const char *p;
    size_t z;
    while(token(&s,end,&p,&z)){
        uint64_t id;
        if(n>=64||z<4||z>7||memcmp(p,"CPU",3)||!nv_decimal_u64(p+3,z-3,&id)||id>4095)return false;
        for(unsigned i=0;i<n;i++)if(ids[i]==id)return false;
        ids[n++]=(uint32_t)id;
    }
    *count=n;return n!=0;
}
bool nv_irq_parse(const char *s,size_t n,struct nv_irq_capture *out){
    if(!out||!bounded(s,n))return false;
    const char *end=s+n,*line=memchr(s,'\n',n);
    uint32_t ids[64];unsigned actual=0;
    if(!line||!cpu_header(s,line,ids,&actual))return false;
    struct nv_irq_capture v={.available=true,.cpus=actual<NV_IRQ_CPUS?actual:NV_IRQ_CPUS};
    memcpy(v.ids,ids,v.cpus*sizeof ids[0]);
    line++;
    unsigned lines=0;
    while(line<end){
        const char *e=memchr(line,'\n',(size_t)(end-line));if(!e||++lines>4096)return false;
        const char *p=line,*first;size_t z;uint64_t irq;
        line=e+1;
        if(!token(&p,e,&first,&z)||z<2||first[z-1]!=':'||!nv_decimal_u64(first,z-1,&irq))continue;
        const char *last=e;
        while(last>p&&(last[-1]==' '||last[-1]=='\t'))last--;
        const char *name=last;while(name>p&&name[-1]!=' '&&name[-1]!='\t')name--;
        size_t len=(size_t)(last-name);
        char action[129]={0};
        if(!len||len>=sizeof action)continue;
        memcpy(action,name,len);
        if(!nv_irq_action(action))continue;
        if(memchr(p,',',(size_t)(name-p))){v.omitted++;continue;}
        struct nv_irq_row row={0};
        if(irq>999999999){v.invalid++;continue;}
        row.irq=(uint32_t)irq;memcpy(row.action,action,len+1);
        bool ok=true;
        for(unsigned i=0;i<actual;i++){
            uint64_t value;const char *a;
            if(!token(&p,name,&a,&z)||!nv_decimal_u64(a,z,&value)){ok=false;break;}
            if(i<v.cpus)row.count[i]=value;
        }
        if(!ok){v.invalid++;continue;}
        for(unsigned i=0;i<v.count;i++)if(v.row[i].irq==row.irq){ok=false;break;}
        if(!ok){v.invalid++;continue;}
        if(v.count>=NV_IRQ_MAX){v.omitted++;continue;}
        v.row[v.count++]=row;
    }
    *out=v;return true;
}
static bool hex(const char *s,size_t n,uint64_t *v){
    if(!n||n>8)return false;
    uint64_t result=0;
    for(size_t i=0;i<n;i++){
        char c=s[i];unsigned d;
        if(c>='0'&&c<='9')d=(unsigned)(c-'0');
        else if(c>='a'&&c<='f')d=(unsigned)(c-'a')+10;
        else if(c>='A'&&c<='F')d=(unsigned)(c-'A')+10;
        else return false;
        result=result*16+d;
    }
    *v=result;return true;
}
bool nv_ct_events_parse(const char *s,size_t n,struct nv_ct_events *out){
    if(!out||!bounded(s,n))return false;
    const char *end=s+n,*line=memchr(s,'\n',n);
    if(!line)return false;
    struct nv_ct_events v={.available=true,.complete=true};
    int map[128];unsigned cols=0,seen=0;const char *p=s,*a;size_t z;
    while(token(&p,line,&a,&z)){
        if(cols>=128)return false;
        map[cols]=-1;
        for(unsigned i=0;i<NV_CT_EVENTS;i++)if(strlen(nv_ct_names[i])==z&&!memcmp(a,nv_ct_names[i],z)){
            if(seen&(1u<<i))v.complete=false;
            seen|=1u<<i;map[cols]=(int)i;
        }
        cols++;
    }
    if(!cols)return false;
    line++;
    while(line<end){
        const char *e=memchr(line,'\n',(size_t)(end-line));if(!e)return false;
        if(v.rows==64){v.complete=false;break;}
        p=line;line=e+1;unsigned col=0;
        while(token(&p,e,&a,&z)){
            uint64_t value;
            if(col>=cols){v.complete=false;break;}
            if(!hex(a,z,&value)){v.complete=false;break;}
            if(map[col]>=0){struct nv_value *c=&v.count[(unsigned)map[col]];c->present=true;c->value+=value;}
            col++;
        }
        if(col!=cols)v.complete=false;
        v.rows++;
    }
    v.complete=v.complete&&v.rows>0;
    if(!v.complete)memset(v.count,0,sizeof v.count);
    *out=v;return true;
}
bool nv_softirq_parse(const char *s,size_t n,struct nv_value out[NV_SOFTIRQ_TYPES]){
    if(!out||!bounded(s,n))return false;
    const char *end=s+n,*line=memchr(s,'\n',n);uint32_t ids[64];unsigned cpus;
    if(!line||!cpu_header(s,line,ids,&cpus))return false;
    struct nv_value v[NV_SOFTIRQ_TYPES]={0};unsigned seen=0;
    for(line++;line<end;){
        const char *e=memchr(line,'\n',(size_t)(end-line));if(!e)return false;
        const char *p=line,*a;size_t z;line=e+1;
        if(!token(&p,e,&a,&z)||z<2||a[z-1]!=':')return false;
        unsigned i=0;while(i<NV_SOFTIRQ_TYPES&&(strlen(nv_softirq_names[i])!=z-1||memcmp(a,nv_softirq_names[i],z-1)))i++;
        if(i==NV_SOFTIRQ_TYPES)continue;
        if(seen&(1u<<i))return false;
        seen|=1u<<i;uint64_t sum=0;
        for(unsigned k=0;k<cpus;k++){
            uint64_t x;
            if(!token(&p,e,&a,&z)||!nv_decimal_u64(a,z,&x)||UINT64_MAX-sum<x)return false;
            sum+=x;
        }
        if(token(&p,e,&a,&z))return false;
        v[i]=(struct nv_value){true,sum};
    }
    memcpy(out,v,sizeof v);return true;
}
bool nv_steer_mask(const char *s,size_t cap,bool affinity){
    if(!s)return false;
    size_t n=strnlen(s,cap);if(!n||n==cap)return false;
    for(size_t i=0;i<n;i++){
        char c=s[i];
        if((c>='0'&&c<='9')||c==',')continue;
        if(affinity?c=='-':((c>='a'&&c<='f')||(c>='A'&&c<='F')))continue;
        return false;
    }
    return true;
}
static bool read_mask(int fd,const char *name,char out[129],bool affinity){
    char text[130];size_t n;
    if(!nv_read_at(fd,name,text,sizeof text,&n)||n<2||n>129||text[n-1]!='\n')return false;
    text[--n]=0;
    if(!nv_steer_mask(text,sizeof text,affinity))return false;
    memcpy(out,text,n+1);return true;
}
static int dirat(int fd,const char *name){return openat(fd,name,O_RDONLY|O_DIRECTORY|O_CLOEXEC);}
static DIR *listing(int fd){
    int d=dirat(fd,".");
    if(d<0)return NULL;
    DIR *r=fdopendir(d);if(!r)close(d);return r;
}
static void affinities(int proc,struct nv_irq_capture *irq){
    int root=dirat(proc,"irq");if(root<0)return;
    for(unsigned i=0;i<irq->count;i++){
        struct nv_irq_row *r=&irq->row[i];char name[16];
        int n=snprintf(name,sizeof name,"%u",r->irq);if(n<=0||(size_t)n>=sizeof name)continue;
        int fd=dirat(root,name);if(fd<0)continue;
        (void)read_mask(fd,"smp_affinity_list",r->affinity,true);
        (void)read_mask(fd,"effective_affinity_list",r->effective,true);close(fd);
    }
    close(root);
}
static bool queue_name(const char *s,bool *tx){
    if(strlen(s)>15||strlen(s)<4||s[2]!='-'||!digits(s+3))return false;
    if(!strncmp(s,"tx-",3)){*tx=true;return true;}
    if(!strncmp(s,"rx-",3)){*tx=false;return true;}
    return false;
}
static bool queues(int net,struct nv_hardware *h){
    DIR *d=listing(net);if(!d)return false;
    unsigned entries=0,queue_entries=0;bool ok=true;
    for(;;){
        errno=0;struct dirent *e=readdir(d);
        if(!e){if(errno)ok=false;break;}
        if(++entries>256){ok=false;break;}
        if(!nv_route_name(e->d_name,16))continue;
        int dev=dirat(net,e->d_name);if(dev<0)continue;
        int q=dirat(dev,"queues");close(dev);
        if(q<0)continue;
        DIR *list=listing(q);if(!list){close(q);ok=false;break;}
        unsigned count=0;
        for(;;){
            errno=0;struct dirent *r=readdir(list);
            if(!r){if(errno)ok=false;break;}
            if(++count>256||++queue_entries>4096){ok=false;break;}
            bool tx;if(!queue_name(r->d_name,&tx))continue;
            int f=dirat(q,r->d_name);if(f<0)continue;
            char mask[129];
            if(read_mask(f,tx?"xps_cpus":"rps_cpus",mask,false)){
                h->steering_seen++;
                if(h->steering_count<NV_STEER_MAX){
                    struct nv_steer_row *row=&h->steering[h->steering_count++];
                    memcpy(row->name,e->d_name,strlen(e->d_name)+1);memcpy(row->queue,r->d_name,strlen(r->d_name)+1);
                    memcpy(row->mask,mask,strlen(mask)+1);row->tx=tx;
                }
            }
            close(f);
        }
        closedir(list);close(q);if(!ok)break;
    }
    closedir(d);return ok;
}
static void frequencies(int root,struct nv_hardware *h){
    DIR *d=listing(root);if(!d)return;
    unsigned entries=0;
    while(h->freq_count<NV_FREQ_MAX){
        struct dirent *e=readdir(d);
        if(!e||++entries>256)break;
        const char *s=e->d_name;uint64_t id;
        if(strncmp(s,"policy",6)||!nv_decimal_u64(s+6,strlen(s+6),&id)||id>999999)continue;
        int fd=dirat(root,s);if(fd<0)continue;
        struct nv_freq_row row={.id=(uint32_t)id};
        const char *const names[]={"scaling_cur_freq","scaling_min_freq","scaling_max_freq"};
        for(unsigned k=0;k<3;k++){
            char b[64];size_t n;uint64_t value;
            if(nv_read_at(fd,names[k],b,sizeof b,&n)&&n>1&&b[n-1]=='\n'&&nv_decimal_u64(b,n-1,&value)&&value<=NV_JSON_INT_MAX)
                row.value[k]=(struct nv_value){true,value};
        }
        close(fd);h->freq[h->freq_count++]=row;
    }
    closedir(d);
}
bool nv_capture_hardware(int proc,int net,int freq,struct nv_hardware *out){
    if(!out)return false;
    memset(out,0,sizeof *out);
    static char text[NV_PROC_SCRATCH_MAX];size_t n;
    if(nv_read_at(proc,"interrupts",text,sizeof text,&n))(void)nv_irq_parse(text,n,&out->irq);
    if(nv_read_at(proc,"softirqs",text,sizeof text,&n))(void)nv_softirq_parse(text,n,out->softirq);
    int st=dirat(proc,"net/stat");
    if(st>=0){
        if(nv_read_at(st,"nf_conntrack",text,sizeof text,&n))(void)nv_ct_events_parse(text,n,&out->ct);
        close(st);
    }
    affinities(proc,&out->irq);
    out->steering_ok=queues(net,out);
    if(!out->steering_ok)out->steering_count=out->steering_seen=0;
    frequencies(freq,out);
    return nv_boot_ms(&out->source_ms);
}
