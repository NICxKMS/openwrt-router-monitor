#define _GNU_SOURCE
#include "process-memory.h"
#include <stdio.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
/* apk's installed text database: only P,V,F,R fields. No package
 * descriptions, configuration contents, file hashes or other paths
 * are retained. Require complete coherent read, cap total at 4 MiB. */
bool nv_service_packages(const char *path,struct nv_service_roots *roots){
    if(!path||!roots||roots->count>NV_SERVICE_ROOTS)return false;
    int fd=open(path,O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);
    if(fd<0)return false;
    struct stat a,b;
    if(fstat(fd,&a)||!S_ISREG(a.st_mode)||a.st_size<0||a.st_size>4194304){close(fd);return false;}
    FILE *f=fdopen(fd,"r");
    if(!f){close(fd);return false;}
    char line[4096],name[81]={0},version[81]={0};
    bool init=false,ok=true,ambiguous[NV_SERVICE_ROOTS]={0};size_t bytes=0;
    struct nv_service_roots result=*roots;
    for(size_t i=0;i<result.count;i++)result.row[i].package[0]=0;
    while(fgets(line,sizeof line,f)){
        size_t n=strlen(line);
        if(!n||line[n-1]!='\n'||bytes>4194304-n){ok=false;break;}
        bytes+=n;line[--n]=0;
        if(!n){name[0]=version[0]=0;init=false;continue;}
        if(n<2||line[1]!=':')continue;
        const char *v=line+2;
        if(line[0]=='P'||line[0]=='V'){
            char *dest=line[0]=='P'?name:version;
            if(strlen(v)<81&&nv_mem_label(v,81,line[0]=='V'))memcpy(dest,v,strlen(v)+1);
            else dest[0]=0;
        }else if(line[0]=='F')init=!strcmp(v,"etc/init.d");
        else if(line[0]=='R'&&init&&name[0]&&version[0]){
            for(size_t i=0;i<result.count;i++)if(!strcmp(result.row[i].name,v)&&!ambiguous[i]){
                char p[161];int len=snprintf(p,sizeof p,"%s-%s",name,version);
                if(len<=0||(size_t)len>=sizeof p||!nv_mem_label(p,sizeof p,true))continue;
                if(result.row[i].package[0]&&strcmp(result.row[i].package,p)){
                    result.row[i].package[0]=0;ambiguous[i]=true;
                }else memcpy(result.row[i].package,p,(size_t)len+1);
            }
        }
    }
    if(ferror(f)||bytes!=(size_t)a.st_size||fstat(fd,&b)||a.st_dev!=b.st_dev||a.st_ino!=b.st_ino||
       a.st_size!=b.st_size||a.st_mtim.tv_sec!=b.st_mtim.tv_sec||a.st_mtim.tv_nsec!=b.st_mtim.tv_nsec||
       a.st_ctim.tv_sec!=b.st_ctim.tv_sec||a.st_ctim.tv_nsec!=b.st_ctim.tv_nsec)ok=false;
    fclose(f);
    if(ok)*roots=result;
    return ok;
}
