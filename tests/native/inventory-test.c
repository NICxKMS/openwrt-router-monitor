#define _GNU_SOURCE
#include "inventory.h"
#include "structural.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static struct nv_spool spool;
int main(int argc,char **argv){
    assert(argc==2);
    int root=open(argv[1],O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(root>=0);
    struct nv_inventory i;struct nv_capabilities c;
    nv_inventory_read(root,&i);nv_capabilities_read(root,&i,&c);
    assert(!strcmp(i.agent_version,"2.0.0-fixture"));
    assert(!strcmp(i.model,"JIDU 6111"));
    assert(!strcmp(i.kernel,"6.18.65"));
    assert(!strcmp(i.version,"SNAPSHOT")&&!strcmp(i.target,"qualcommax/be"));
    assert(!i.description[0]&&!i.revision[0]); /* sensitive and duplicate */
    assert(!strcmp(i.source_commit,"0123456789abcdef0123456789abcdef01234567"));
    assert(!i.build_id[0]&&!strcmp(i.radio_profile,"dual-band"));
    assert(i.flags[0]=='y'&&i.flags[1]=='y'&&i.flags[2]=='n'&&!i.flags[3]&&i.flags[4]=='y'&&i.flags[5]=='y'&&i.flags[7]=='y'&&i.flags[8]=='y'&&i.flags[9]=='y');
    assert(c.state[0]==NV_CAP_ACTIVE&&c.state[1]==NV_CAP_ACTIVE&&c.state[2]==NV_CAP_EXPOSED&&c.state[3]==NV_CAP_INACTIVE&&c.state[4]==NV_CAP_ACTIVE&&c.state[5]==NV_CAP_UNAVAILABLE&&c.state[6]==NV_CAP_NOT_COMPILED);
    int fd=openat(root,"spool",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    assert(nv_spool_open(&spool,fd,"12345678-1234-4123-8123-123456789abc","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",true));
    assert(nv_structural_inventory(&spool,&i,&c,1,1000)&&spool.state.count==2);
    assert(nv_structural_inventory(&spool,&i,&c,1,2000)&&spool.state.count==2);
    assert(nv_spool_seal(&spool,"33333333-3333-4333-8333-333333333333",2000,false,2)==NV_SPOOL_STORED);
    char body[NV_BATCH_BYTES];size_t len;assert(nv_spool_read_pending(&spool,body,sizeof body,&len));
    assert(fwrite(body,1,len,stdout)==len&&putchar('\n')!=EOF);
    nv_spool_close(&spool);close(fd);
    assert(!renameat(root,"proc/config.gz",root,"proc/config.good.gz"));
    assert(!renameat(root,"proc/config.bad.gz",root,"proc/config.gz"));
    nv_inventory_read(root,&i);for(size_t k=0;k<NV_KERNEL_FLAGS;k++)assert(!i.flags[k]);
    assert(!unlinkat(root,"proc/config.gz",0));
    nv_inventory_read(root,&i);for(size_t k=0;k<NV_KERNEL_FLAGS;k++)assert(!i.flags[k]);
    assert(!renameat(root,"proc/config.large.gz",root,"proc/config.gz"));
    nv_inventory_read(root,&i);for(size_t k=0;k<NV_KERNEL_FLAGS;k++)assert(!i.flags[k]);
    // A second real source snapshot proves valid build ID and single
    // SLUB_DEBUG=y are positive, not inferred from missing/duplicate input.
    assert(!unlinkat(root,"proc/config.gz",0));
    assert(!renameat(root,"proc/config.positive.gz",root,"proc/config.gz"));
    assert(!unlinkat(root,"rom/etc/jidu6111-build",0));
    assert(!renameat(root,"rom/etc/jidu6111-build.positive",root,"rom/etc/jidu6111-build"));
    nv_inventory_read(root,&i);nv_capabilities_read(root,&i,&c);
    assert(!strcmp(i.build_id,"0123456789abcdef0123456789abcdef"));
    assert(i.flags[3]=='y'&&i.flags[10]=='y'&&c.state[2]==NV_CAP_EXPOSED);
    fd=openat(root,"spool-positive",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);
    assert(nv_spool_open(&spool,fd,"12345678-1234-4123-8123-123456789abc","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",true));
    assert(nv_structural_inventory(&spool,&i,&c,2,3000)&&spool.state.count==2);
    assert(nv_spool_seal(&spool,"44444444-4444-4444-8444-444444444444",4000,false,2)==NV_SPOOL_STORED);
    assert(nv_spool_read_pending(&spool,body,sizeof body,&len));
    assert(fwrite(body,1,len,stdout)==len&&putchar('\n')!=EOF);
    nv_spool_close(&spool);close(fd);
    close(root);return 0;
}
