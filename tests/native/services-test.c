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
    s.flag[9]=NV_SERVICE_RUNNING;s.flag[10]=NV_SERVICE_UNKNOWN;
    s.flag[NV_SERVICE_CAKE_AUTORATE]=NV_SERVICE_RUNNING;
    const char *rates="min_dl_shaper_rate_kbps=10000\nbase_dl_shaper_rate_kbps=25000\nmax_dl_shaper_rate_kbps=95000\n"
        "min_ul_shaper_rate_kbps=10000\nbase_ul_shaper_rate_kbps=25000\nmax_ul_shaper_rate_kbps=90000 # comment\n";
    assert(nv_autorate_parse(rates,strlen(rates),&s.autorate));emit(&s);
    struct nv_autorate_config bad;
    const char *invalid[]={"min_dl_shaper_rate_kbps=1\n","min_dl_shaper_rate_kbps=$(echo 1)\n",
        "min_dl_shaper_rate_kbps=1000000001\n","min_dl_shaper_rate_kbps=1\nmin_dl_shaper_rate_kbps=2\n",
        "min_dl_shaper_rate_kbps=0\n"};
    for(size_t i=0;i<sizeof invalid/sizeof invalid[0];i++){
        assert(!nv_autorate_parse(invalid[i],strlen(invalid[i]),&bad));
        assert(bad.status==NV_AUTORATE_UNSUPPORTED&&bad.rate[0][0]==0);
    }
    char duplicate[512];int n=snprintf(duplicate,sizeof duplicate,"%smin_dl_shaper_rate_kbps=20000\n",rates);
    assert(n>0&&(size_t)n<sizeof duplicate&&!nv_autorate_parse(duplicate,(size_t)n,&bad));
    const char *reversed="min_dl_shaper_rate_kbps=30000\nbase_dl_shaper_rate_kbps=25000\nmax_dl_shaper_rate_kbps=95000\n"
        "min_ul_shaper_rate_kbps=10000\nbase_ul_shaper_rate_kbps=25000\nmax_ul_shaper_rate_kbps=90000\n";
    assert(!nv_autorate_parse(reversed,strlen(reversed),&bad));
    n=snprintf(duplicate,sizeof duplicate,"if true; then\n%sfi\n",rates);
    assert(n>0&&(size_t)n<sizeof duplicate&&!nv_autorate_parse(duplicate,(size_t)n,&bad));
    n=snprintf(duplicate,sizeof duplicate,"reflectors=( 192.0.2.1 192.0.2.2 )\n%s",rates);
    assert(n>0&&(size_t)n<sizeof duplicate&&nv_autorate_parse(duplicate,(size_t)n,&bad));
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
