#define _GNU_SOURCE
#include "package-graph.h"
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#define PACKAGE_MAX 1024u
#define DEP_MAX 8192u
#define DEP_BYTES (384u*1024u)
struct package {char name[81],version[81];uint32_t first,count;bool running,limited;};
struct dependency {uint32_t offset;uint16_t target;};
struct database {
    struct package p[PACKAGE_MAX];
    struct dependency edge[DEP_MAX];
    char text[DEP_BYTES];
    unsigned count,edges,used;
    bool limited;
};
static bool label(const char *v){return nv_mem_label(v,81,false);}
static int lookup(const struct database *db,const char *name){
    for(unsigned i=0;i<db->count;i++)if(!strcmp(db->p[i].name,name))return (int)i;
    return -1;
}
static bool add_dep(struct database *db,struct package *p,const char *s,size_t len){
    if(!len||s[0]=='!')return true;
    size_t n=0;while(n<len&&!strchr("<>=~",s[n]))n++;
    char name[81];
    if(!n||n>=sizeof name){p->limited=true;return true;}
    memcpy(name,s,n);name[n]=0;
    if(!label(name)){p->limited=true;return true;}
    if(db->edges==DEP_MAX||db->used>DEP_BYTES-n-1){p->limited=true;db->limited=true;return true;}
    struct dependency *e=&db->edge[db->edges++];
    e->offset=db->used;e->target=UINT16_MAX;
    memcpy(db->text+db->used,name,n+1);db->used+=(unsigned)n+1;p->count++;
    return true;
}
static bool add(struct database *db,const char *name,const char *version,const char *deps){
    if(!name[0]&&!version[0]&&!deps[0])return true;
    if(!label(name)||!nv_mem_label(version,81,true)){db->limited=true;return true;}
    if(lookup(db,name)>=0)return false;
    if(db->count==PACKAGE_MAX){db->limited=true;return true;}
    struct package *p=&db->p[db->count++];
    memcpy(p->name,name,strlen(name)+1);memcpy(p->version,version,strlen(version)+1);p->first=db->edges;
    for(const char *s=deps;*s;){
        while(*s==' '||*s=='\t')s++;
        const char *start=s;while(*s&&*s!=' '&&*s!='\t')s++;
        if(!add_dep(db,p,start,(size_t)(s-start)))return false;
    }
    return true;
}
static bool load(const char *path,struct database *db){
    int fd=open(path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return false;
    struct stat before,after,current;
    if(fstat(fd,&before)||!S_ISREG(before.st_mode)||before.st_size<0||before.st_size>4194304){close(fd);return false;}
    FILE *f=fdopen(fd,"r");if(!f){close(fd);return false;}
    char line[4096],name[81]={0},version[81]={0},deps[4096]={0};
    bool ok=true;size_t bytes=0;unsigned seen=0;
    while(fgets(line,sizeof line,f)){
        size_t n=strlen(line);
        if(!n||line[n-1]!='\n'||bytes>4194304-n){ok=false;break;}
        bytes+=n;line[--n]=0;
        if(!n){
            if(!add(db,name,version,deps)){ok=false;break;}
            name[0]=version[0]=deps[0]=0;seen=0;continue;
        }
        if(n<2||line[1]!=':')continue;
        unsigned bit=0;char *dest=NULL;size_t cap=0;
        if(line[0]=='P'){bit=1;dest=name;cap=sizeof name;}
        else if(line[0]=='V'){bit=2;dest=version;cap=sizeof version;}
        else if(line[0]=='D'){bit=4;dest=deps;cap=sizeof deps;}
        if(!dest)continue;
        if(seen&bit){ok=false;break;}
        seen|=bit;
        if(n-2>=cap){db->limited=true;dest[0]=0;continue;}
        memcpy(dest,line+2,n-1);
    }
    if(ok)ok=add(db,name,version,deps);
    if(ferror(f)||bytes!=(size_t)before.st_size||fstat(fd,&after)||lstat(path,&current)||
       before.st_dev!=after.st_dev||before.st_ino!=after.st_ino||before.st_size!=after.st_size||
       before.st_mtim.tv_sec!=after.st_mtim.tv_sec||before.st_mtim.tv_nsec!=after.st_mtim.tv_nsec||
       before.st_ctim.tv_sec!=after.st_ctim.tv_sec||before.st_ctim.tv_nsec!=after.st_ctim.tv_nsec||
       current.st_dev!=after.st_dev||current.st_ino!=after.st_ino||current.st_size!=after.st_size||
       current.st_mtim.tv_sec!=after.st_mtim.tv_sec||current.st_mtim.tv_nsec!=after.st_mtim.tv_nsec)ok=false;
    fclose(f);
    if(!ok)return false;
    for(unsigned i=0;i<db->edges;i++){
        int target=lookup(db,db->text+db->edge[i].offset);
        if(target>=0)db->edge[i].target=(uint16_t)target;
    }
    return true;
}
static bool full_name(const struct package *p,char out[161]){
    int n=snprintf(out,161,"%s-%s",p->name,p->version);
    return n>0&&n<161&&nv_mem_label(out,161,true);
}
struct visit {bool seen[PACKAGE_MAX],related[PACKAGE_MAX];unsigned resolved,unresolved;bool limited;};
static void walk(const struct database *db,unsigned id,unsigned depth,struct visit *v){
    if(depth>=16){v->limited=true;return;}
    const struct package *p=&db->p[id];
    v->limited|=p->limited;
    for(unsigned i=0;i<p->count;i++){
        unsigned to=db->edge[p->first+i].target;
        if(to==UINT16_MAX){v->unresolved++;continue;}
        if(v->seen[to])continue;
        if(v->resolved==128){v->limited=true;return;}
        v->seen[to]=true;v->resolved++;
        if(db->p[to].running)v->related[to]=true;
        walk(db,to,depth+1,v);
    }
}
static unsigned select_smallest(const struct database *db,const bool selected[PACKAGE_MAX],bool used[PACKAGE_MAX]){
    unsigned best=db->count;
    for(unsigned i=0;i<db->count;i++)if(selected[i]&&!used[i]&&(best==db->count||strcmp(db->p[i].name,db->p[best].name)<0))best=i;
    if(best<db->count)used[best]=true;
    return best;
}
bool nv_capture_package_graph(const char *path,const struct nv_service_roots *roots,struct nv_package_graph *out){
    if(!path||!roots||roots->count>NV_SERVICE_ROOTS||!out)return false;
    memset(out,0,sizeof *out);
    struct database *db=calloc(1,sizeof *db);
    if(!db)return false;
    if(!load(path,db)){free(db);return true;}
    bool running[PACKAGE_MAX]={0},used[PACKAGE_MAX]={0};
    unsigned root_idx[PACKAGE_MAX]={0};
    unsigned total=0;
    for(unsigned i=0;i<db->count;i++){
        char name[161];
        if(!full_name(&db->p[i],name))continue;
        for(size_t j=0;j<roots->count;j++)if(!strcmp(roots->row[j].package,name)){
            running[i]=db->p[i].running=true;root_idx[i]=(unsigned)j;total++;break;
        }
    }
    // A graph from a different installed DB generation cannot be
    // treated as an observed empty result.
    for(size_t j=0;j<roots->count;j++)if(roots->row[j].package[0]){
        bool found=false;
        for(unsigned i=0;i<db->count;i++)if(running[i]&&!strcmp(roots->row[j].package,roots->row[root_idx[i]].package)){found=true;break;}
        if(!found){free(db);return true;}
    }
    out->available=true;
    while(out->count<NV_GRAPH_ROOTS){
        unsigned id=select_smallest(db,running,used);
        if(id==db->count)break;
        struct nv_package_row *row=&out->row[out->count++];
        row->root=root_idx[id];
        struct visit v={.limited=db->limited};v.seen[id]=true;walk(db,id,0,&v);
        row->resolved=v.resolved;row->unresolved=v.unresolved;row->limited=v.limited;
        bool chosen[PACKAGE_MAX]={0};
        while(row->count<NV_GRAPH_RELATED){
            unsigned to=select_smallest(db,v.related,chosen);
            if(to==db->count)break;
            row->related[row->count++]=root_idx[to];
        }
        if(select_smallest(db,v.related,chosen)!=db->count)row->limited=true;
    }
    out->omitted=total-out->count;free(db);return true;
}
