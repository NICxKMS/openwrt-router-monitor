#define _GNU_SOURCE
#include "core-wire.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static void emit(struct nv_services *s){
    char out[4097];size_t n;struct nv_meta m={.seq=1,.revision=1,.source_ms=s->source_ms};
    assert(nv_wire_services(&m,s,out,sizeof out,&n));assert(fwrite(out,1,n,stdout)==n&&putchar('\n')!=EOF);
}
int main(void){
    struct nv_services s={.source_ms=1000,.query_ok=true,.firewall=NV_NFT_PRESENT,.adblock=NV_ADBLOCK_TRANSITION};
    s.flag[0]=NV_SERVICE_RUNNING;s.flag[1]=NV_SERVICE_STOPPED;s.flag[2]=NV_SERVICE_UNKNOWN;
    s.flag[9]=NV_SERVICE_RUNNING;s.flag[10]=NV_SERVICE_UNKNOWN;emit(&s);
    assert(nv_adblock_state("statusDownloading")==NV_ADBLOCK_TRANSITION);
    assert(nv_adblock_state("statusSuccess")==NV_ADBLOCK_SUCCESS);
    assert(nv_adblock_state("statusFail")==NV_ADBLOCK_FAILED);
    assert(nv_adblock_state("statusStopped")==NV_ADBLOCK_STOPPED);
    assert(nv_adblock_state("unrecognized")==NV_ADBLOCK_UNAVAILABLE);
    s=(struct nv_services){.source_ms=2000,.firewall=NV_NFT_UNKNOWN,.adblock=NV_ADBLOCK_UNAVAILABLE};
    s.flag[0]=s.flag[9]=s.flag[10]=NV_SERVICE_UNKNOWN;emit(&s);
    s.firewall=NV_NFT_ABSENT;s.adblock=NV_ADBLOCK_FAILED;s.flag[9]=s.flag[10]=NV_SERVICE_STOPPED;emit(&s);
    return 0;
}
