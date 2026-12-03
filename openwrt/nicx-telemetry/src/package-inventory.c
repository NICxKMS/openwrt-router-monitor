#define _GNU_SOURCE
#include "package-inventory.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define SOURCE_LIMIT (4u*1024u*1024u)
#define LINE_LIMIT 4096u
#define RECORD_LIMIT 1024u
#define ROW_LIMIT 256u
#define LABEL_LIMIT 128u
#define SNAPSHOT_COST 11000u

struct package_row {char name[LABEL_LIMIT+1],version[LABEL_LIMIT+1];};
struct inventory {
    struct package_row rows[RECORD_LIMIT];
    unsigned count;
};
_Static_assert(sizeof(struct inventory)<272u*1024u,"package workspace bound");

static bool label(const char *s,bool version){
    size_t n=strlen(s);
    if(!n||n>LABEL_LIMIT||!strcmp(s,".")||!strcmp(s,".."))return false;
    unsigned dots=0,colons=0;
    for(size_t i=0;i<n;i++){
        char c=s[i];
        if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||
             strchr("_.+~-",c)||(version&&c==':')))return false;
        dots+=(c=='.');colons+=(c==':');
    }
    /* Conservative omission, never substitute placeholder labels. */
    if(dots>=3||colons>=2)return false;
    static const char *const sensitive[]={"nxd_","nxe_","sb_secret_","eyj",
        "password:","passwd:","secret:","token:","psk:","api_key:",
        "api-key:","private_key:","private-key:","preshared_key:",
        "preshared-key:","cookie:","set-cookie:"};
    for(size_t i=0;i<sizeof sensitive/sizeof sensitive[0];i++)
        if(strcasestr(s,sensitive[i]))return false;
    return true;
}

static bool same_generation(const struct stat *a,const struct stat *b){
    return a->st_dev==b->st_dev&&a->st_ino==b->st_ino&&a->st_size==b->st_size&&
        a->st_mtim.tv_sec==b->st_mtim.tv_sec&&a->st_mtim.tv_nsec==b->st_mtim.tv_nsec&&
        a->st_ctim.tv_sec==b->st_ctim.tv_sec&&a->st_ctim.tv_nsec==b->st_ctim.tv_nsec;
}

static bool finish(struct inventory *v,const struct package_row *row,unsigned fields,bool nonempty){
    if(!nonempty)return true;
    if(fields!=3||v->count==RECORD_LIMIT)return false;
    v->rows[v->count++]=*row;
    return true;
}

/* Read bounded complete lines, including irrelevant fields. Do not accept a
 * short or unterminated file as a complete inventory. */
static bool scan(FILE *f,size_t expected,struct inventory *v){
    char line[LINE_LIMIT+1];
    struct package_row row={0};
    size_t used=0,bytes=0;
    unsigned fields=0;
    bool nonempty=false;
    for(;;){
        int c=fgetc(f);
        if(c==EOF)break;
        if(++bytes>SOURCE_LIMIT||c==0)return false;
        if(c!='\n'){
            if(used==LINE_LIMIT)return false;
            line[used++]=(char)c;continue;
        }
        line[used]=0;
        if(!used){
            if(!finish(v,&row,fields,nonempty))return false;
            row=(struct package_row){0};fields=0;nonempty=false;
        }else{
            nonempty=true;
            if(used>=2&&line[1]==':'&&(line[0]=='P'||line[0]=='V')){
                unsigned bit=line[0]=='P'?1u:2u;
                if(fields&bit)return false;
                fields|=bit;
                char *dest=bit==1?row.name:row.version;
                /* An unrepresentable label is omitted, not truncated. */
                if(used-2<=LABEL_LIMIT)memcpy(dest,line+2,used-1);
            }
        }
        used=0;
    }
    return !ferror(f)&&!used&&bytes==expected&&finish(v,&row,fields,nonempty);
}

static int by_name(const void *a,const void *b){
    const struct package_row *x=a,*y=b;
    return strcmp(x->name,y->name);
}

static bool project(struct inventory *v,uint64_t start,uint64_t end,struct nv_diag_reply *out){
    qsort(v->rows,v->count,sizeof v->rows[0],by_name);
    for(unsigned i=1;i<v->count;i++)
        if(v->rows[i].name[0]&&!strcmp(v->rows[i-1].name,v->rows[i].name))return false;
    /* Build into a fixed buffer, then write the exact final coverage status.
     * Reserve headroom for closing metadata and the enclosing item. */
    char rows[NV_DIAG_SNAPSHOT_BYTES];
    size_t used=0,cost=256;
    unsigned reported=0;
    for(unsigned i=0;i<v->count&&reported<ROW_LIMIT;i++){
        const struct package_row *r=&v->rows[i];
        if(!label(r->name,false)||!label(r->version,true))continue;
        char text[2*(LABEL_LIMIT+1)+48];
        int n=snprintf(text,sizeof text,"%s{\"name\":\"%s\",\"version\":\"%s\"}",reported?",":"",r->name,r->version);
        if(n<=0||(size_t)n>=sizeof text)return false;
        size_t expanded=(size_t)n;
        for(int j=0;j<n;j++)if(text[j]==','||text[j]==':')expanded++;
        if(expanded>SNAPSHOT_COST-cost||(size_t)n>=sizeof rows-used)break;
        memcpy(rows+used,text,(size_t)n);used+=(size_t)n;cost+=expanded;reported++;
    }
    rows[used]=0;
    int n=snprintf(out->snapshot,sizeof out->snapshot,
        "{\"status\":\"%s\",\"started_uptime_s\":%" PRIu64 ".%03" PRIu64
        ",\"finished_uptime_s\":%" PRIu64 ".%03" PRIu64 ",\"rows\":[%s],\"total_rows\":%u}",
        reported==v->count?"observed":"observed_partial",start/1000,start%1000,
        end/1000,end%1000,rows,v->count);
    if(n<=0||(size_t)n>=sizeof out->snapshot)return false;
    size_t expanded=(size_t)n;
    for(int i=0;i<n;i++)if(out->snapshot[i]==','||out->snapshot[i]==':')expanded++;
    if(expanded>SNAPSHOT_COST)return false;
    out->length=(uint32_t)n;return true;
}

bool nv_package_inventory_capture(const char *path,struct nv_diag_reply *out){
    if(!out)return false;
    memset(out,0,sizeof *out);
    uint64_t start,end;
    if(!nv_boot_ms(&start))return false;
    struct inventory *v=calloc(1,sizeof *v);
    bool ok=false;
    int fd=path?open(path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK):-1;
    if(v&&fd>=0){
        struct stat a,b,c;
        if(!fstat(fd,&a)&&S_ISREG(a.st_mode)&&a.st_size>=0&&a.st_size<=SOURCE_LIMIT){
            FILE *f=fdopen(fd,"r");
            if(f){
                ok=scan(f,(size_t)a.st_size,v)&&!fstat(fd,&b)&&
                    !lstat(path,&c)&&same_generation(&a,&b)&&same_generation(&a,&c);
                if(fclose(f))ok=false;
                fd=-1;
            }
        }
    }
    if(fd>=0)close(fd);
    if(!nv_boot_ms(&end)||end<start){free(v);return false;}
    if(ok)ok=project(v,start,end,out);
    free(v);
    if(!ok){
        static const char unavailable[]="{\"status\":\"unavailable_or_oversize\"}";
        memset(out->snapshot,0,sizeof out->snapshot);
        memcpy(out->snapshot,unavailable,sizeof unavailable);
        out->length=(uint32_t)(sizeof unavailable-1);
    }
    out->source_ms=end;
    return true;
}
