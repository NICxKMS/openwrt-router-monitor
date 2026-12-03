#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(int argc,char **argv){
    if(argc!=4||strcmp(argv[1],"show")||strcmp(argv[3],"latest-handshakes"))return 2;
    if(!strcmp(argv[2],"hang")){sleep(10);return 3;}
    if(!strcmp(argv[2],"large")){for(int i=0;i<20000;i++)putchar('x');return 0;}
    if(!strcmp(argv[2],"bad")){puts("malformed");return 0;}
    if(strcmp(argv[2],"wg0"))return 4;
    puts("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\t0");
    puts("BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\t900");
    return 0;
}
