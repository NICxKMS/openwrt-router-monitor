#define _GNU_SOURCE
#include "config.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static const char main_text[]="config telemetry 'main'\n option enabled '1'\n option protocol_version '2'\n option endpoint 'https://fixture.invalid'\n option device_id '12345678-1234-4123-8123-123456789abc'\n";
static const char one[]="config uplink 'first'\n option interface 'wan'\n option scope_id 'uplink:11111111111111111111111111111111'\n";
static const char second[]="config uplink 'second'\n option interface 'backup'\n option scope_id 'uplink:22222222222222222222222222222222'\n";
static const char *const bad[]={
 "config uplink 'bad'\n option interface 'wan'\n option scope_id 'uplink:33333333333333333333333333333333'\n",
 "config uplink 'bad'\n option interface 'other'\n option scope_id 'uplink:11111111111111111111111111111111'\n",
 "config uplink 'bad'\n option interface 'lan'\n option scope_id 'uplink:33333333333333333333333333333333'\n",
 "config uplink 'bad'\n option interface '../wan'\n option scope_id 'uplink:33333333333333333333333333333333'\n",
 "config uplink 'bad'\n option interface 'other'\n option scope_id 'uplink:ABCDEF33333333333333333333333333'\n",
 "config uplink 'bad'\n list interface 'other'\n option scope_id 'uplink:33333333333333333333333333333333'\n",
 "config uplink 'bad'\n option interface 'other'\n"
};
static void test(int fd,const char *dir,const char *mode,const char *rows,bool valid,size_t count){
    char text[4096];int n=snprintf(text,sizeof text,"%s%s%s",main_text,mode,rows);assert(n>0&&(size_t)n<sizeof text);
    int f=openat(fd,"nicx-telemetry",O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC,0600);
    assert(f>=0&&write(f,text,(size_t)n)==n&&!close(f));
    struct nv_configuration config,prior;memset(&config,0xa5,sizeof config);memcpy(&prior,&config,sizeof config);
    assert(nv_load_configuration(dir,&config)==valid);
    if(valid)assert(config.local.uplinks.count==count&&config.local.uplinks.enabled==(!strcmp(mode," option uplink_scopes_enabled '1'\n")));
    else assert(!memcmp(&config,&prior,sizeof config));
}
int main(void){
    char path[]="/dev/shm/nicx-uplink-config.XXXXXX";assert(mkdtemp(path));
    int fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    const char on[]=" option uplink_scopes_enabled '1'\n";char rows[3072];
    test(fd,path,"",one,true,0);test(fd,path,on,"",true,0);test(fd,path,on,one,true,1);
    assert(snprintf(rows,sizeof rows,"%s%s",one,second)>0);test(fd,path,on,rows,true,2);
    for(size_t i=0;i<sizeof bad/sizeof bad[0];i++){
        assert(snprintf(rows,sizeof rows,"%s%s",one,bad[i])>0);test(fd,path,on,rows,false,0);
    }
    assert(snprintf(rows,sizeof rows,"%s%s",one,second)>0);
    for(unsigned i=3;i<=5;i++){
        size_t used=strlen(rows);int n=snprintf(rows+used,sizeof rows-used,"config uplink 'extra%u'\n option interface 'wan%u'\n option scope_id 'uplink:%032u'\n",i,i,i);
        assert(n>0&&(size_t)n<sizeof rows-used);
    }
    test(fd,path,on,rows,false,0);
    test(fd,path," option uplink_scopes_enabled '2'\n",one,false,0);
    assert(!unlinkat(fd,"nicx-telemetry",0)&&!close(fd)&&!rmdir(path));
    puts("PASS committed uplink config legacy/explicit empty/membership, 9 invalid configurations, atomic refusal");
}
