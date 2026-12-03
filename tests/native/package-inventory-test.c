#define _GNU_SOURCE
#include "package-inventory.h"
#include <assert.h>
#include <fcntl.h>
#include <json-c/json.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static char path[256],replacement[256];
/* Test-only linker wrapper: replace the synthetic file after the complete
 * descriptor read, before the final path-generation check. */
static bool replace_at_check;
int __real_lstat(const char *name,struct stat *st);
int __wrap_lstat(const char *name,struct stat *st){
    if(replace_at_check&&!strcmp(name,path)){
        replace_at_check=false;
        assert(!rename(replacement,path));
    }
    return __real_lstat(name,st);
}
static void input(const char *s){
    FILE *f=fopen(path,"w");assert(f&&fputs(s,f)>=0&&!fclose(f));
}
static struct json_object *capture(const char *status){
    struct nv_diag_reply r;
    assert(nv_package_inventory_capture(path,&r)&&r.length==strlen(r.snapshot));
    assert(r.length<=12000);
    size_t cost=r.length;
    for(size_t i=0;i<r.length;i++)if(r.snapshot[i]==','||r.snapshot[i]==':')cost++;
    assert(cost<=11000);
    struct json_object *o=json_tokener_parse(r.snapshot),*v;
    assert(o&&json_object_object_get_ex(o,"status",&v)&&!strcmp(json_object_get_string(v),status));
    if(!strcmp(status,"unavailable_or_oversize"))assert(json_object_object_length(o)==1);
    else{
        struct json_object *a,*b;
        assert(json_object_object_get_ex(o,"started_uptime_s",&a)&&json_object_object_get_ex(o,"finished_uptime_s",&b));
        assert(json_object_get_double(a)<=json_object_get_double(b));
    }
    return o;
}
static void check(const char *status,unsigned total,unsigned count){
    struct json_object *o=capture(status),*a,*t;
    assert(json_object_object_get_ex(o,"total_rows",&t)&&json_object_get_int(t)==(int)total);
    assert(json_object_object_get_ex(o,"rows",&a)&&json_object_array_length(a)==count);
    const char *prior="";
    for(unsigned i=0;i<count;i++){
        struct json_object *r=json_object_array_get_idx(a,i),*name,*version;
        assert(json_object_object_length(r)==2&&json_object_object_get_ex(r,"name",&name)&&json_object_object_get_ex(r,"version",&version));
        const char *s=json_object_get_string(name);
        assert(strcmp(prior,s)<0);prior=s;
    }
    json_object_put(o);
}
static void bad(const char *s){
    input(s);json_object_put(capture("unavailable_or_oversize"));
}
static void many(unsigned count,bool wide){
    FILE *f=fopen(path,"w");assert(f);
    for(unsigned i=count;i>0;i--){
        assert(fprintf(f,"P:pkg-%04u%s\nV:%s\nT:ignored fixture description\n\n",i,
            wide?"-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ":"",wide?"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789":"1-r1")>0);
    }
    assert(!fclose(f));
}
int main(void){
    char dir[]="/tmp/nicx-pkg-test.XXXXXX";assert(mkdtemp(dir));
    int n=snprintf(path,sizeof path,"%s/installed",dir);assert(n>0&&(size_t)n<sizeof path);
    input("P:busybox\nV:1.37.0-r1\nT:fixture description\n\nP:base-files\nV:2:1-r1\n");
    check("observed",2,2);
    input("");check("observed",0,0);
    input("P:good\nV:1\n\nP:bad label\nV:1\n\nP:other\nV:1.2.3.4\n");
    check("observed_partial",3,1);
    bad("P:same\nV:1\n\nP:same\nV:2\n");
    bad("P:missing\n");bad("P:one\nP:two\nV:1\n");bad("P:truncated\nV:1");
    many(300,false);check("observed_partial",300,256);
    many(1024,false);check("observed_partial",1024,256);
    n=snprintf(replacement,sizeof replacement,"%s/replacement",dir);
    assert(n>0&&(size_t)n<sizeof replacement);
    FILE *next=fopen(replacement,"w");assert(next&&fputs("P:replacement\nV:1\n",next)>=0&&!fclose(next));
    input("P:original\nV:1\n");replace_at_check=true;
    json_object_put(capture("unavailable_or_oversize"));assert(!replace_at_check);
    check("observed",1,1);
    FILE *nul=fopen(path,"w");assert(nul);
    assert(fputs("P:valid\nV:1",nul)>=0&&fputc(0,nul)!=EOF&&fputs("\n",nul)>=0&&!fclose(nul));
    json_object_put(capture("unavailable_or_oversize"));
    many(1025,false);json_object_put(capture("unavailable_or_oversize"));
    many(200,true);
    struct json_object *o=capture("observed_partial"),*rows;
    assert(json_object_object_get_ex(o,"rows",&rows)&&json_object_array_length(rows)>0&&json_object_array_length(rows)<200);
    json_object_put(o);
    FILE *f=fopen(path,"w");assert(f);
    for(unsigned i=0;i<4097;i++)assert(fputc('x',f)!=EOF);
    assert(!fclose(f));json_object_put(capture("unavailable_or_oversize"));
    int fd=open(path,O_WRONLY);assert(fd>=0&&!ftruncate(fd,4194305)&&!close(fd));
    json_object_put(capture("unavailable_or_oversize"));
    assert(!unlink(path));json_object_put(capture("unavailable_or_oversize"));
    assert(!mkfifo(path,0600));json_object_put(capture("unavailable_or_oversize"));assert(!unlink(path));
    assert(!symlink("missing",path));json_object_put(capture("unavailable_or_oversize"));assert(!unlink(path)&&!rmdir(dir));
    puts("PASS bounded installed-package inventory: complete/partial/empty, stable sorting, privacy omission, record/line/source/byte limits, source replacement and unavailable");
    return 0;
}
