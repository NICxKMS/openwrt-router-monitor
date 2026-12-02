#define _GNU_SOURCE
#include "kernel-memory.h"
#include "readers.h"
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

const char *const nv_kmem_keys[NV_KMEM_KEYS]={"Active","Inactive","Active(anon)","Inactive(anon)","Active(file)","Inactive(file)","Unevictable","Mlocked","Dirty","Writeback","Mapped","SwapCached","SReclaimable","SUnreclaim","VmallocUsed","CmaTotal","CmaFree","AnonHugePages","ShmemHugePages","FileHugePages","KernelStack","PageTables","SecPageTables","Percpu","KReclaimable","Bounce","HardwareCorrupted","Zswap","Zswapped"};
const char *const nv_kmem_account[NV_KMEM_ACCOUNT]={"free","anonymous","shared_and_tmpfs","file_cache","block_buffers","slab","other_reclaimable_kernel","kernel_stacks","shadow_call_stacks","page_tables","secondary_page_tables","per_cpu","hugetlb","total","available","measured_categories","counter_difference"};
const char *const nv_kmem_zone_keys[7]={"free","min","low","high","spanned","present","managed"};
const char *const nv_kmem_socket_rows[NV_KMEM_SOCKET_ROWS]={"sockets:","TCP:","UDP:","UDPLITE:","RAW:","FRAG:"};
const char *const nv_kmem_socket_fields[NV_KMEM_SOCKET_FIELDS]={"used","inuse","orphan","tw","alloc","mem","memory"};
struct part{const char *p;size_t n;};
static struct part take(struct part *s,bool line){
    if(!line)while(s->n&&(*s->p==' '||*s->p=='\t'))s->p++,s->n--;
    size_t n=0;while(n<s->n&&(line?s->p[n]!='\n':s->p[n]!=' '&&s->p[n]!='\t'))n++;
    struct part r={s->p,n};
    size_t step=n+(n<s->n?1u:0u);s->p+=step;s->n-=step;return r;
}
static bool eq(struct part p,const char *v){return strlen(v)==p.n&&!memcmp(p.p,v,p.n);}
static bool uintval(struct part p,uint64_t *v){return nv_decimal_u64(p.p,p.n,v)&&*v<=NV_JSON_INT_MAX;}
static bool input(const char *s,size_t n){return s&&n&&n<=NV_PROC_SCRATCH_MAX&&!memchr(s,0,n);}
static bool set(struct nv_value *v,struct part p){
    uint64_t x;if(v->present||!uintval(p,&x))return false;
    *v=(struct nv_value){true,x};return true;
}
static bool safe(struct part p,size_t max,const char *extra){
    if(!p.n||p.n>max)return false;
    for(size_t i=0;i<p.n;i++){char c=p.p[i];if(!((c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||strchr(extra,c)))return false;}
    return true;
}
static bool add(uint64_t a,uint64_t b,uint64_t *out){if(a>NV_JSON_INT_MAX||b>NV_JSON_INT_MAX-a)return false;*out=a+b;return true;}
static bool mul(uint64_t a,uint64_t b,uint64_t *out){if(a&&b>NV_JSON_INT_MAX/a)return false;*out=a*b;return true;}
bool nv_kmem_meminfo(const char *s,size_t n,struct nv_kernel_memory *out){
    if(!out||!input(s,n))return false;
    struct nv_value k[NV_KMEM_KEYS]={0},v[15]={0},a[NV_KMEM_ACCOUNT]={0};
    static const char *const fields[]={"MemFree","AnonPages","Shmem","Cached","Buffers","Slab","ShadowCallStack","Hugetlb","MemTotal","MemAvailable","SwapTotal","SwapFree"};
    struct part lines={s,n};
    while(lines.n){
        struct part l=take(&lines,true),name=take(&l,false);
        if(!name.n||name.p[name.n-1]!=':')continue;
        name.n--;struct nv_value *dest=NULL;
        for(unsigned i=0;i<NV_KMEM_KEYS;i++)if(eq(name,nv_kmem_keys[i]))dest=&k[i];
        for(unsigned i=0;i<sizeof fields/sizeof fields[0];i++)if(eq(name,fields[i]))dest=&v[i];
        if(dest){struct part x=take(&l,false);if(!eq(take(&l,false),"kB")||take(&l,false).n||!set(dest,x))return false;}
    }
    a[0]=v[0];a[1]=v[1];a[2]=v[2];a[4]=v[4];a[5]=v[5];a[7]=k[20];a[8]=v[6];a[9]=k[21];a[10]=k[22];a[11]=k[23];a[12]=v[7];a[13]=v[8];a[14]=v[9];
    if(v[3].present&&v[2].present&&v[3].value>=v[2].value)a[3]=(struct nv_value){true,v[3].value-v[2].value};
    if(k[24].present&&k[12].present&&k[24].value>=k[12].value)a[6]=(struct nv_value){true,k[24].value-k[12].value};
    bool complete=a[13].present&&a[0].present&&a[1].present&&a[2].present&&a[3].present&&a[4].present&&a[5].present&&a[7].present&&a[9].present;
    uint64_t sum=0;
    for(unsigned i=0;i<13;i++)if(a[i].present&&!add(sum,a[i].value,&sum))complete=false;
    if(complete)a[15]=(struct nv_value){true,sum};
    memcpy(out->account,a,sizeof a);memcpy(out->kernel,k,sizeof k);
    out->swap[0]=v[10];out->swap[1]=v[11];
    out->account_complete=complete;out->difference=complete?(int64_t)a[13].value-(int64_t)sum:0;
    return true;
}
static bool zone_header(struct part l,char name[41]){
    if(!eq(take(&l,false),"Node"))return false;
    struct part node=take(&l,false);uint64_t id;
    if(node.n<2||node.p[node.n-1]!=',')return false;
    node.n--;if(!uintval(node,&id)||id>999999||!eq(take(&l,false),"zone"))return false;
    struct part z=take(&l,false);if(!safe(z,32,"_"))return false;
    int n=snprintf(name,41,"%llu_%.*s",(unsigned long long)id,(int)z.n,z.p);return n>0&&n<41;
}
bool nv_kmem_zones(const char *s,size_t n,struct nv_kernel_memory *out){
    if(!out||!input(s,n))return false;
    struct nv_kmem_zone rows[NV_KMEM_ZONES]={0};unsigned count=0;
    struct part lines={s,n};struct nv_kmem_zone *row=NULL;
    while(lines.n){
        struct part l=take(&lines,true),start=l;char name[41];
        if(zone_header(l,name)){
            row=NULL;
            for(unsigned i=0;i<count;i++)if(!strcmp(rows[i].name,name))return false;
            if(count<NV_KMEM_ZONES){row=&rows[count++];memcpy(row->name,name,strlen(name)+1);}
            continue;
        }
        if(eq(take(&l,false),"Node")){row=NULL;continue;}
        if(!row)continue;
        struct part key=take(&start,false);unsigned i=7;
        if(eq(key,"pages")&&eq(take(&start,false),"free"))i=0;
        else for(unsigned j=1;j<7;j++)if(eq(key,nv_kmem_zone_keys[j]))i=j;
        if(i<7&&!set(&row->field[i],take(&start,false)))return false;
    }
    memcpy(out->zone,rows,sizeof rows);out->zones=count;return true;
}
bool nv_kmem_buddy(const char *s,size_t n,struct nv_kernel_memory *out){
    if(!out||!input(s,n))return false;
    struct nv_kmem_buddy rows[NV_KMEM_ZONES]={0};unsigned count=0;
    struct part lines={s,n};
    while(lines.n){
        struct part l=take(&lines,true);char name[41];
        if(!zone_header(l,name))return false;
        for(unsigned i=0;i<count;i++)if(!strcmp(rows[i].name,name))return false;
        for(unsigned i=0;i<4;i++)(void)take(&l,false);
        struct nv_kmem_buddy r={0};memcpy(r.name,name,strlen(name)+1);
        for(struct part p=take(&l,false);p.n;p=take(&l,false)){
            if(r.orders>=20||!uintval(p,&r.blocks[r.orders]))return false;
            r.orders++;
        }
        if(!r.orders)return false;
        if(count<NV_KMEM_ZONES)rows[count++]=r;
    }
    memcpy(out->buddy,rows,sizeof rows);out->buddies=count;return true;
}
static void rank(struct nv_kmem_rank rows[NV_KMEM_RANK],unsigned *count,struct nv_kmem_rank r){
    unsigned i=0;while(i<*count&&rows[i].bytes>=r.bytes)i++;
    if(i>=NV_KMEM_RANK)return;
    if(*count<NV_KMEM_RANK)(*count)++;
    for(unsigned j=*count-1;j>i;j--)rows[j]=rows[j-1];
    rows[i]=r;
}
bool nv_kmem_rank(const char *s,size_t n,bool slab,uint64_t page_kb,struct nv_kernel_memory *out){
    if(!out||!input(s,n))return false;
    struct part lines={s,n},h=take(&lines,true),p=take(&h,false);
    if(!eq(p,slab?"slabinfo":"allocinfo")||!eq(take(&h,false),"-")||!eq(take(&h,false),"version:"))return false;
    p=take(&h,false);
    if(slab?!eq(p,"2.1"):p.n<3||(p.p[0]!='1'&&p.p[0]!='2')||p.p[1]!='.')return false;
    struct nv_kmem_rank rows[NV_KMEM_RANK]={0};unsigned count=0;
    while(lines.n){
        struct part l=take(&lines,true),t[16]={0};unsigned c=0;bool inaccurate=false;
        while((p=take(&l,false)).n){if(c<16)t[c++]=p;if(eq(p,"accurate:no"))inaccurate=true;}
        struct nv_kmem_rank r={0};
        if(slab){
            uint64_t active,obj,pages,slabs,bytes;
            if(c<15||!safe(t[0],64,"_.:-")||!uintval(t[1],&active)||!uintval(t[3],&obj)||!uintval(t[5],&pages)||!eq(t[12],"slabdata")||!uintval(t[14],&slabs)||!slabs||!page_kb||
               !mul(active,obj,&r.count)||!mul(slabs,pages,&bytes)||!mul(bytes,page_kb,&bytes)||!mul(bytes,1024,&r.bytes))continue;
            memcpy(r.name,t[0].p,t[0].n);
        }else{
            if(c<3||inaccurate||!uintval(t[0],&r.bytes)||!r.bytes||!nv_decimal_u64(t[1].p,t[1].n,&r.count)||!safe(t[2],160,"_./+-:")||t[2].p[0]=='/')continue;
            const char *colon=memchr(t[2].p,':',t[2].n);uint64_t line;
            if(!colon||!uintval((struct part){colon+1,t[2].n-(size_t)(colon+1-t[2].p)},&line))continue;
            memcpy(r.name,t[2].p,t[2].n);if(strstr(r.name,"..")||strstr(r.name,"//"))continue;
        }
        rank(rows,&count,r);
    }
    if(slab){memcpy(out->slab,rows,sizeof rows);out->slabs=count;out->slab_read=true;}
    else{memcpy(out->alloc,rows,sizeof rows);out->allocations=count;out->alloc_read=true;}
    return true;
}
bool nv_kmem_sockets(const char *s,size_t n,struct nv_kernel_memory *out){
    if(!out||!input(s,n))return false;
    struct nv_value rows[NV_KMEM_SOCKET_ROWS][NV_KMEM_SOCKET_FIELDS]={0};
    struct part lines={s,n};
    while(lines.n){
        struct part l=take(&lines,true),name=take(&l,false);unsigned i=0;
        while(i<NV_KMEM_SOCKET_ROWS&&!eq(name,nv_kmem_socket_rows[i]))i++;
        if(i==NV_KMEM_SOCKET_ROWS)continue;
        for(struct part k=take(&l,false);k.n;k=take(&l,false)){
            struct part p=take(&l,false);if(!p.n)return false;
            for(unsigned j=0;j<NV_KMEM_SOCKET_FIELDS;j++)if(eq(k,nv_kmem_socket_fields[j])&&(i||!j)&&!set(&rows[i][j],p))return false;
        }
    }
    memcpy(out->sockets,rows,sizeof rows);return true;
}
static int dir_at(int root,const char *name){if(root<0)return -1;return openat(root,name,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);}
static DIR *listing(int root){int fd=dir_at(root,".");if(fd<0)return NULL;DIR *d=fdopendir(fd);if(!d)close(fd);return d;}
static uint32_t be32(const unsigned char *p){return (uint32_t)p[0]<<24|(uint32_t)p[1]<<16|(uint32_t)p[2]<<8|p[3];}
static bool cells(int root,const char *name,unsigned *out){char b[4];size_t n;if(!nv_read_at(root,name,b,sizeof b,&n)||n!=4)return false;uint32_t x=be32((unsigned char *)b);if(x<1||x>2)return false;*out=x;return true;}
static bool dt_size(int fd,unsigned a,unsigned z,uint64_t *out){
    char b[128],status[16];size_t n;
    struct stat st;
    if(!fstatat(fd,"status",&st,AT_SYMLINK_NOFOLLOW)&&
       (!nv_read_at(fd,"status",status,sizeof status,&n)||!((n==3&&!memcmp(status,"ok",3))||(n==5&&!memcmp(status,"okay",5)))))return false;
    if(!nv_read_at(fd,"reg",b,sizeof b,&n)||!n||n%((a+z)*4)||n>((a+z)*4)*8)return false;
    uint64_t sum=0;for(size_t i=0;i<n;i+=(a+z)*4){
        const unsigned char *p=(const unsigned char *)b+i+a*4;
        uint64_t x=z==2?((uint64_t)be32(p)<<32)|be32(p+4):be32(p);
        if(!add(sum,x,&sum))return false;
    }
    *out=sum;return true;
}
static void tree(int dt,nv_reservation_id_fn identify,void *arg,struct nv_kernel_memory *m){
    unsigned a,z;uint64_t sum=0;bool any=false,valid=true;
    if(cells(dt,"#address-cells",&a)&&cells(dt,"#size-cells",&z)){
        DIR *d=listing(dt);if(d){
            unsigned visited=0,nodes=0;struct dirent *e;
            while((e=readdir(d))){
                if(++visited>256){valid=false;break;}
                if(strcmp(e->d_name,"memory")&&strncmp(e->d_name,"memory@",7))continue;
                if(++nodes>16){valid=false;break;}
                int f=dir_at(dt,e->d_name);if(f<0){valid=false;continue;}
                char t[16];size_t n;uint64_t bytes;
                if(nv_read_at(f,"device_type",t,sizeof t,&n)&&n==7&&!memcmp(t,"memory",7)&&dt_size(f,a,z,&bytes)){
                    any=true;if(!add(sum,bytes,&sum))valid=false;
                }else valid=false;
                close(f);
            }
            closedir(d);
        }
    }
    if(any&&valid&&sum)m->dt_ram=(struct nv_value){true,sum};
    int root=dir_at(dt,"reserved-memory");if(root<0)return;
    if(cells(root,"#address-cells",&a)&&cells(root,"#size-cells",&z)){
        DIR *d=listing(root);if(d){
            m->res_read=true;unsigned visited=0;struct dirent *e;
            while(m->reservations<NV_KMEM_RES&&(e=readdir(d))){
                if(++visited>256)break;
                size_t n=strcspn(e->d_name,"@");if(!safe((struct part){e->d_name,n},64,"_.,-")||!strcmp(e->d_name,".")||!strcmp(e->d_name,".."))continue;
                int f=dir_at(root,e->d_name);if(f<0)continue;
                uint64_t bytes;struct stat st;
                if(dt_size(f,a,z,&bytes)){
                    struct nv_kmem_reservation *r=&m->reservation[m->reservations++];
                    memcpy(r->name,e->d_name,n);r->bytes=bytes;
                    if(identify)(void)identify(arg,e->d_name,r->id);
                    r->no_map=!fstatat(f,"no-map",&st,AT_SYMLINK_NOFOLLOW)&&S_ISREG(st.st_mode);
                    r->reusable=!fstatat(f,"reusable",&st,AT_SYMLINK_NOFOLLOW)&&S_ISREG(st.st_mode);
                }
                close(f);
            }
            closedir(d);
        }
    }
    close(root);
}
void nv_kmem_capture(int proc,int block,int dt,char *scratch,size_t cap,nv_reservation_id_fn identify,void *arg,struct nv_kernel_memory *out){
    if(!out||!scratch||!cap)return;
    memset(out,0,sizeof *out);out->captured=true;size_t n;
    long p=sysconf(_SC_PAGESIZE);if(p>=1024&&p%1024==0)out->page_kb=(struct nv_value){true,(uint64_t)p/1024};
    if(nv_read_at(proc,"meminfo",scratch,cap,&n))(void)nv_kmem_meminfo(scratch,n,out);
    if(nv_read_at(proc,"zoneinfo",scratch,cap,&n))(void)nv_kmem_zones(scratch,n,out);
    if(nv_read_at(proc,"buddyinfo",scratch,cap,&n))(void)nv_kmem_buddy(scratch,n,out);
    if(nv_read_at(proc,"slabinfo",scratch,cap,&n))(void)nv_kmem_rank(scratch,n,true,out->page_kb.value,out);
    if(nv_read_at(proc,"allocinfo",scratch,cap,&n))(void)nv_kmem_rank(scratch,n,false,0,out);
    // /proc/net is the kernel-owned self/net symlink. Follow only the
    // fixed directory in the trusted proc root; still reject links on sockstat.
    int net=proc<0?-1:openat(proc,"net",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(net>=0){if(nv_read_at(net,"sockstat",scratch,cap,&n))(void)nv_kmem_sockets(scratch,n,out);close(net);}
    struct nv_pressure pressure={0};
    // /sys/block entries are kernel-managed symlinks; never use arbitrary path input from the wire.
    DIR *d=listing(block);if(d){
        unsigned seen=0;struct dirent *e;
        while(pressure.zram_count<NV_ZRAM_MAX&&(e=readdir(d))&&++seen<=256){
            if(strncmp(e->d_name,"zram",4))continue;
            uint64_t id;if(!nv_decimal_u64(e->d_name+4,strlen(e->d_name+4),&id)||id>999999)continue;
            int f=openat(block,e->d_name,O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(f<0)continue;
            if(nv_read_at(f,"mm_stat",scratch,cap,&n))(void)nv_pressure_zram(e->d_name,scratch,n,NULL,0,&pressure);
            close(f);
        }
        closedir(d);
    }
    out->zrams=(unsigned)pressure.zram_count;memcpy(out->zram,pressure.zram,sizeof out->zram);
    tree(dt,identify,arg,out);
}
static bool values_ok(const struct nv_value *v,unsigned n){
    for(unsigned i=0;i<n;i++)if(v[i].present&&v[i].value>NV_JSON_INT_MAX)return false;
    return true;
}
static bool name_ok(const char *s,size_t cap,const char *extra){
    size_t n=strnlen(s,cap);return n<cap&&safe((struct part){s,n},cap-1,extra);
}
bool nv_kmem_ok(const struct nv_kernel_memory *m){
    if(!m||m->zones>NV_KMEM_ZONES||m->buddies>NV_KMEM_ZONES||m->slabs>NV_KMEM_RANK||m->allocations>NV_KMEM_RANK||m->reservations>NV_KMEM_RES||m->zrams>NV_ZRAM_MAX||
       !values_ok(&m->page_kb,1)||!values_ok(&m->dt_ram,1)||!values_ok(m->account,NV_KMEM_ACCOUNT)||!values_ok(m->kernel,NV_KMEM_KEYS)||!values_ok(m->swap,2)||
       (m->account_complete&&(!m->account[13].present||!m->account[15].present||m->difference!=(int64_t)m->account[13].value-(int64_t)m->account[15].value)))return false;
    for(unsigned i=0;i<NV_KMEM_SOCKET_ROWS;i++)if(!values_ok(m->sockets[i],NV_KMEM_SOCKET_FIELDS))return false;
    for(unsigned i=0;i<m->zones;i++)if(!name_ok(m->zone[i].name,sizeof m->zone[i].name,"_")||!values_ok(m->zone[i].field,7))return false;
    for(unsigned i=0;i<m->buddies;i++){
        if(!name_ok(m->buddy[i].name,sizeof m->buddy[i].name,"_")||!m->buddy[i].orders||m->buddy[i].orders>20)return false;
        for(unsigned j=0;j<m->buddy[i].orders;j++)if(m->buddy[i].blocks[j]>NV_JSON_INT_MAX)return false;
    }
    for(unsigned i=0;i<m->slabs;i++)if(!name_ok(m->slab[i].name,65,"_.:-")||m->slab[i].bytes>NV_JSON_INT_MAX||m->slab[i].count>NV_JSON_INT_MAX)return false;
    for(unsigned i=0;i<m->allocations;i++)if(!name_ok(m->alloc[i].name,sizeof m->alloc[i].name,"_./+-:")||m->alloc[i].bytes>NV_JSON_INT_MAX)return false;
    for(unsigned i=0;i<m->reservations;i++){
        const struct nv_kmem_reservation *r=&m->reservation[i];
        if(!name_ok(r->name,sizeof r->name,"_.,-")||r->bytes>NV_JSON_INT_MAX)return false;
        if(r->id[0]&&(strnlen(r->id,sizeof r->id)!=28||memcmp(r->id,"reservation-",12)||strspn(r->id+12,"0123456789abcdef")!=16))return false;
    }
    for(unsigned i=0;i<m->zrams;i++){
        const struct nv_zram *r=&m->zram[i];
        if(strnlen(r->name,sizeof r->name)>=sizeof r->name||strncmp(r->name,"zram",4)||!r->field[0].present||!r->field[1].present||!r->field[2].present||!values_ok(r->field,5))return false;
        uint64_t id;if(!nv_decimal_u64(r->name+4,strlen(r->name+4),&id)||id>999999)return false;
    }
    return true;
}
bool nv_kmem_measured(const struct nv_kernel_memory *m,bool full){
    if(!m||!m->captured)return false;
    if(m->page_kb.present||m->dt_ram.present||m->swap[0].present||m->swap[1].present||m->zrams)return true;
    for(unsigned i=0;i<NV_KMEM_ACCOUNT;i++)if(m->account[i].present)return true;
    for(unsigned i=0;i<NV_KMEM_KEYS;i++)if(m->kernel[i].present)return true;
    for(unsigned i=0;i<NV_KMEM_SOCKET_ROWS;i++)for(unsigned j=0;j<NV_KMEM_SOCKET_FIELDS;j++)if(m->sockets[i][j].present)return true;
    return full&&(m->zones||m->buddies||m->slabs||m->allocations||m->reservations);
}
