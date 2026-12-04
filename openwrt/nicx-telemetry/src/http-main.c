#define _GNU_SOURCE
#include "http-protocol.h"
#include "release-channel.h"
#include <curl/curl.h>
#include <zlib.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <stddef.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <unistd.h>

/* A synchronous resolver is present in the signed OpenWrt libcurl.
 * All DNS/TLS/compression runs in this supervised child, not uloop. */
struct response {
    struct nv_http_reply head;
    char body[NV_RECEIPT_BYTES];
    size_t headers;
    bool limited,retry_seen,retry_invalid,hint_seen,hint_invalid;
};
static char payload[NV_BATCH_BYTES],inline_body[NV_HTTP_INLINE_BYTES];
static struct response response;
static size_t receive(char *p,size_t size,size_t n,void *arg){
    struct response *r=arg;
    if(size&&n>SIZE_MAX/size){r->limited=true;return 0;}
    size_t len=size*n;
    if(len>sizeof r->body-r->head.length){r->limited=true;return 0;}
    memcpy(r->body+r->head.length,p,len);r->head.length+=(uint32_t)len;return len;
}
static size_t headers(char *p,size_t size,size_t n,void *arg){
    struct response *r=arg;
    if(size&&n>SIZE_MAX/size){r->limited=true;return 0;}
    size_t len=size*n;
    if(len>16384-r->headers){r->limited=true;return 0;}
    r->headers+=len;
    // Reset response-specific fields on interim HTTP status blocks.
    if(len>=5&&!memcmp(p,"HTTP/",5)){r->retry_seen=false;r->retry_invalid=false;r->head.retry_after=0;r->hint_seen=r->hint_invalid=false;r->head.diagnostic_hint=NV_HINT_UNKNOWN;}
    if(len>=12&&!strncasecmp(p,"Retry-After:",12)){
        if(r->retry_seen)r->retry_invalid=true;
        r->retry_seen=true;size_t i=12,end=len;
        while(i<end&&(p[i]==' '||p[i]=='\t'))i++;
        while(end>i&&(p[end-1]==' '||p[end-1]=='\t'||p[end-1]=='\r'||p[end-1]=='\n'))end--;
        uint32_t value=0;
        if(i==end)r->retry_invalid=true;
        for(;i<end;i++){
            if(p[i]<'0'||p[i]>'9'){r->retry_invalid=true;break;}
            unsigned digit=(unsigned)(p[i]-'0');
            value=value>NV_HTTP_RETRY_MAX/10?NV_HTTP_RETRY_MAX:value*10+digit;
            if(value>NV_HTTP_RETRY_MAX)value=NV_HTTP_RETRY_MAX;
        }
        r->head.retry_after=value;
    }
    if(len>=26&&!strncasecmp(p,"X-Nicx-Diagnostic-Pending:",26)){
        if(r->hint_seen)r->hint_invalid=true;
        r->hint_seen=true;size_t i=26,end=len;
        while(i<end&&(p[i]==' '||p[i]=='\t'))i++;
        while(end>i&&(p[end-1]==' '||p[end-1]=='\t'||p[end-1]=='\r'||p[end-1]=='\n'))end--;
        if(end-i!=1||(p[i]!='0'&&p[i]!='1'))r->hint_invalid=true;
        else r->head.diagnostic_hint=p[i]=='1'?NV_HINT_PENDING:NV_HINT_EMPTY;
    }
    return len;
}
/* zlib's own work area belongs to the same RAM-state budget. A fixed
 * monotonic arena caps it even if a future zlib version asks for more.
 * Compression failure always falls back to the unchanged plain body. */
#define GZIP_WORK_BYTES (160u*1024u)
struct gzip_work {unsigned char *data;size_t used;};
static voidpf gzip_alloc(voidpf opaque,uInt count,uInt size){
    struct gzip_work *w=opaque;
    if(size&&count>SIZE_MAX/size)return Z_NULL;
    size_t n=(size_t)count*size,align=_Alignof(max_align_t);
    size_t start=(w->used+align-1)/align*align;
    if(start>GZIP_WORK_BYTES||n>GZIP_WORK_BYTES-start)return Z_NULL;
    if(!w->data){w->data=malloc(GZIP_WORK_BYTES);if(!w->data)return Z_NULL;}
    void *p=w->data+start;memset(p,0,n);w->used=start+n;return p;
}
static void gzip_free(voidpf opaque,voidpf address){(void)opaque;(void)address;}
/* Read exactly the requested bytes, even on short reads. File offsets
 * stay independent of the sending process's descriptor offset. */
static bool read_exact(int fd,char *out,size_t len,size_t offset){
    size_t used=0;
    while(used<len){
        ssize_t n=pread(fd,out+used,len-used,(off_t)(offset+used));
        if(n<0&&errno==EINTR)continue;
        if(n<=0)return false;
        used+=(size_t)n;
    }
    return true;
}
/* No second full plain-body buffer: file input is streamed into the
 * compressor. The CRC covers the exact bytes passed to zlib. A failed
 * or nonbeneficial compression is followed by a fresh verified read.
 * Inline input is bounded separately by the private IPC contract. */
static size_t compress_body(const struct nv_http_request *r,int fd){
    size_t len=r->length;
    if(len<1024)return 0;
    struct gzip_work w={0};
    z_stream z={.zalloc=gzip_alloc,.zfree=gzip_free,.opaque=&w};
    if(deflateInit2(&z,Z_BEST_SPEED,Z_DEFLATED,12+16,3,Z_DEFAULT_STRATEGY)!=Z_OK){free(w.data);return 0;}
    z.next_out=(Bytef *)payload;z.avail_out=(uInt)len;
    char chunk[4096];size_t offset=0;uLong crc=crc32(0,Z_NULL,0);
    int rc=Z_OK;
    while(offset<len&&rc==Z_OK&&z.avail_out){
        size_t n=len-offset;
        if(n>sizeof chunk)n=sizeof chunk;
        const char *input=chunk;
        if(fd>=0){
            if(!read_exact(fd,chunk,n,offset)){rc=Z_DATA_ERROR;break;}
            crc=crc32(crc,(const Bytef *)input,(uInt)n);
        }else input=inline_body+offset;
        z.next_in=(Bytef *)(void *)input;z.avail_in=(uInt)n;
        offset+=n;
        rc=deflate(&z,offset==len?Z_FINISH:Z_NO_FLUSH);
        if(z.avail_in){rc=Z_BUF_ERROR;break;}
    }
    size_t n=(size_t)z.total_out;
    deflateEnd(&z);free(w.data);nv_secret_clear(chunk,sizeof chunk);
    return rc==Z_STREAM_END&&offset==len&&n<len&&(fd<0||(uint32_t)crc==r->body_crc)?n:0;
}
static void free_headers(struct curl_slist *h){
    for(struct curl_slist *p=h;p;p=p->next)if(p->data)nv_secret_clear(p->data,strlen(p->data));
    curl_slist_free_all(h);
}
static bool append(struct curl_slist **h,const char *s){
    struct curl_slist *next=curl_slist_append(*h,s);
    if(!next)return false;
    *h=next;return true;
}
static void transfer(CURL *e,const struct nv_http_request *r,int fd,const char *ca,struct curl_slist *fixture){
    memset(&response,0,sizeof response);response.head.id=r->id;response.head.error=NV_HTTP_LOCAL;
    char url[NV_ORIGIN_BYTES+64],auth[NV_TOKEN_BYTES+32];
    struct curl_slist *h=NULL;
    int a=snprintf(auth,sizeof auth,"Authorization: Bearer %s",r->credential.token);
    int u=snprintf(url,sizeof url,"%s/api/v2/%s",r->credential.origin,nv_route_path(r->route));
    if(a<0||(size_t)a>=sizeof auth||u<0||(size_t)u>=sizeof url)goto done;
    size_t zipped=r->gzip?compress_body(r,fd):0;
    if(!zipped&&fd>=0&&(!read_exact(fd,payload,r->length,0)||
       (uint32_t)crc32(0,(const Bytef *)payload,r->length)!=r->body_crc))goto done;
    // No descriptor remains open during DNS/TLS or HTTP. The verified
    // bytes are now in our private payload buffer.
    if(fd>=0){close(fd);fd=-1;}
    const char *data=zipped||r->file_body?payload:inline_body;
    response.head.gzip=zipped!=0;
    if(!append(&h,auth)||!append(&h,zipped?"Content-Type: application/gzip":"Content-Type: application/json")||
       !append(&h,"Expect:")||!append(&h,"Accept: application/json")||
       (r->want_hint&&!append(&h,"X-Nicx-Diagnostics: 1")))goto done;
    nv_secret_clear(auth,sizeof auth);
    curl_easy_reset(e); // retains the connection/DNS cache but not request options
#define SET(k,v) do{if(curl_easy_setopt(e,k,v)!=CURLE_OK)goto done;}while(0)
    SET(CURLOPT_URL,url);
    SET(CURLOPT_PROTOCOLS_STR,"https");
    SET(CURLOPT_REDIR_PROTOCOLS_STR,"https");
    SET(CURLOPT_FOLLOWLOCATION,0L);
    SET(CURLOPT_MAXREDIRS,0L);
    SET(CURLOPT_PROXY,"");
    SET(CURLOPT_NOPROXY,"*");
    SET(CURLOPT_SSL_VERIFYPEER,1L);
    SET(CURLOPT_SSL_VERIFYHOST,2L);
    SET(CURLOPT_SSLVERSION,(long)CURL_SSLVERSION_TLSv1_2);
    SET(CURLOPT_NOSIGNAL,1L);
    SET(CURLOPT_HTTP_VERSION,(long)CURL_HTTP_VERSION_1_1);
    SET(CURLOPT_CONNECTTIMEOUT_MS,8000L);
    SET(CURLOPT_TIMEOUT_MS,20000L);
    SET(CURLOPT_MAXCONNECTS,1L);
    SET(CURLOPT_TCP_KEEPALIVE,1L);
    SET(CURLOPT_HTTPHEADER,h);
    SET(CURLOPT_POST,1L);
    SET(CURLOPT_POSTFIELDS,data);
    SET(CURLOPT_POSTFIELDSIZE,(long)(zipped?zipped:r->length));
    SET(CURLOPT_WRITEFUNCTION,receive);
    SET(CURLOPT_WRITEDATA,&response);
    SET(CURLOPT_HEADERFUNCTION,headers);
    SET(CURLOPT_HEADERDATA,&response);
    if(ca)SET(CURLOPT_CAINFO,ca);
    if(fixture)SET(CURLOPT_CONNECT_TO,fixture);
#undef SET
    CURLcode rc=curl_easy_perform(e);
    long status=0,connections=0;
    if(rc!=CURLE_OK){
        response.head.error=response.limited?NV_HTTP_LIMIT:NV_HTTP_NETWORK;goto done;
    }
    if(curl_easy_getinfo(e,CURLINFO_RESPONSE_CODE,&status)!=CURLE_OK||status<100||status>599||
       curl_easy_getinfo(e,CURLINFO_NUM_CONNECTS,&connections)!=CURLE_OK||connections<0||connections>UINT32_MAX)goto done;
    response.head.error=NV_HTTP_OK;response.head.status=(uint32_t)status;response.head.connections=(uint32_t)connections;
    if(response.retry_invalid)response.head.retry_after=0;
    if(!r->want_hint||status!=200||response.hint_invalid)response.head.diagnostic_hint=NV_HINT_UNKNOWN;
done:
    if(fd>=0)close(fd);
    curl_easy_reset(e);free_headers(h);nv_secret_clear(auth,sizeof auth);
    if(response.head.error!=NV_HTTP_OK){response.head.status=0;response.head.length=0;response.head.retry_after=0;response.head.diagnostic_hint=NV_HINT_UNKNOWN;}
}
static bool send_reply(int fd){
    struct iovec iov[]={{&response.head,sizeof response.head},{response.body,response.head.length}};
    struct msghdr msg={.msg_iov=iov,.msg_iovlen=2};
    ssize_t n;
    do{n=sendmsg(fd,&msg,MSG_NOSIGNAL);}while(n<0&&errno==EINTR);
    return n==(ssize_t)(sizeof response.head+response.head.length);
}
/* Receive exactly one descriptor when requested, closing every extra
 * descriptor even on malformed or truncated ancillary data. The peer
 * cannot turn an inline control request into an arbitrary file read. */
static int body_descriptor(struct msghdr *msg,bool *valid){
    int fd=-1;*valid=!(msg->msg_flags&(MSG_TRUNC|MSG_CTRUNC));
    if(!msg->msg_controllen)return fd;
    // The fixed CMSG_SPACE(sizeof(int)) receive buffer cannot hold two
    // headers. It may fit two descriptors because of alignment padding.
    struct cmsghdr *c=CMSG_FIRSTHDR(msg);
    if(!c||msg->msg_controllen>CMSG_SPACE(sizeof(int))||
       c->cmsg_len<CMSG_LEN(0)||c->cmsg_len>msg->msg_controllen||
       c->cmsg_level!=SOL_SOCKET||c->cmsg_type!=SCM_RIGHTS){
        *valid=false;return -1;
    }
    size_t bytes=c->cmsg_len-CMSG_LEN(0);
    if(bytes!=sizeof(int))*valid=false;
    for(size_t i=0;i<bytes/sizeof(int);i++){
        int received;memcpy(&received,CMSG_DATA(c)+i*sizeof(int),sizeof received);
        if(!i)fd=received;else close(received);
    }
    if(!*valid&&fd>=0){close(fd);fd=-1;}
    return fd;
}
static bool body_extent(int fd,const struct nv_http_request *r){
    struct stat st;struct statfs fs;long page=sysconf(_SC_PAGESIZE);
    int flags=fcntl(fd,F_GETFL);
    if(flags<0||(flags&O_ACCMODE)!=O_RDONLY||page<4096||page>65536||
       fstatfs(fd,&fs)||fs.f_type!=0x01021994L||fstat(fd,&st)||!S_ISREG(st.st_mode)||
       st.st_uid!=geteuid()||(st.st_mode&0777)!=0600||st.st_nlink!=1||
       st.st_size!=(off_t)r->length||st.st_blocks<0||
       (uint64_t)st.st_blocks>((r->length+(size_t)page-1)/(size_t)page*(size_t)page)/512u)return false;
    return true;
}
#ifndef NV_HTTP_FIXTURE
/* Independent token-free GET. No authenticated IPC, arbitrary URL, proxy,
 * redirects, ambient credentials or local credential file access. */
struct identity_body {char bytes[128];size_t used;};
static size_t identity_receive(char *p,size_t size,size_t n,void *arg){
    struct identity_body *body=arg;
    if(size&&n>SIZE_MAX/size)return 0;
    size_t len=size*n;
    if(len>sizeof body->bytes-body->used)return 0;
    memcpy(body->bytes+body->used,p,len);body->used+=len;return len;
}
static int environment_probe(const char *environment){
    const char *url=NULL;
    if(!strcmp(environment,"beta"))url="https://beta.router.nicx.me/api/v2/environment";
    else if(!strcmp(environment,"production"))url="https://router.nicx.me/api/v2/environment";
    else return 2;
    if(curl_global_init(CURL_GLOBAL_DEFAULT)!=CURLE_OK)return 2;
    CURL *e=curl_easy_init();
    if(!e){curl_global_cleanup();return 2;}
    struct identity_body body={0};
    memset(&response,0,sizeof response);
    int result=1;
#define SET_ID(k,v) do{if(curl_easy_setopt(e,k,v)!=CURLE_OK)goto done;}while(0)
    SET_ID(CURLOPT_URL,url);
    SET_ID(CURLOPT_HTTPGET,1L);
    SET_ID(CURLOPT_PROTOCOLS_STR,"https");
    SET_ID(CURLOPT_REDIR_PROTOCOLS_STR,"https");
    SET_ID(CURLOPT_FOLLOWLOCATION,0L);
    SET_ID(CURLOPT_MAXREDIRS,0L);
    SET_ID(CURLOPT_PROXY,"");
    SET_ID(CURLOPT_NOPROXY,"*");
    SET_ID(CURLOPT_NETRC,(long)CURL_NETRC_IGNORED);
    SET_ID(CURLOPT_SSL_VERIFYPEER,1L);
    SET_ID(CURLOPT_SSL_VERIFYHOST,2L);
    SET_ID(CURLOPT_SSLVERSION,(long)CURL_SSLVERSION_TLSv1_2);
    SET_ID(CURLOPT_NOSIGNAL,1L);
    SET_ID(CURLOPT_CONNECTTIMEOUT_MS,5000L);
    SET_ID(CURLOPT_TIMEOUT_MS,10000L);
    SET_ID(CURLOPT_MAXFILESIZE_LARGE,(curl_off_t)sizeof body.bytes);
    SET_ID(CURLOPT_WRITEFUNCTION,identity_receive);
    SET_ID(CURLOPT_WRITEDATA,&body);
    SET_ID(CURLOPT_HEADERFUNCTION,headers);
    SET_ID(CURLOPT_HEADERDATA,&response);
#undef SET_ID
    long status=0;
    if(curl_easy_perform(e)==CURLE_OK&&
       curl_easy_getinfo(e,CURLINFO_RESPONSE_CODE,&status)==CURLE_OK&&status==200&&
       !response.limited&&nv_environment_body_matches(environment,body.bytes,body.used)&&
       write(STDOUT_FILENO,"1",1)==1)result=0;
done:
    curl_easy_cleanup(e);curl_global_cleanup();return result;
}
#endif
int main(int argc,char **argv){
    const char *ca=NULL;struct curl_slist *fixture=NULL;
#ifdef NV_HTTP_FIXTURE
    if(argc==3){ca=argv[1];if(!append(&fixture,argv[2]))return 2;}
    else return 2;
#else
    if(argc==3&&!strcmp(argv[1],"--environment"))return environment_probe(argv[2]);
    if(argc!=1)return 2;
#endif
    if(curl_global_init(CURL_GLOBAL_DEFAULT)!=CURLE_OK){curl_slist_free_all(fixture);return 2;}
    CURL *e=curl_easy_init();if(!e){curl_global_cleanup();curl_slist_free_all(fixture);return 2;}
    int result=0;
    for(;;){
        struct nv_http_request r={0};
        struct iovec iov[]={{&r,sizeof r},{inline_body,sizeof inline_body}};
        union {struct cmsghdr align;unsigned char bytes[CMSG_SPACE(sizeof(int))];} control={0};
        struct msghdr msg={.msg_iov=iov,.msg_iovlen=2,.msg_control=control.bytes,.msg_controllen=sizeof control.bytes};
        ssize_t n;do{n=recvmsg(3,&msg,MSG_CMSG_CLOEXEC);}while(n<0&&errno==EINTR);
        if(n<0){result=2;break;}
        bool valid;int fd=body_descriptor(&msg,&valid);
        if(!n){if(fd>=0)close(fd);break;}
        if(!valid||!nv_http_request_valid(&r)||(fd>=0)!=(r.file_body!=0)||
           n!=(ssize_t)(sizeof r+(r.file_body?0:r.length))){
            if(fd>=0)close(fd);
            nv_secret_clear(&r,sizeof r);result=2;break;
        }
        if(fd>=0){
            if(!body_extent(fd,&r)){
                close(fd);memset(&response,0,sizeof response);response.head.id=r.id;response.head.error=NV_HTTP_LOCAL;
            }else transfer(e,&r,fd,ca,fixture);
        }else transfer(e,&r,-1,ca,fixture);
        nv_secret_clear(&r,sizeof r);nv_secret_clear(payload,sizeof payload);nv_secret_clear(inline_body,sizeof inline_body);
        bool sent=send_reply(3);nv_secret_clear(&response,sizeof response);
        if(!sent){result=2;break;}
    }
    curl_easy_cleanup(e);curl_global_cleanup();curl_slist_free_all(fixture);
    return result;
}
