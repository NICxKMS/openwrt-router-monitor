#ifndef NICX_DISCOVERY_H
#define NICX_DISCOVERY_H
#include "readers.h"
/* Blocking API for a deadline-bounded collector subprocess only. Never
 * call in the main loop. Queries fixed logical roles twice, validates
 * response size and types, retains only stable identity across sweep. */
bool nv_discover_links(const char *socket_path,int netfd,struct nv_links *out);
bool nv_discover_scoped_links(const char *socket_path,int netfd,const struct nv_uplink_config *config,struct nv_links *out);
#endif
