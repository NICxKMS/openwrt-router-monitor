#ifndef NICX_CONNECTIVITY_H
#define NICX_CONNECTIVITY_H
#include "core.h"
#define NV_PROBE_COUNT 4u
#define NV_PROBE_PACKET 24u
#define NV_DNS_QUERY 29u
struct nv_probe_config {bool enabled;char ipv4[16],ipv6[46];};
struct nv_probe {uint64_t source_ms;bool available,reachable,have_latency,have_spread;unsigned sent,received;double latency_ms,spread_ms;};
struct nv_connectivity {uint64_t source_ms;bool disabled;struct nv_probe row[NV_PROBE_COUNT];};
bool nv_probe_config_valid(const struct nv_probe_config *p);
bool nv_gateway_parse(const char *text,size_t len,char ip[16],char iface[16]);
bool nv_resolver_parse(const char *text,size_t len,char ip[46]);
void nv_dns_query(unsigned char out[NV_DNS_QUERY],uint16_t id);
/* Only a matching non-truncated DNS response to our fixed A query is
 * actionable. No response data/addresses leave this parser. */
enum nv_dns_result {NV_DNS_IGNORE,NV_DNS_UNKNOWN,NV_DNS_FAILED,NV_DNS_OK};
enum nv_dns_result nv_dns_reply(const unsigned char *p,size_t n,uint16_t id);
bool nv_capture_connectivity(const struct nv_probe_config *config,int netfd,const char *resolv,struct nv_connectivity *out);
#endif
