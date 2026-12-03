#ifndef NICX_WIFI_H
#define NICX_WIFI_H
#include "pressure.h"
#define NV_WIFI_RADIOS 4u
#define NV_WIFI_CLIENTS 24u
#define NV_WIFI_PHY 8u
enum nv_wifi_counter {NV_WIFI_RX,NV_WIFI_TX,NV_WIFI_RETRIES,NV_WIFI_FAILED,NV_WIFI_COUNTERS};
struct nv_wifi_station {
    char id[33];
    struct nv_value counter[NV_WIFI_COUNTERS],connected,rate[2];
    unsigned wide;
    bool signal_present;
    int signal;
    char phy[2][48];
};
struct nv_wifi_radio {
    char name[16];
    uint32_t index,frequency,width,survey_frequency;
    uint64_t station_ms,survey_ms;
    bool stations_available,noise_present;
    unsigned stations,signal_samples,first,clients;
    int signal_sum,noise;
    struct nv_value active,busy;
};
struct nv_wifi {
    uint64_t source_ms;
    bool available,interfaces_complete;
    char country[3];
    unsigned radios,clients;
    struct nv_wifi_radio radio[NV_WIFI_RADIOS];
    struct nv_wifi_station station[NV_WIFI_CLIENTS];
};
/* Only anonymized identifiers enter the reply. Raw MACs and salt are
 * confined to the short-lived capture process. */
bool nv_wifi_client_id(const char salt[65],const unsigned char mac[6],char id[33]);
/* Explicit local enrollment only: never create/rotate salt during capture. */
bool nv_wifi_reservation_id(const char salt[65],const char *node,char id[29]);
bool nv_wifi_provision_salt(const char *directory);
bool nv_wifi_load_salt(const char *directory,char salt[65]);
bool nv_wifi_parse_station(const void *attrs,size_t len,uint32_t index,const char salt[65],struct nv_wifi_station *out,unsigned char mac[6]);
bool nv_wifi_parse_interface(const void *attrs,size_t len,struct nv_wifi *out);
bool nv_wifi_parse_country(const void *attrs,size_t len,char country[3]);
bool nv_wifi_survey_matches(const struct nv_wifi_radio *r);
bool nv_capture_wifi(const char *directory,struct nv_wifi *out);
#endif
