#ifndef NICX_DAEMON_H
#define NICX_DAEMON_H
/* Production supplies compile-time paths. Tests supply isolated fixture
 * roots. No path, executable or endpoint override via remote requests. */
struct nv_daemon_paths {
    const char *config,*state,*credentials,*proc,*boot_dir,*zone,*netfilter,*overlay,*tmp;
    const char *package_version,*package_version_file;
    const char *clock_proof,*capture_helper,*http_helper,*ubus_socket,*net_class,*inventory_root,*debug_root;
};
int nv_daemon_run(const struct nv_daemon_paths *paths);
#ifdef NV_DAEMON_FIXTURE
#include <stdbool.h>
bool nv_daemon_fixture_consent(const char *allowed_path,const char *withdrawn_path);
#endif
#endif
