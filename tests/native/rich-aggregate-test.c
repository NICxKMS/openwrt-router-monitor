#define _GNU_SOURCE
#include "wireguard.h"
#include "adguard.h"
#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static void emit_dns(const struct nv_adguard *a){
    struct nv_services s={.source_ms=a->source_ms,.completed_ms=a->source_ms,.dns=*a};
    struct nv_meta m={.seq=1,.revision=1,.source_ms=s.source_ms};
    char out[4097];size_t len;
    assert(nv_wire_services(&m,&s,out,sizeof out,&len));
    assert(fwrite(out,1,len,stdout)==len&&putchar('\n')!=EOF);
}
int main(int argc,char **argv){
    if(argc==3||argc==4||argc==5){
        struct nv_adguard a;char *end;
        unsigned long port=strtoul(argv[1],&end,10);assert(*end==0&&port<=65535);
        assert(nv_adguard_capture_extended(true,argc==5,(unsigned)port,argc>=4?argv[3]:"127.0.0.1",argv[2],&a));
        emit_dns(&a);return 0;
    }
    assert(argc==1);
    static const char a[]="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\t0\n";
    static const char b[]="BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\t900\n";
    static const char c[]="CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=\t999\n";
    char raw[200];int n=snprintf(raw,sizeof raw,"%s%s%s",a,b,c);assert(n>0&&(size_t)n<sizeof raw);
    struct nv_wg w;
    assert(nv_wg_parse(raw,(size_t)n,1000,&w)&&w.status==NV_WG_OBSERVED&&w.peers==3&&w.ever==2&&w.recent==2&&w.time_valid&&w.youngest==1);
    assert(nv_wg_parse(raw,(size_t)n,0,&w)&&w.peers==3&&!w.time_valid&&!w.recent);
    assert(nv_wg_parse(raw,(size_t)n,950,&w)&&w.peers==3&&!w.time_valid&&!w.recent);
    assert(nv_wg_parse("",0,1000,&w)&&w.peers==0&&w.time_valid);
    n=snprintf(raw,sizeof raw,"%s%s",a,a);assert(n>0&&(size_t)n<sizeof raw&&!nv_wg_parse(raw,(size_t)n,1000,&w));
    assert(!nv_wg_parse("malformed",9,1000,&w));
    assert(!nv_wg_parse(a,sizeof a,1000,&w));
    assert(!nv_wg_parse(a,43,1000,&w));
    n=snprintf(raw,sizeof raw,"%s%s%s",a,b,c);assert(n>0&&nv_wg_parse(raw,(size_t)n,1000,&w));
    struct nv_routing r={.source_ms=1000,.link_ms=1001,.completed_ms=1002,.route_ok=true,.total=1,.reported=1};
    r.route[0]=(struct nv_route_row){.name="vpn",.device="wg0",.protocol=5,.present=1,.flags=1,.wg=w};
    struct nv_meta m={.seq=1,.revision=1,.source_ms=1002};
    char out[4097];size_t len;
    assert(nv_wire_routing(&m,&r,out,sizeof out,&len)&&fwrite(out,1,len,stdout)==len&&putchar('\n')!=EOF);
    static const char dns[]="{\"num_dns_queries\":100,\"num_blocked_filtering\":23,\"avg_processing_time\":0.0015,\"top_queried_domains\":[{\"private.example\":123}],\"top_clients\":[{\"192.0.2.1\":1}]}";
    struct nv_adguard d;
    assert(nv_adguard_parse(dns,sizeof dns-1,&d)&&d.queries==100&&d.blocked==23&&d.average_valid&&d.average_ms==1.5);
    d.source_ms=1000;emit_dns(&d);
    static const char zero[]="{\"num_dns_queries\":0,\"num_blocked_filtering\":0,\"avg_processing_time\":0}";
    assert(nv_adguard_parse(zero,sizeof zero-1,&d)&&!d.queries&&!d.average_valid);
    d.source_ms=1000;emit_dns(&d);
    const char *bad[]={"{\"num_dns_queries\":0,\"num_blocked_filtering\":1}","{\"num_dns_queries\":-1,\"num_blocked_filtering\":0}","{\"num_dns_queries\":9007199254740992,\"num_blocked_filtering\":0}","{\"num_dns_queries\":\"100\",\"num_blocked_filtering\":1}","[]","{}","{}{}"};
    for(unsigned i=0;i<sizeof bad/sizeof bad[0];i++)assert(!nv_adguard_parse(bad[i],strlen(bad[i]),&d));
    assert(nv_adguard_capture(false,0,NULL,NULL,&d)&&d.status==NV_AG_DISABLED);
    assert(nv_adguard_capture(true,0,NULL,NULL,&d)&&d.status==NV_AG_INVALID_CONFIG);
    assert(nv_adguard_capture(true,8080,"192.0.2.123","/nonexistent",&d)&&d.status==NV_AG_INVALID_CONFIG);
    assert(nv_adguard_capture(true,8080,"localhost","/nonexistent",&d)&&d.status==NV_AG_INVALID_CONFIG);
    return 0;
}
