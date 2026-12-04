#ifndef NICX_RELEASE_CHANNEL_H
#define NICX_RELEASE_CHANNEL_H
/* Read-only package identity and fixed-origin policy. No UCI or network writes.
 * The production daemon supplies its compiled APK version and the fixed
 * installed version file. Test fixtures exercise these pure decisions. */
#include <stdbool.h>
#include <stddef.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

static inline bool nv_channel_number(const char **cursor) {
    const char *p=*cursor;
    size_t n=0;
    while (*p>='0'&&*p<='9') { ++p; ++n; if(n>9)return false; }
    if(!n||(n>1&&**cursor=='0'))return false;
    *cursor=p;return true;
}
static inline const char *nv_channel_origin(const char *version) {
    if(!version||strncmp(version,"2.",2))return NULL;
    const char *p=version+2;
    if(!nv_channel_number(&p)||*p!='.')return NULL;
    ++p;
    if(!nv_channel_number(&p))return NULL;
    if(!strcmp(p,"-r1"))return "https://router.nicx.me";
    bool beta=false;
    if(!strncmp(p,"_alpha",6))p+=6;
    else if(!strncmp(p,"_beta",5)){p+=5;beta=true;}
    else return NULL;
    const char *digits=p;
    if(!nv_channel_number(&p)||strcmp(p,"-r1")||(beta&&*digits=='0'))return NULL;
    return "https://beta.router.nicx.me";
}
/* The Worker emits this exact compact two-field identity document.
 * No arbitrary JSON keys, duplicate fields, coercion or trailing bytes. */
static inline bool nv_environment_body_matches(const char *environment,const char *body,size_t length){
    const char *expected=NULL;
    if(environment&&!strcmp(environment,"beta"))expected="{\"schema_version\":2,\"environment\":\"beta\"}";
    else if(environment&&!strcmp(environment,"production"))expected="{\"schema_version\":2,\"environment\":\"production\"}";
    return expected&&body&&length==strlen(expected)&&!memcmp(body,expected,length);
}
static inline bool nv_channel_version_matches(const char *path,const char *version) {
    if(!path||!nv_channel_origin(version))return false;
    size_t len=strlen(version);
    int fd=open(path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return false;
    struct stat st;
    char buf[65];
    size_t used=0;
    bool ok=!fstat(fd,&st)&&S_ISREG(st.st_mode)&&st.st_uid==0&&
        (st.st_mode&07777)==0644&&st.st_nlink==1&&st.st_size==(off_t)(len+1);
    while(ok&&used<sizeof buf) {
        ssize_t n=read(fd,buf+used,sizeof buf-used);
        if(n<0&&errno==EINTR)continue;
        if(n<0){ok=false;break;}
        if(!n)break;
        used+=(size_t)n;
    }
    close(fd);
    return ok&&used==len+1&&!memcmp(buf,version,len)&&buf[len]=='\n';
}
#endif
