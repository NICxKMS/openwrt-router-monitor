#ifndef NICX_PACKAGE_GRAPH_H
#define NICX_PACKAGE_GRAPH_H
#include "process-memory.h"
/* Resolve only exact installed package names, never guess a virtual
 * provider. No double-counted resource aggregation across graph edges. */
bool nv_capture_package_graph(const char *path,const struct nv_service_roots *roots,struct nv_package_graph *out);
#endif
