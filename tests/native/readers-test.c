#define _GNU_SOURCE
#include "readers.h"
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static void file(int fd,const char *name,const char *text){
    int f=openat(fd,name,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);
    assert(f>=0);size_t n=strlen(text);assert(write(f,text,n)==(ssize_t)n);assert(!close(f));
}
static int link_dir(int root,const char *name,const char *index){
    assert(!mkdirat(root,name,0700));
    int d=openat(root,name,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(d>=0);
    file(d,"ifindex",index);file(d,"iflink",index);file(d,"carrier_changes","3\n");
    assert(!mkdirat(d,"statistics",0700));
    int s=openat(d,"statistics",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(s>=0);
    file(s,"rx_bytes","18446744073709551615\n");file(s,"tx_bytes","0\n");
    assert(!close(s));return d;
}
static void cleanup_link(int root,int d,const char *name){
    int s=openat(d,"statistics",O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(s>=0);
    assert(!unlinkat(s,"rx_bytes",0)&&!unlinkat(s,"tx_bytes",0)&&!close(s));
    assert(!unlinkat(d,"statistics",AT_REMOVEDIR)&&!unlinkat(d,"ifindex",0)&&
      !unlinkat(d,"iflink",0)&&!unlinkat(d,"carrier_changes",0)&&!close(d)&&!unlinkat(root,name,AT_REMOVEDIR));
}
int main(void){
    char path[]="/tmp/nicx-read-test.XXXXXX";assert(mkdtemp(path));
    int d=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(d>=0);
    file(d,"stat","cpu 1 2 3 4 5 6 7 8 0 0\ncpu0 1 2 3 4 5 6 7 8 0 0\n");
    file(d,"loadavg","0.15 0.22 0.11 1/20 100\n");
    file(d,"meminfo","MemTotal: 100 kB\nMemAvailable: 20 kB\n");
    file(d,"temp","42000\n");
    file(d,"short","1234");size_t len=99;char scratch[1024];
    assert(nv_read_at(d,"short",scratch,4,&len)&&len==4);
    len=99;assert(!nv_read_at(d,"short",scratch,3,&len)&&len==99);
    assert(!symlinkat("short",d,"sym"));assert(!nv_read_at(d,"sym",scratch,sizeof scratch,&len));
    assert(!mkfifoat(d,"fifo",0600));assert(!nv_read_at(d,"fifo",scratch,sizeof scratch,&len));
    assert(!nv_read_at(d,"../etc/passwd",scratch,sizeof scratch,&len));
    struct nv_cpu_capture c;
    assert(nv_capture_cpu(d,scratch,sizeof scratch,&c)&&c.stat_valid&&c.load_valid&&c.stat.source_ms==c.source_ms);
    int statfile=openat(d,"stat",O_WRONLY|O_TRUNC|O_CLOEXEC);assert(statfile>=0);
    const char partial[]="cpu 1 2 3 4 5 6 7 8 0 0\ncpu0 1 2 3 4 5 6 7 8 0 0\ncpu1 malformed 2 3 4 5 6 7 8 0 0\n";
    assert(write(statfile,partial,sizeof partial-1)==(ssize_t)(sizeof partial-1)&&!close(statfile));
    assert(nv_capture_cpu(d,scratch,sizeof scratch,&c)&&c.stat_valid&&c.stat.incomplete&&c.stat.count==2&&c.load_valid);
    statfile=openat(d,"stat",O_WRONLY|O_TRUNC|O_CLOEXEC);assert(statfile>=0);
    const char restored[]="cpu 2 2 3 4 5 6 7 8 0 0\ncpu0 2 2 3 4 5 6 7 8 0 0\ncpu1 2 2 3 4 5 6 7 8 0 0\n";
    assert(write(statfile,restored,sizeof restored-1)==(ssize_t)(sizeof restored-1)&&!close(statfile));
    assert(nv_capture_cpu(d,scratch,sizeof scratch,&c)&&c.stat_valid&&!c.stat.incomplete&&c.stat.count==3&&c.load_valid);
    assert(!unlinkat(d,"stat",0));
    assert(nv_capture_cpu(d,scratch,sizeof scratch,&c)&&!c.stat_valid&&c.load_valid);
    struct nv_memory m;uint64_t source;bool valid;
    assert(nv_capture_memory(d,scratch,sizeof scratch,&source,&m,&valid)&&valid&&m.value[NV_MEM_AVAILABLE]==20);
    double temp;assert(nv_capture_temperature(d,&source,&temp,&valid)&&valid&&temp==42);
    int a=link_dir(d,"eth0","1\n"),b=link_dir(d,"usb0","2\n");
    struct nv_link_selection sels[]={{NV_WAN,"eth0"},{NV_USBWAN,"usb0"}};
    struct nv_links links;
    assert(nv_capture_links(d,sels,2,true,&links)&&links.count==2&&links.discovery_complete);
    assert(links.rows[0].rx==UINT64_MAX&&links.rows[0].iflink_known&&links.rows[0].carrier_known);
    memcpy(sels[1].name,"eth0",5);
    assert(nv_capture_links(d,sels,2,true,&links)&&links.count==0&&!links.discovery_complete);
    // Two different names can still identify the same kernel device.
    memcpy(sels[1].name,"usb0",5);
    int idx=openat(b,"ifindex",O_WRONLY|O_TRUNC|O_CLOEXEC);assert(idx>=0);
    assert(write(idx,"1\n",2)==2&&!close(idx));
    assert(nv_capture_links(d,sels,2,true,&links)&&links.count==0&&!links.discovery_complete);
    // A known duplicate role is ambiguous even when one source fails.
    const struct nv_link_selection repeated[]={{NV_WAN,"eth0"},{NV_WAN,"gone"}};
    assert(nv_capture_links(d,repeated,2,true,&links)&&links.count==0&&!links.discovery_complete);
    const struct nv_link_selection invalid={NV_WAN,"../eth0"};
    assert(!nv_capture_links(d,&invalid,1,true,&links));
    memcpy(sels[1].name,"gone",5);
    assert(nv_capture_links(d,sels,2,true,&links)&&links.count==1&&!links.discovery_complete);
    cleanup_link(d,a,"eth0");cleanup_link(d,b,"usb0");
    file(d,"nf_conntrack_count","0\n");
    file(d,"nf_conntrack_max","65536\n");
    struct nv_conntrack ct;
    struct nv_offload off={NV_ON,NV_UNKNOWN};
    assert(nv_capture_conntrack(d,off,&source,&ct)&&ct.count_valid&&ct.count==0&&ct.max_valid&&ct.max==65536);
    assert(ct.offload.software==NV_ON&&ct.offload.hardware==NV_UNKNOWN);
    assert(!unlinkat(d,"nf_conntrack_count",0));
    assert(nv_capture_conntrack(d,off,&source,&ct)&&!ct.count_valid&&ct.max_valid);
    file(d,"nf_conntrack_count","18446744073709551615\n");
    assert(nv_capture_conntrack(d,off,&source,&ct)&&!ct.count_valid&&ct.max_valid);
    assert(!unlinkat(d,"nf_conntrack_count",0)&&!unlinkat(d,"nf_conntrack_max",0));
    assert(nv_capture_conntrack(d,off,&source,&ct)&&!ct.count_valid&&!ct.max_valid);
    struct nv_filesystems fs;
    assert(nv_capture_filesystems(-1,d,&source,&fs)&&!fs.overlay.valid&&fs.tmp.valid);
    assert(fs.tmp.used_kb<=fs.tmp.total_kb&&fs.tmp.available_kb<=fs.tmp.total_kb);
    assert(nv_capture_filesystems(-1,-1,&source,&fs)&&!fs.overlay.valid&&!fs.tmp.valid);
    struct nv_volume vol;
    assert(nv_volume_from_blocks(100,30,20,4096,&vol)&&vol.total_kb==400&&vol.used_kb==280&&vol.available_kb==80);
    assert(nv_volume_from_blocks(3,1,1,512,&vol)&&vol.total_kb==2&&vol.used_kb==1&&vol.available_kb==1);
    assert(!nv_volume_from_blocks(1,2,0,4096,&vol));
    assert(!nv_volume_from_blocks(1,1,2,4096,&vol));
    assert(!nv_volume_from_blocks(UINT64_MAX,0,0,4096,&vol));
    assert(!nv_volume_from_blocks(1,0,0,0,&vol));

    const char *files[]={"loadavg","meminfo","temp","short","sym","fifo"};
    for(size_t i=0;i<sizeof files/sizeof files[0];i++)assert(!unlinkat(d,files[i],0));
    assert(!close(d)&&!rmdir(path));
    // Real Linux sysfs scalar pseudo-files advertise page-sized st_size.
    // Reading host loopback is safe, read-only and never uploads data.
    int net=open("/sys/class/net",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    assert(net>=0);
    const struct nv_link_selection lo={NV_LAN,"lo"};
    assert(nv_capture_links(net,&lo,1,true,&links)&&links.count==1&&links.rows[0].ifindex>0);
    assert(!close(net));
    puts("PASS bounded proc/sysfs readers, real source timestamps, exact counters, ambiguous-link refusal, conntrack and statvfs");
    return 0;
}
