#define _GNU_SOURCE
#include "wifi.h"
#include "core-wire.h"
#include <fcntl.h>
#include <linux/genetlink.h>
#include <linux/nl80211.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
/* Fixture operations and checks must run even with NDEBUG. */
#define CHECK(expr) do { if(!(expr)){ \
    fprintf(stderr,"%s:%d: CHECK failed: %s\n",__FILE__,__LINE__,#expr); \
    abort(); \
} } while(0)
struct fixture {unsigned char b[2048];size_t n;};
static void attr(struct fixture *f,unsigned type,const void *p,size_t len){
    struct nlattr h={.nla_type=(uint16_t)type,.nla_len=(uint16_t)(sizeof h+len)};
    size_t n=(sizeof h+len+3)&~(size_t)3;
    CHECK(f->n+n<=sizeof f->b);
    memset(f->b+f->n,0,n);memcpy(f->b+f->n,&h,sizeof h);
    if(len)memcpy(f->b+f->n+sizeof h,p,len);
    f->n+=n;
}
static void emit(struct nv_wifi *w,const struct nv_wifi *old){
    struct nv_meta m={.seq=1,.revision=1,.source_ms=w->source_ms};char b[16385];size_t n;
    CHECK(nv_wire_wifi(&m,w,old,b,sizeof b,&n));
    CHECK(fwrite(b,1,n,stdout)==n&&putchar('\n')!=EOF);
}
static void interface_fixtures(void){
    struct nv_wifi w={.interfaces_complete=true};
    struct fixture ap={0},p2p={0},partial={0},reg={0};
    uint32_t index=4,type=NL80211_IFTYPE_AP,freq=5180;
    attr(&ap,NL80211_ATTR_IFINDEX,&index,4);
    attr(&ap,NL80211_ATTR_IFNAME,"phy0-ap0",9);
    attr(&ap,NL80211_ATTR_IFTYPE,&type,4);
    attr(&ap,NL80211_ATTR_WIPHY_FREQ,&freq,4);
    type=NL80211_IFTYPE_P2P_DEVICE;
    attr(&p2p,NL80211_ATTR_IFTYPE,&type,4);
    CHECK(nv_wifi_parse_interface(p2p.b,p2p.n,&w)&&w.radios==0);
    CHECK(nv_wifi_parse_interface(ap.b,ap.n,&w)&&w.radios==1&&w.interfaces_complete);
    CHECK(nv_wifi_parse_interface(p2p.b,p2p.n,&w)&&w.radios==1&&w.radio[0].index==4);
    attr(&partial,NL80211_ATTR_IFINDEX,&index,4);
    CHECK(!nv_wifi_parse_interface(partial.b,partial.n,&w)&&w.radios==1);
    char country[3]={0};
    attr(&reg,NL80211_ATTR_REG_ALPHA2,"IN",3);
    CHECK(nv_wifi_parse_country(reg.b,reg.n,country)&&!strcmp(country,"IN"));
    memset(country,0,sizeof country);reg=(struct fixture){0};
    attr(&reg,NL80211_ATTR_REG_ALPHA2,"00",3);
    CHECK(nv_wifi_parse_country(reg.b,reg.n,country)&&!country[0]);
    reg=(struct fixture){0};attr(&reg,NL80211_ATTR_REG_ALPHA2,"IN",2);
    CHECK(nv_wifi_parse_country(reg.b,reg.n,country)&&!country[0]);
    struct nv_wifi_radio *r=&w.radio[0];
    r->survey_frequency=5180;CHECK(nv_wifi_survey_matches(r));
    r->survey_frequency=5200;CHECK(!nv_wifi_survey_matches(r));
    r->frequency=0;CHECK(!nv_wifi_survey_matches(r));
}
int main(void){
    interface_fixtures();
    char salt[65];memset(salt,'a',64);salt[64]=0;
    unsigned char mac[]={2,0,0,0,0,1},got[6];
    char id[33];CHECK(nv_wifi_client_id(salt,mac,id));
    char path[]="/dev/shm/nicx-wifi.XXXXXX";CHECK(mkdtemp(path));
    int dir=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);CHECK(dir>=0);
    int fd=openat(dir,"privacy-salt",O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);CHECK(fd>=0);
    CHECK(write(fd,salt,64)==64&&write(fd,"\n",1)==1&&!close(fd));
    char loaded[65];CHECK(nv_wifi_load_salt(path,loaded)&&!strcmp(salt,loaded));
    CHECK(nv_wifi_provision_salt(path)&&nv_wifi_load_salt(path,loaded)&&!strcmp(salt,loaded));
    CHECK(!fchmodat(dir,"privacy-salt",0644,0)&&!nv_wifi_load_salt(path,loaded)&&!nv_wifi_provision_salt(path));
    CHECK(!unlinkat(dir,"privacy-salt",0)&&!symlinkat("/dev/null",dir,"privacy-salt")&&!nv_wifi_load_salt(path,loaded));
    CHECK(!nv_wifi_provision_salt(path));
    CHECK(!unlinkat(dir,"privacy-salt",0)&&nv_wifi_provision_salt(path));
    char generated[65];CHECK(nv_wifi_load_salt(path,generated)&&strcmp(salt,generated));
    CHECK(nv_wifi_provision_salt(path)&&nv_wifi_load_salt(path,loaded)&&!strcmp(generated,loaded));
    CHECK(!unlinkat(dir,"privacy-salt",0)&&!close(dir)&&!rmdir(path));
    uint32_t index=4,age=10,narrow=2,retries=4,failed=0,bitrate=12010;uint64_t rx=UINT64_C(9007199254740999),tx=UINT64_MAX-10;
    uint8_t mcs=11,nss=2,gi=1;int8_t signal=-115;
    struct fixture f={0},sta={0},rate={0};
    attr(&rate,NL80211_RATE_INFO_BITRATE32,&bitrate,4);attr(&rate,NL80211_RATE_INFO_HE_MCS,&mcs,1);attr(&rate,NL80211_RATE_INFO_HE_NSS,&nss,1);
    attr(&rate,NL80211_RATE_INFO_HE_GI,&gi,1);attr(&rate,NL80211_RATE_INFO_80_MHZ_WIDTH,NULL,0);
    attr(&sta,NL80211_STA_INFO_RX_BYTES,&narrow,4);attr(&sta,NL80211_STA_INFO_PAD,NULL,0);attr(&sta,NL80211_STA_INFO_RX_BYTES64,&rx,8);
    attr(&sta,NL80211_STA_INFO_PAD,NULL,0);attr(&sta,NL80211_STA_INFO_TX_BYTES64,&tx,8);attr(&sta,NL80211_STA_INFO_TX_RETRIES,&retries,4);
    attr(&sta,NL80211_STA_INFO_TX_FAILED,&failed,4);attr(&sta,NL80211_STA_INFO_CONNECTED_TIME,&age,4);
    attr(&sta,NL80211_STA_INFO_SIGNAL,&signal,1);attr(&sta,NL80211_STA_INFO_RX_BITRATE|NLA_F_NESTED,rate.b,rate.n);
    attr(&sta,NL80211_STA_INFO_TX_BITRATE|NLA_F_NESTED,rate.b,rate.n);
    attr(&f,NL80211_ATTR_IFINDEX,&index,4);attr(&f,NL80211_ATTR_MAC,mac,6);attr(&f,NL80211_ATTR_STA_INFO|NLA_F_NESTED,sta.b,sta.n);
    struct nv_wifi w={.source_ms=10000,.available=true,.interfaces_complete=true,.radios=1,.clients=1,.country="IN"};
    struct nv_wifi_radio *r=&w.radio[0];*r=(struct nv_wifi_radio){.name="phy0-ap0",.index=4,.frequency=5180,.width=80,.survey_frequency=5180,.station_ms=9900,.survey_ms=10000,.stations_available=true,.stations=1,.signal_samples=1,.signal_sum=-115,.clients=1,.noise_present=true,.noise=-120,.active={true,rx},.busy={true,rx-1000}};
    CHECK(nv_wifi_parse_station(f.b,f.n,index,salt,&w.station[0],got)&&!memcmp(mac,got,6)&&!strcmp(id,w.station[0].id));
    CHECK(w.station[0].counter[0].value==rx&&w.station[0].wide==3&&!strcmp(w.station[0].phy[0],"HE/MCS11/NSS2/80MHz/GI1"));
    CHECK(w.station[0].rate[1].present&&w.station[0].rate[1].value==bitrate&&!strcmp(w.station[0].phy[1],"HE/MCS11/NSS2/80MHz/GI1"));
    struct nv_wifi_station missing;CHECK(nv_wifi_parse_station(f.b,f.n,index,NULL,&missing,got)&&!missing.id[0]);
    CHECK(!nv_wifi_parse_station(f.b,f.n-1,index,salt,&missing,got));
    CHECK(!nv_wifi_parse_station(f.b,f.n,index+1,salt,&missing,got));
    attr(&f,NL80211_ATTR_MAC,mac,6);CHECK(!nv_wifi_parse_station(f.b,f.n,index,salt,&missing,got));
    emit(&w,NULL);
    struct nv_wifi old=w;w.source_ms+=30000;r->station_ms+=30000;r->survey_ms+=30000;
    w.station[0].connected.value+=30;w.station[0].counter[0].value+=9;w.station[0].counter[1].value+=3;
    r->active.value+=100;r->busy.value+=40;emit(&w,&old);
    w.station[0].counter[2].value=3;emit(&w,&old);w.station[0].counter[2].value=4;
    w.station[0].connected.value=2;emit(&w,&old);w.station[0].connected.value=40;
    r->index++;emit(&w,&old);r->index--;
    r->survey_frequency=5200;emit(&w,&old);
    struct nv_wifi empty={.source_ms=10000,.available=true,.interfaces_complete=true};emit(&empty,NULL);
    empty.available=false;emit(&empty,NULL);
    // Exercise malformed reply rejection and byte cap fallback on the
    // most expensive valid projection.
    w=old;w.source_ms=40000;w.clients=24;r->stations=24;r->signal_samples=24;r->signal_sum=-1200;r->clients=24;r->station_ms=39900;r->survey_ms=40000;
    old=w;old.source_ms=10000;old.radio[0].station_ms=9900;old.radio[0].survey_ms=10000;
    for(unsigned i=0;i<24;i++){
        w.station[i]=w.station[0];old.station[i]=w.station[i];snprintf(w.station[i].id,33,"%032x",i);memcpy(old.station[i].id,w.station[i].id,33);
        w.station[i].connected.value=40;old.station[i].connected.value=10;
        w.station[i].counter[0].value=UINT64_MAX;old.station[i].counter[0].value=UINT64_MAX-NV_JSON_INT_MAX;
        w.station[i].counter[1].value=UINT64_MAX;old.station[i].counter[1].value=UINT64_MAX-NV_JSON_INT_MAX;
    }
    emit(&w,&old);
    // The capture cap is global, but completeness is per radio.
    // One unlisted station on this radio; another radio has no detail slots.
    w=old;w.radios=2;w.radio[0].stations=25;
    w.radio[1]=(struct nv_wifi_radio){.name="phy1-ap0",.index=5,.stations_available=true,.stations=2,.first=24};
    emit(&w,NULL);
    // Missing pseudonymous identifiers must not imply zero stations.
    w=old;w.clients=0;w.radio[0].clients=0;w.radio[0].stations=1;w.radio[0].signal_samples=0;w.radio[0].signal_sum=0;
    emit(&w,NULL);
    // Force the actual byte-budget retry with a smaller output buffer.
    w=old;w.radio[0].stations=24;
    struct nv_meta small={.seq=1,.revision=1,.source_ms=w.source_ms};
    char reduced[2048];size_t reduced_len;
    CHECK(nv_wire_wifi(&small,&w,NULL,reduced,sizeof reduced,&reduced_len));
    CHECK(fwrite(reduced,1,reduced_len,stdout)==reduced_len&&putchar('\n')!=EOF);
    w.clients=25;struct nv_meta meta={.seq=1,.revision=1,.source_ms=w.source_ms};char buf[16385];size_t n;
    CHECK(!nv_wire_wifi(&meta,&w,NULL,buf,sizeof buf,&n));
    return 0;
}
