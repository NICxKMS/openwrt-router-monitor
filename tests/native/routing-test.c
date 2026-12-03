#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static struct nv_routing r;
static void emit(size_t cap){
    char out[4097];size_t n;
    struct nv_meta meta={.seq=1,.revision=1,.source_ms=r.link_ms};
    assert(nv_wire_routing(&meta,&r,out,cap,&n));assert(fwrite(out,1,n,stdout)==n&&putchar('\n')!=EOF);
}
int main(void){
    r.source_ms=1000;r.link_ms=1001;r.route_ok=true;
    struct nv_route_row wan={.name="wan",.device="eth0",.protocol=4,.priority=0,.present=31,.flags=9,.have_uptime=true,.uptime=100};
    struct nv_route_row wg={.name="vpn",.protocol=5,.priority=1,.present=1,.flags=1};
    struct nv_route_row extra={.name="wwan",.protocol=2,.priority=2,.present=16,.flags=16};
    assert(nv_route_insert(&r,&extra)&&nv_route_insert(&r,&wg)&&nv_route_insert(&r,&wan));
    assert(!nv_route_insert(&r,&wan)&&r.total==3);
    const char dev[]="Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n lo: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n wan+backup: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n eth0: 1 2 9007199254740993 4 5 6 7 8 9 10 11 12 13 14 18446744073709551615 16\n";
    assert(nv_link_errors_parse(dev,sizeof dev-1,&r)&&r.link_total==1&&r.link_reported==1);
    assert(r.link[0].counts[0]==UINT64_C(9007199254740993)&&r.link[0].counts[7]==UINT64_MAX);
    r.link[0].ethernet=true;r.link[0].have_carrier=r.link[0].carrier=r.link[0].have_speed=true;r.link[0].speed=1000;r.link[0].duplex=1;
    emit(4097);emit(800);
    const char bad[]="Inter-| Receive | Transmit\n face errs colls\n eth0: 1 2 18446744073709551616 4 5 6 7 8 9 10 11 12 13 14 15 16\n";
    assert(!nv_link_errors_parse(bad,sizeof bad-1,&r));
    assert(!nv_route_name("192.0.2.1",16)&&!nv_route_name("nxd_secret",16));
    r.route_ok=false;r.total=r.reported=0;r.link_ok=false;r.link_total=r.link_reported=0;emit(4097);
    return 0;
}
