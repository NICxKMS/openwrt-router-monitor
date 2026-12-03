#ifndef NICX_ROUTING_H
#define NICX_ROUTING_H
#include "core.h"
#include "wireguard.h"
#define NV_ROUTE_ROWS 12
enum nv_route_field { NV_ROUTE_UP,NV_ROUTE_PENDING,NV_ROUTE_AVAILABLE,NV_ROUTE_DEFAULT4,NV_ROUTE_DEFAULT6 };
struct nv_route_row {char name[33],device[16];unsigned protocol,priority,present,flags;uint64_t uptime;bool have_uptime;struct nv_wg wg;};
struct nv_link_error {char name[16];uint64_t counts[8];bool ethernet,have_carrier,carrier,have_speed;uint64_t speed;unsigned duplex;};
struct nv_routing {uint64_t source_ms,link_ms,completed_ms;bool route_ok,link_ok;unsigned total,reported,link_total,link_reported;struct nv_route_row route[NV_ROUTE_ROWS];struct nv_link_error link[NV_ROUTE_ROWS];};
const char *nv_route_protocol(unsigned i);
unsigned nv_route_protocol_code(const char *name);
bool nv_route_name(const char *name,size_t cap);
bool nv_route_insert(struct nv_routing *r,const struct nv_route_row *row);
bool nv_link_errors_parse(const char *s,size_t n,struct nv_routing *out);
bool nv_capture_link_errors(int netfd,int sysfd,struct nv_routing *out);
bool nv_capture_routing(const char *socket,int netfd,int sysfd,struct nv_routing *out);
#endif
