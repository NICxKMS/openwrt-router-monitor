#define _GNU_SOURCE
#include "clock.h"
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <sys/random.h>

bool nv_uuid(const char *s) {
    if (!s || strlen(s)!=36) return false;
    for (size_t i=0;i<36;i++) {
        unsigned char c=(unsigned char)s[i];
        if (i==8 || i==13 || i==18 || i==23) { if(c!='-')return false; }
        else if (!((c>='0'&&c<='9')||(c>='a'&&c<='f'))) return false;
    }
    return true;
}
static bool decimal(const char *s,uint64_t *out) {
    if (!s || !*s || (*s=='0'&&s[1])) return false;
    uint64_t n=0;
    for (;*s;s++) {
        if (*s<'0'||*s>'9') return false;
        uint64_t d=(uint64_t)(*s-'0');
        if (n>(NV_WIRE_TIME_MAX-d)/10) return false;
        n=n*10+d;
    }
    *out=n;
    return true;
}
bool nv_boot_ms(uint64_t *out) {
    struct timespec t;
    if(!out || clock_gettime(CLOCK_BOOTTIME,&t) || t.tv_sec<0 ||
       t.tv_nsec<0 || t.tv_nsec>=1000000000L ||
       (uint64_t)t.tv_sec>NV_WIRE_TIME_MAX/1000) return false;
    uint64_t n=(uint64_t)t.tv_sec*1000+(uint64_t)t.tv_nsec/1000000;
    if(n>NV_WIRE_TIME_MAX)return false;
    *out=n;
    return true;
}
bool nv_clock_evaluate(const char *first,const char *second,const char *boot,
    uint64_t source_ms,uint64_t before_ms,uint64_t after_ms,uint64_t wall_s,
    struct nv_clock *out) {
    if(!out)return false;
    *out=(struct nv_clock){0};
    if(!first||!second||!nv_uuid(boot)||source_ms>NV_WIRE_TIME_MAX||
       before_ms<source_ms||after_ms<before_ms||after_ms>NV_WIRE_TIME_MAX||
       after_ms-source_ms>1000||wall_s<=1735689600||wall_s>253402300799ULL)return false;
    size_t n=strnlen(first,NV_CLOCK_PROOF_BYTES+1);
    if(n==0||n>NV_CLOCK_PROOF_BYTES||first[n-1]!='\n'||
       strnlen(second,NV_CLOCK_PROOF_BYTES+1)!=n||memcmp(first,second,n))return false;
    char copy[NV_CLOCK_PROOF_BYTES+1];memcpy(copy,first,n+1);copy[n-1]='\0';
    char *parts[4]={copy};
    for(unsigned i=1;i<4;i++){
        char *space=strchr(parts[i-1],' ');
        if(!space)return false;
        *space='\0';parts[i]=space+1;
    }
    uint64_t sync_ms,sync_wall;
    if(strcmp(parts[0],boot)||!nv_uuid(parts[1])||
       !decimal(parts[2],&sync_ms)||!decimal(parts[3],&sync_wall)||
       sync_wall<=1735689600||sync_wall>253402300799ULL||
       source_ms<sync_ms||after_ms-sync_ms>1800000)return false;
    // Both seconds are bounded to year 9999, so signed millisecond
    // differences fit in int64_t without wrap or floating-point rounding.
    int64_t drift=((int64_t)wall_s-(int64_t)sync_wall)*1000-(int64_t)(before_ms-sync_ms);
    if(drift < -2000 || drift > 2000)return false;
    time_t wall=(time_t)wall_s;
    if(wall<0||(uint64_t)wall!=wall_s)return false;
    struct tm utc;char iso[21];
    if(!gmtime_r(&wall,&utc)||strftime(iso,sizeof iso,"%Y-%m-%dT%H:%M:%SZ",&utc)!=20)return false;
    struct nv_clock result={.source_ms=source_ms,.sync_ms=sync_ms,.wall_s=wall_s};
    memcpy(result.epoch,parts[1],37);memcpy(result.observed_at,iso,21);
    *out=result;
    return true;
}
static bool read_proof(const char *path,char out[NV_CLOCK_PROOF_BYTES+1]) {
    int fd=open(path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return false;
    struct stat st;
    bool ok=false;size_t used=0;
    if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_uid!=geteuid()||
       (st.st_mode&022)||st.st_nlink!=1||st.st_size<=0||st.st_size>NV_CLOCK_PROOF_BYTES)goto done;
    while(used<NV_CLOCK_PROOF_BYTES+1){
        ssize_t got=read(fd,out+used,NV_CLOCK_PROOF_BYTES+1-used);
        if(got<0&&errno==EINTR)continue;
        if(got<0)goto done;
        if(!got)break;
        used+=(size_t)got;
    }
    if(!used||used>NV_CLOCK_PROOF_BYTES||memchr(out,0,used))goto done;
    out[used]='\0';ok=true;
done:
    close(fd);return ok;
}
bool nv_clock_at(const char *path,const char *boot,uint64_t source_ms,struct nv_clock *out) {
    if(!out)return false;
    *out=(struct nv_clock){0};
    if(!path)return false;
    char first[NV_CLOCK_PROOF_BYTES+1],second[NV_CLOCK_PROOF_BYTES+1];
    uint64_t before,after;struct timespec wall;
    if(!read_proof(path,first)||!nv_boot_ms(&before)||clock_gettime(CLOCK_REALTIME,&wall)||
       wall.tv_sec<0||!nv_boot_ms(&after)||!read_proof(path,second))return false;
    return nv_clock_evaluate(first,second,boot,source_ms,before,after,(uint64_t)wall.tv_sec,out);
}

bool nv_random_uuid(char out[37]){
    if(!out)return false;
    unsigned char bytes[16];size_t n=0;
    while(n<sizeof bytes){
        ssize_t got=getrandom(bytes+n,sizeof bytes-n,GRND_NONBLOCK);
        if(got<0&&errno==EINTR)continue;
        if(got<=0)return false;
        n+=(size_t)got;
    }
    bytes[6]=(unsigned char)((bytes[6]&15)|64);
    bytes[8]=(unsigned char)((bytes[8]&63)|128);
    static const char hex[]="0123456789abcdef";size_t pos=0;
    for(size_t i=0;i<16;i++){
        if(i==4||i==6||i==8||i==10)out[pos++]='-';
        out[pos++]=hex[bytes[i]>>4];out[pos++]=hex[bytes[i]&15];
    }
    out[pos]=0;return true;
}
