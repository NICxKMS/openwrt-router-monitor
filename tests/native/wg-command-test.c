#include "wireguard.h"
#include "clock.h"
#include <assert.h>
#include <errno.h>
#include <stdio.h>
#include <sys/wait.h>
int main(void){
    struct nv_wg w;uint64_t a,b;
    nv_wg_capture("wg0",NULL,NULL,&w);assert(w.status==NV_WG_OBSERVED&&w.peers==2&&w.ever==1&&!w.time_valid);
    nv_wg_capture("all",NULL,NULL,&w);assert(w.status==NV_WG_UNAVAILABLE);
    nv_wg_capture("-flag",NULL,NULL,&w);assert(w.status==NV_WG_UNAVAILABLE);
    nv_wg_capture("bad",NULL,NULL,&w);assert(w.status==NV_WG_FAILED);
    nv_wg_capture("large",NULL,NULL,&w);assert(w.status==NV_WG_FAILED);
    assert(nv_boot_ms(&a));nv_wg_capture("hang",NULL,NULL,&w);assert(nv_boot_ms(&b));
    assert(w.status==NV_WG_FAILED&&b>=a&&b-a<2000);
    int status;assert(waitpid(-1,&status,WNOHANG)==-1&&errno==ECHILD);
    puts("PASS fixed WireGuard argv, private bounded output, malformed data, timeout and reap");
    return 0;
}
