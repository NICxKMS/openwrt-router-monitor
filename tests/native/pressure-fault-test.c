#include "pressure.h"
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint32_t state=UINT32_C(0x42bc79ef);
static uint32_t pick(void){
    state^=state<<13;state^=state>>17;state^=state<<5;return state;
}
/* Mutate exact-length input with no terminal NUL; ASan catches accidental
 * C-string reads, including on a zero-byte validly allocated buffer. */
static void mutate(const char *seed,unsigned rounds){
    const size_t n=strlen(seed);
    for(unsigned i=0;i<rounds;i++){
        size_t len=i%11==0?pick()%1025u:n;
        char *s=malloc(len?len:1);assert(s);
        for(size_t j=0;j<len;j++)s[j]=j<n?seed[j]:(char)(pick()&255u);
        if(len)for(unsigned j=0;j<1u+pick()%9u;j++)s[pick()%len]=(char)(pick()&255u);
        struct nv_pressure p={.source_ms=20000};
        bool vm=nv_pressure_vm(s,len,&p);
        bool mem=nv_pressure_mem(s,len,&p);
        bool cpu=nv_pressure_psi(0,s,len,&p);
        bool io=nv_pressure_psi(2,s,len,&p);
        bool net=nv_pressure_softnet(s,len,&p);
        bool irq=nv_pressure_softirq(s,len,&p);
        if(vm)for(unsigned j=0;j<NV_VM_COUNT;j++){
            assert(!p.vm[j].present||p.vm[j].value<=NV_JSON_INT_MAX);
        }
        if(mem)for(unsigned j=0;j<NV_PRESSURE_GAUGES;j++){
            assert(!p.gauge[j].present||p.gauge[j].value<=NV_JSON_INT_MAX);
        }
        if(cpu||io)for(unsigned j=0;j<NV_PSI_COUNT;j++)for(unsigned k=0;k<3;k++)
            assert(!p.psi[j].avg_present[k]||(p.psi[j].avg[k]>=0&&p.psi[j].avg[k]<=100));
        if(net){
            assert(p.softnet_read&&p.core_count<=NV_SOFTNET_MAX);
            for(size_t j=0;j<p.core_count;j++){
                assert(p.core[j].cpu<=4095);
                for(size_t k=0;k<j;k++)assert(p.core[j].cpu!=p.core[k].cpu);
            }
        }else assert(!p.softnet_read);
        /* The second source cannot create zero CPU counters out of absent data. */
        if(!net||!p.core_count)assert(!p.core[0].counter[5].present&&!p.core[0].counter[6].present);
        (void)irq;
        struct nv_pressure z={0};
        bool ok=nv_pressure_zram("zram0",s,len,s,len,&z);
        assert(z.zram_count==(size_t)(ok?1:0));
        if(ok){
            assert(z.zram[0].field[0].present&&z.zram[0].field[1].present&&z.zram[0].field[2].present);
            assert(!nv_pressure_zram("zram0",s,len,NULL,0,&z));
        }
        free(s);
    }
}
int main(void){
    static const char *const seeds[]={
        "pgfault 9007199254740990\npgmajfault 1\npgscan_direct 2\n",
        "Slab: 123 kB\nSReclaimable: 40 kB\nSwapTotal: 0 kB\n",
        "some avg10=0.10 avg60=1.50 avg300=10.00 total=9007199254740991\nfull avg10=2 avg60=3 avg300=4 total=20\n",
        "ffffffff 00000003 0 0 0 0 0 0 0 00000004 00000005 00000006 00000000 1 2\n",
        " CPU0 CPU2\nNET_RX: 200 300\nNET_TX: 100 5\n",
        "200000 100000 150000 0 200000 5 1 2 3\n",
        "bad cpu row\n"
    };
    for(size_t i=0;i<sizeof seeds/sizeof seeds[0];i++)mutate(seeds[i],4096);
    struct nv_pressure p={0};
    const char invalid[]="bad cpu row\n";
    assert(nv_pressure_softnet(invalid,sizeof invalid-1,&p));
    assert(p.softnet_read&&p.core_count==0&&p.invalid_rows==1);
    assert(!p.core[0].counter[0].present);
    printf("PASS deterministic %zu length-delimited pressure source mutations and all-malformed source truth (seed 0x42bc79ef)\n",(sizeof seeds/sizeof seeds[0])*4096u);
    return 0;
}
