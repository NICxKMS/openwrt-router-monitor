#define _GNU_SOURCE
#include "daemon.h"
/* Unversioned ad-hoc builds cannot select an upload destination. */
#ifndef NV_PACKAGE_VERSION
#define NV_PACKAGE_VERSION ""
#endif
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>

int main(int argc,char **argv){
    (void)argv;
    if(argc!=1)return 2;
    umask(077);
    struct rlimit core={0,0};
    if(setrlimit(RLIMIT_CORE,&core)||prctl(PR_SET_DUMPABLE,0))return 1;
    const struct nv_daemon_paths paths={
        .package_version=NV_PACKAGE_VERSION,.package_version_file="/usr/lib/nicx-telemetry/version",
        .config="/etc/config",.state="/tmp/nicx-telemetry",.credentials="/etc/nicx-telemetry",
        .proc="/proc",.boot_dir="/proc/sys/kernel/random",.zone="/sys/class/thermal/thermal_zone0",
        .netfilter="/proc/sys/net/netfilter",.overlay="/overlay",.tmp="/tmp",
        .clock_proof="/tmp/nicx-telemetry-clock-synced.v2",
        .capture_helper="/usr/lib/nicx-telemetry/nicx-capture",.http_helper="/usr/lib/nicx-telemetry/nicx-http",
        .ubus_socket="/var/run/ubus/ubus.sock",.net_class="/sys/class/net",.inventory_root="/",.debug_root="/sys/kernel/debug/ppe"
    };
    return nv_daemon_run(&paths);
}
