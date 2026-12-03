#include "schedule.h"
#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
static void out(uint64_t x) {
    if(x==NV_NONE) printf("-1"); else printf("%" PRIu64,x);
}
int main(int argc,char **argv) {
    if(argc==2 && !strcmp(argv[1],"registry")) {
        for(unsigned i=1;i<=NV_STREAM_COUNT;i++) {
            const struct nv_definition *d=nv_stream(i);
            printf("%u %s %u %u %u %u %u %u %d\n",d->code,d->name,d->sample_s,d->publish_s,d->min_s,d->max_s,d->max_points,d->max_bytes,(int)d->priority);
        }
        return 0;
    }
    struct nv_schedule s={0};
    char action[16],line[256];unsigned code,en,mode,pub,sample,count,busy;
    uint64_t now;
    while(fgets(line,sizeof line,stdin)) {
        if (sscanf(line,"%15s",action)!=1) return 2;
        if (!strcmp(action,"init")||!strcmp(action,"update")) {
            if(sscanf(line,"%*s %u %u %u %u %u %u %" SCNu64,&code,&en,&mode,&pub,&sample,&count,&now)!=7) return 2;
            if(en>1 || mode>1) return 2;
            struct nv_policy p={en!=0,(enum nv_mode)mode,pub,sample,count};
            bool ok=!strcmp(action,"init")?nv_init(&s,code,&p,now):nv_update(&s,&p,now);
            puts(ok?"ok":"error");
        } else if (!strcmp(action,"tick")) {
            if(sscanf(line,"%*s %" SCNu64 " %u",&now,&busy)!=2 || busy>1) return 2;
            struct nv_tick t;
            if(!nv_tick(&s,now,busy!=0,&t)){puts("error");continue;}
            out(t.collect_at);printf(" %" PRIu64 " ",t.skipped);out(t.publication_at);printf(" %" PRIu64 "\n",t.elapsed_publication_windows);
        } else if (!strcmp(action,"closed")) {
            if(sscanf(line,"%*s %" SCNu64,&now)!=1) return 2;
            uint64_t skipped;
            if(!nv_closed(&s,now,&skipped))puts("error");else printf("%" PRIu64 "\n",skipped);
        } else if (!strcmp(action,"deadline")) {out(nv_next_deadline(&s));puts("");}
        else return 2;
    }
    return ferror(stdin)?3:0;
}
