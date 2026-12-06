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
    assert(nv_autorate_parse(rates,strlen(rates),&s.autorate));
    const char *logs="SUMMARY; 2026-12-05-09:00:00; 1000.123456; 5000; 0; 3; 2; -50; 700; low; high; 25000; 24000\n"
        "SHAPER; 2026-12-05-09:00:01; 1001.000000; tc qdisc change root dev private-if cake bandwidth 26000Kbit\n"
        "SHAPER; 2026-12-05-09:00:02; 1002.000000; tc qdisc change root dev private-if cake bandwidth 27000Kbit\n"
        "SUMMARY; incomplete";
    nv_autorate_log_parse(logs,strlen(logs),false,1003,&s.autorate_log,&s.autorate_changes);
    assert(s.autorate_log.status==NV_AL_OBSERVED&&s.autorate_log.age_s==3&&s.autorate_log.delta_us[0]==-50&&s.autorate_log.achieved[1]==0);
    assert(s.autorate_changes.status==NV_AL_OBSERVED&&s.autorate_changes.count==2&&s.autorate_changes.last_rate_kbps==27000);
    emit(&s);
    struct nv_autorate_log l;struct nv_autorate_changes ch;
    nv_autorate_log_parse(logs,strlen(logs),false,1200,&l,&ch);
    assert(l.status==NV_AL_STALE&&ch.status==NV_AL_STALE);
    nv_autorate_log_parse(logs,strlen(logs),false,900,&l,&ch);
    assert(l.status==NV_AL_STALE&&ch.status==NV_AL_STALE);
    nv_autorate_log_parse(logs,strlen(logs),true,1003,&l,&ch);
    assert(l.status==NV_AL_NO_RECORD&&ch.count==2);
    nv_autorate_log_parse("",0,false,1003,&l,&ch);
    assert(l.status==NV_AL_NO_RECORD&&ch.status==NV_AL_NO_RECORD);
    nv_autorate_log_parse("SUMMARY; invalid\n",strlen("SUMMARY; invalid\n"),false,1003,&l,&ch);
    assert(l.status==NV_AL_NO_RECORD&&ch.status==NV_AL_NO_RECORD);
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
    // All named procd service states, with one independently observed DNS
    // protection counter at genuine zero, not package-presence inference.
    s=(struct nv_services){.source_ms=3000,.query_ok=true,.firewall=NV_NFT_PRESENT,.adblock=NV_ADBLOCK_SUCCESS};
    for(unsigned i=0;i<NV_SERVICE_FLAGS;i++)s.flag[i]=i%2?NV_SERVICE_STOPPED:NV_SERVICE_RUNNING;
    s.dns=(struct nv_adguard){.status=NV_AG_OBSERVED,.source_ms=3000,.queries=100,.blocked=10,
        .protection_present=7,.protection={5,0,2},.query_log=NV_AG_LOG_DISABLED};
    emit(&s);
    // A rich optional DNS payload may exceed the wire budget. Preserve
    // independently observed procd/firewall/service states with an explicit
    // omission reason rather than losing the entire service observation.
    struct nv_meta m={.seq=1,.revision=1,.source_ms=s.source_ms};
    bool fallback=false;char out[4097];size_t len=0;
    for(size_t capacity=256;capacity<=4096;capacity+=16){
        if(nv_wire_services(&m,&s,out,capacity,&len)&&
           strstr(out,"\"adguard_stats_omitted\":\"combined_byte_budget\"")){
            assert(!strstr(out,"\"adguard_stats\""));
            assert(strstr(out,"\"service_checks\"")&&strstr(out,"\"services\""));
            assert(fwrite(out,1,len,stdout)==len&&putchar('\n')!=EOF);
            fallback=true;break;
        }
    }
    assert(fallback);
    assert(!nv_wire_services(&m,&s,out,10,&len));
    return 0;
}
