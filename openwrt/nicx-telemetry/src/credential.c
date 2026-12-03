#define _GNU_SOURCE
#include "credential.h"
#include "clock.h"
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

void nv_secret_clear(void *data,unsigned long len){
    volatile unsigned char *p=data;
    while(len--)*p++=0;
}
static bool alpha(char c){return (c>='a'&&c<='z')||(c>='A'&&c<='Z');}
static bool alnum(char c){return alpha(c)||(c>='0'&&c<='9');}
bool nv_origin_valid(const char *origin){
    if(!origin||strnlen(origin,NV_ORIGIN_BYTES)>=NV_ORIGIN_BYTES||strncmp(origin,"https://",8))return false;
    const char *host=origin+8,*label=host;
    unsigned labels=0;
    if(!*host||!strcasecmp(host,"localhost"))return false;
    for(const char *p=host;;p++){
        if(*p=='.'||!*p){
            size_t n=(size_t)(p-label);
            if(!n||n>63||!alnum(*label)||!alnum(p[-1]))return false;
            labels++;
            if(!*p)return labels>=2&&alpha(*label)&&strcasecmp(label,"localhost");
            label=p+1;continue;
        }
        if(!alnum(*p)&&*p!='-')return false;
    }
}
bool nv_token_valid(const char *token){
    if(!token||strnlen(token,NV_TOKEN_BYTES)!=68||memcmp(token,"nxd_",4))return false;
    for(unsigned i=4;i<68;i++)if(!((token[i]>='a'&&token[i]<='f')||(token[i]>='0'&&token[i]<='9')))return false;
    return true;
}
static bool safe_file(const struct stat *st){
    return S_ISREG(st->st_mode)&&st->st_uid==geteuid()&&(st->st_mode&0777)==0600&&st->st_nlink==1;
}
bool nv_credential_load(int dir,const char *file,const char *origin,const char *device,struct nv_credential *out){
    if(!out)return false;
    nv_secret_clear(out,sizeof *out);
    if(!nv_origin_valid(origin)||!nv_uuid(device)||!file||!*file||strchr(file,'/')||!strcmp(file,".")||!strcmp(file,".."))return false;
    struct stat parent,before,after,current;
    if(fstat(dir,&parent)||!S_ISDIR(parent.st_mode)||parent.st_uid!=geteuid()||(parent.st_mode&022))return false;
    int fd=openat(dir,file,O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);
    if(fd<0)return false;
    char buf[NV_TOKEN_BYTES+NV_ORIGIN_BYTES+37+1];size_t used=0;bool ok=false;
    if(fstat(fd,&before)||!safe_file(&before)||before.st_size<=0||(uint64_t)before.st_size>=sizeof buf)goto done;
    while(used<sizeof buf){
        ssize_t n=read(fd,buf+used,sizeof buf-used);
        if(n<0&&errno==EINTR)continue;
        if(n<0)goto done;
        if(!n)break;
        used+=(size_t)n;
    }
    if(used!=(size_t)before.st_size||used>=sizeof buf||memchr(buf,0,used)||buf[used-1]!='\n')goto done;
    if(fstat(fd,&after)||!safe_file(&after)||fstatat(dir,file,&current,AT_SYMLINK_NOFOLLOW)||!safe_file(&current)||
       before.st_dev!=after.st_dev||before.st_ino!=after.st_ino||before.st_size!=after.st_size||
       before.st_mtim.tv_sec!=after.st_mtim.tv_sec||before.st_mtim.tv_nsec!=after.st_mtim.tv_nsec||
       before.st_ctim.tv_sec!=after.st_ctim.tv_sec||before.st_ctim.tv_nsec!=after.st_ctim.tv_nsec||
       after.st_dev!=current.st_dev||after.st_ino!=current.st_ino||after.st_size!=current.st_size||
       after.st_mtim.tv_sec!=current.st_mtim.tv_sec||after.st_mtim.tv_nsec!=current.st_mtim.tv_nsec||
       after.st_ctim.tv_sec!=current.st_ctim.tv_sec||after.st_ctim.tv_nsec!=current.st_ctim.tv_nsec)goto done;
    char *end=buf+used,*a=memchr(buf,'\n',used);
    if(!a)goto done;
    *a++=0;
    char *b=memchr(a,'\n',(size_t)(end-a));
    if(!b)goto done;
    *b++=0;
    if(memchr(b,'\n',(size_t)(end-b))!=end-1)goto done;
    end[-1]=0;
    if(!nv_token_valid(buf)||strcmp(a,origin)||strcmp(b,device))goto done;
    memcpy(out->token,buf,NV_TOKEN_BYTES);
    memcpy(out->origin,a,strlen(a)+1);memcpy(out->device,b,37);ok=true;
done:
    close(fd);nv_secret_clear(buf,sizeof buf);return ok;
}
