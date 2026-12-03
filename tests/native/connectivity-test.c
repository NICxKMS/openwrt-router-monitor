#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <unistd.h>
static void emit(struct nv_connectivity *c){
    char out[4097];size_t n;struct nv_meta m={.seq=1,.revision=1,.source_ms=c->source_ms};
    assert(nv_wire_connectivity(&m,c,out,sizeof out,&n));assert(fwrite(out,1,n,stdout)==n&&putchar('\n')!=EOF);
}
static void parsers(void){
    char ip[46],iface[16];
    const char route[]="Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT\neth0 00000000 0102A8C0 0003 0 0 100 00000000 0 0 0\neth1 00000000 0101A8C0 0003 0 0 10 00000000 0 0 0\n";
    assert(nv_gateway_parse(route,sizeof route-1,ip,iface)&&!strcmp(ip,"192.168.1.1")&&!strcmp(iface,"eth1"));
    const char bad[]="Iface Gateway\neth0 00000000 broken 0003 0 0 10 00000000\n";
    assert(!nv_gateway_parse(bad,sizeof bad-1,ip,iface));
    const char resolver[]="# comment\nnameserver invalid\n nameserver ::1\nnameserver 127.0.0.1\n";
    assert(nv_resolver_parse(resolver,sizeof resolver-1,ip)&&!strcmp(ip,"::1"));
    unsigned char reply[64]={0};nv_dns_query(reply,1234);
    assert(nv_dns_reply(reply,NV_DNS_QUERY,1234)==NV_DNS_IGNORE);
    reply[2]=0x81;reply[3]=0x80;reply[7]=1;
    const unsigned char answer[]={0xc0,0x0c,0,1,0,1,0,0,0,1,0,4,192,0,2,10};
    memcpy(reply+NV_DNS_QUERY,answer,sizeof answer);
    assert(nv_dns_reply(reply,NV_DNS_QUERY+sizeof answer,1234)==NV_DNS_OK);
    assert(nv_dns_reply(reply,NV_DNS_QUERY+sizeof answer,4321)==NV_DNS_IGNORE);
    reply[2]|=2;assert(nv_dns_reply(reply,NV_DNS_QUERY+sizeof answer,1234)==NV_DNS_UNKNOWN);reply[2]&=(unsigned char)~2u;
    assert(nv_dns_reply(reply,NV_DNS_QUERY+sizeof answer-1,1234)==NV_DNS_UNKNOWN);
    reply[NV_DNS_QUERY+1]=29;assert(nv_dns_reply(reply,NV_DNS_QUERY+sizeof answer,1234)==NV_DNS_UNKNOWN);
    reply[7]=0;reply[3]=0x83;assert(nv_dns_reply(reply,NV_DNS_QUERY,1234)==NV_DNS_FAILED);
    // An ordinary alias response must resolve the actual question.
    unsigned char aliases[128]={0};nv_dns_query(aliases,1234);
    aliases[2]=0x81;aliases[3]=0x80;aliases[7]=2;
    const unsigned char cname[]={0xc0,0x0c,0,5,0,1,0,0,0,1,0,8,5,'a','l','i','a','s',0xc0,0x14};
    const unsigned char target[]={5,'a','l','i','a','s',0xc0,0x14,0,1,0,1,0,0,0,1,0,4,192,0,2,10};
    memcpy(aliases+NV_DNS_QUERY,cname,sizeof cname);
    memcpy(aliases+NV_DNS_QUERY+sizeof cname,target,sizeof target);
    assert(nv_dns_reply(aliases,NV_DNS_QUERY+sizeof cname+sizeof target,1234)==NV_DNS_OK);
    aliases[7]=1;
    memcpy(aliases+NV_DNS_QUERY,target,sizeof target);
    assert(nv_dns_reply(aliases,NV_DNS_QUERY+sizeof target,1234)==NV_DNS_FAILED);

}
int main(void){
    parsers();
    struct nv_probe_config p={.ipv4="127.0.0.1",.ipv6="::1"};
    assert(nv_probe_config_valid(&p));
    struct nv_connectivity c;
    // Disabled path does not open the bogus resolver or send anything.
    assert(nv_capture_connectivity(&p,-1,"/no-fixture-resolv",&c)&&c.disabled);
    c.source_ms=1000;emit(&c);
    c=(struct nv_connectivity){.source_ms=2000};
    c.row[0]=(struct nv_probe){.source_ms=2000,.available=true,.reachable=true,.have_latency=true,.have_spread=true,.sent=2,.received=2,.latency_ms=11,.spread_ms=2};
    c.row[1]=(struct nv_probe){.source_ms=2000,.available=true,.sent=2,.received=0};
    c.row[2].source_ms=2000;
    c.row[3]=(struct nv_probe){.source_ms=2000,.available=true,.reachable=true,.have_latency=true,.latency_ms=3};
    emit(&c);
    c.row[0].received=3;
    char out[4097];size_t n;struct nv_meta m={.seq=1,.revision=1,.source_ms=c.source_ms};
    assert(!nv_wire_connectivity(&m,&c,out,sizeof out,&n));
    c=(struct nv_connectivity){.source_ms=3000};
    for(unsigned i=0;i<NV_PROBE_COUNT;i++)c.row[i].source_ms=3000;
    emit(&c);
    // Only loopback; no DNS resolver or gateway source is supplied.
    int probe=socket(AF_INET,SOCK_DGRAM,IPPROTO_ICMP);
    bool supported=probe>=0;if(supported)close(probe);
    p.enabled=true;
    assert(nv_capture_connectivity(&p,-1,"/no-fixture-resolv",&c)&&!c.disabled);
    if(supported)assert(c.row[0].available);
    else fprintf(stderr,"SKIP IPv4 loopback smoke: platform ping sockets unavailable\n");
    for(unsigned i=0;i<2;i++)if(c.row[i].available)assert(c.row[i].received==2&&c.row[i].reachable&&c.row[i].have_spread);
    assert(!c.row[2].available&&!c.row[3].available);
    fprintf(stderr,"PASS native connectivity parser, disabled behavior, bounded loopback probe, exact loss and unavailable distinction\n");
    return 0;
}
