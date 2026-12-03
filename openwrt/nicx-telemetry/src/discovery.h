#ifndef NICX_DISCOVERY_H
#define NICX_DISCOVERY_H
#include "readers.h"
#include "clock.h"
struct nv_link_reply {struct nv_links links;struct nv_clock clock;bool clock_valid;};
/* Blocking API for a deadline-bounded collector subprocess only. Never
 * call in the main loop. Queries fixed logical roles twice, validates
 * response size and types, retains only stable identity across sweep. */
bool nv_discover_links(const char *socket_path,int netfd,struct nv_links *out);
bool nv_discover_links_timed(const char *socket_path,int netfd,const char *proof,const char *boot,struct nv_link_reply *out);
bool nv_discover_scoped_links(const char *socket_path,int netfd,const struct nv_uplink_config *config,struct nv_links *out);
bool nv_discover_scoped_links_timed(const char *socket_path,int netfd,const struct nv_uplink_config *config,const char *proof,const char *boot,struct nv_link_reply *out);
#endif
