#define _GNU_SOURCE
#include "daemon.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

int main(int argc,char **argv){
    if(argc==4&&!strcmp(argv[1],"consent")){
        assert(nv_daemon_fixture_consent(argv[2],argv[3]));
        puts("PASS daemon authorization callback withdraws buffered logs before re-enable and retains uninterrupted consent");
        return 0;
    }
    assert(argc==2||argc==3);
    umask(077);
    char config[512],state[512],credentials[512],proc[512];
    assert(snprintf(config,sizeof config,"%s/config",argv[1])>0);
    assert(snprintf(state,sizeof state,"%s/state",argv[1])>0);
    assert(snprintf(credentials,sizeof credentials,"%s/credentials",argv[1])>0);
    assert(snprintf(proc,sizeof proc,"%s/proc",argv[1])>0);
    const struct nv_daemon_paths p={.config=config,.state=state,.credentials=credentials,.proc=proc,.boot_dir=proc,
        .zone=proc,.netfilter=proc,.overlay=proc,.tmp=proc,.capture_helper="/no-fixture-capture",
        .http_helper=argc==3?argv[2]:"/no-fixture-http",.ubus_socket="/no-fixture-bus",.net_class="/no-fixture-net",.inventory_root=argv[1]};
    return nv_daemon_run(&p);
}
