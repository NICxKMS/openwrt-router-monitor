#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static const char *const ids[]={
 "uplink:11111111111111111111111111111111","uplink:22222222222222222222222222222222",
 "uplink:33333333333333333333333333333333","uplink:44444444444444444444444444444444"};
static unsigned seq;
static void emit(const struct nv_links *before,const struct nv_links *after,bool rx,bool tx,uint64_t a,uint64_t b){
    struct nv_traffic t;
    assert(nv_traffic_measure(before,after,&t));
    assert(t.rx_valid==rx&&t.tx_valid==tx&&t.rx==a&&t.tx==b);
    char wire[4097];size_t n;struct nv_meta meta={++seq,1,after->source_ms,NULL};
    assert(nv_wire_traffic(&meta,after,&t,NULL,wire,sizeof wire,&n));
    assert(fwrite(wire,1,n,stdout)==n&&putchar('\n')!=EOF);
    if(rx||tx){t.rx_valid=!rx;assert(!nv_wire_traffic(&meta,after,&t,NULL,wire,sizeof wire,&n));}
}
int main(void){
    struct nv_links old={.source_ms=10000,.count=4,.discovery_complete=true,.uplinks={.enabled=true,.count=4}};
    for(unsigned i=0;i<4;i++){
        struct nv_uplink_scope *s=&old.uplinks.scopes[i];
        (void)snprintf(s->interface,sizeof s->interface,"provider_%u",i);
        memcpy(s->id,ids[i],40);
        struct nv_link *r=&old.rows[i];
        r->role=(enum nv_role)(NV_UPLINK0+i);r->ifindex=i+1;
        (void)snprintf(r->name,sizeof r->name,"eth%u",i);
    }
    assert(nv_uplink_config_valid(&old.uplinks));
    struct nv_links cur=old;cur.source_ms=20000;
    for(unsigned i=0;i<4;i++){cur.rows[i].rx=10+i;cur.rows[i].tx=20+i;}
    emit(NULL,&cur,false,false,0,0);
    emit(&old,&cur,true,true,46,86);
    cur.count=3;cur.discovery_complete=false;
    emit(&old,&cur,false,false,0,0);
    cur.count=4;cur.discovery_complete=true;cur.rows[0].rx=UINT64_MAX;
    emit(&old,&cur,false,true,0,86);
    cur.rows[0].rx=10;cur.rows[0].tx=UINT64_MAX;
    emit(&old,&cur,true,false,46,0);
    cur.rows[0].tx=20;strcpy(cur.uplinks.scopes[0].interface,"renamed");
    emit(&old,&cur,false,false,0,0);
    strcpy(cur.uplinks.scopes[0].id,"uplink:55555555555555555555555555555555");
    emit(&old,&cur,false,false,0,0);
    cur.count=0;cur.uplinks.count=0;emit(&old,&cur,false,false,0,0);
    cur=old;cur.source_ms=20000;cur.count=0;cur.discovery_complete=false;emit(&old,&cur,false,false,0,0);
    cur=old;cur.rows[0].ifindex=cur.rows[1].ifindex;struct nv_traffic t;
    assert(!nv_traffic_measure(&old,&cur,&t));
    cur=old;strcpy(cur.uplinks.scopes[0].id,ids[1]);assert(!nv_uplink_config_valid(&cur.uplinks));
    cur=old;strcpy(cur.uplinks.scopes[0].interface,"lan");assert(!nv_uplink_config_valid(&cur.uplinks));
    fprintf(stderr,"PASS dynamic four-scope baseline/complete/partial/independent overflow/rename/replacement/empty/unavailable/alias\n");
    return 0;
}
