#include "qualcomm.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
int main(int argc,char **argv){
    assert(argc==3);
    enum nv_diag_kind kind=nv_diag_kind(argv[1]);assert(kind==NV_DIAG_PPE||kind==NV_DIAG_EDMA);
    if(!strcmp(argv[2],"capture")){
        int root=open(".",O_RDONLY);assert(root>=0);
        struct nv_diag_reply r;assert(nv_diag_capture(kind,root,&r));close(root);
        assert(fwrite(r.snapshot,1,r.length,stdout)==r.length&&putchar('\n')!=EOF);return 0;
    }
    char raw[NV_DIAG_SOURCE_BYTES+1],out[12000];
    size_t n=fread(raw,1,sizeof raw,stdin),len;
    if(!nv_diag_parse(kind,argv[2],raw,n,out,sizeof out,&len))return 2;
    assert(fwrite(out,1,len,stdout)==len&&putchar('\n')!=EOF);return 0;
}
