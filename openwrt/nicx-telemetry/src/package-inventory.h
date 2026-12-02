#ifndef NICX_PACKAGE_INVENTORY_H
#define NICX_PACKAGE_INVENTORY_H
#include "qualcomm.h"

/* Fixed on-demand installed APK inventory. Production caller supplies its
 * compile-time source path; tests use a private synthetic database. Only
 * a bounded name/version projection leaves the collector. */
bool nv_package_inventory_capture(const char *path,struct nv_diag_reply *out);
#endif
