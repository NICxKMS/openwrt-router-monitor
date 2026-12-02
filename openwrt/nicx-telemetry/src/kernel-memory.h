#ifndef NICX_KERNEL_MEMORY_H
#define NICX_KERNEL_MEMORY_H
#include "pressure.h"
#define NV_KMEM_KEYS 29u
#define NV_KMEM_ACCOUNT 17u
#define NV_KMEM_ZONES 16u
#define NV_KMEM_RANK 12u
#define NV_KMEM_RES 32u
#define NV_KMEM_SOCKET_ROWS 6u
#define NV_KMEM_SOCKET_FIELDS 7u
struct nv_kmem_zone {char name[41];struct nv_value field[7];};
struct nv_kmem_buddy {char name[41];unsigned orders;uint64_t blocks[20];};
struct nv_kmem_rank {char name[161];uint64_t bytes,count;};
struct nv_kmem_reservation {char name[65],id[29];uint64_t bytes;bool no_map,reusable;};
struct nv_kernel_memory {
    bool captured,account_complete,slab_read,alloc_read,res_read;
    struct nv_value page_kb,dt_ram,account[NV_KMEM_ACCOUNT],kernel[NV_KMEM_KEYS],swap[2];
    int64_t difference;
    struct nv_value sockets[NV_KMEM_SOCKET_ROWS][NV_KMEM_SOCKET_FIELDS];
    unsigned zones,buddies,slabs,allocations,reservations,zrams;
    struct nv_kmem_zone zone[NV_KMEM_ZONES];
    struct nv_kmem_buddy buddy[NV_KMEM_ZONES];
    struct nv_kmem_rank slab[NV_KMEM_RANK],alloc[NV_KMEM_RANK];
    struct nv_kmem_reservation reservation[NV_KMEM_RES];
    struct nv_zram zram[NV_ZRAM_MAX];
};
extern const char *const nv_kmem_keys[NV_KMEM_KEYS],*const nv_kmem_account[NV_KMEM_ACCOUNT];
extern const char *const nv_kmem_zone_keys[7],*const nv_kmem_socket_rows[NV_KMEM_SOCKET_ROWS],*const nv_kmem_socket_fields[NV_KMEM_SOCKET_FIELDS];
bool nv_kmem_meminfo(const char *s,size_t n,struct nv_kernel_memory *out);
bool nv_kmem_zones(const char *s,size_t n,struct nv_kernel_memory *out);
bool nv_kmem_buddy(const char *s,size_t n,struct nv_kernel_memory *out);
bool nv_kmem_rank(const char *s,size_t n,bool slab,uint64_t page_kb,struct nv_kernel_memory *out);
bool nv_kmem_sockets(const char *s,size_t n,struct nv_kernel_memory *out);
/* Reads fixed kernel files and directory entries only; no controller writes. */
typedef bool (*nv_reservation_id_fn)(void *arg,const char *node,char id[29]);
void nv_kmem_capture(int proc,int block,int dt,char *scratch,size_t cap,nv_reservation_id_fn identify,void *arg,struct nv_kernel_memory *out);
bool nv_kmem_ok(const struct nv_kernel_memory *m);
bool nv_kmem_measured(const struct nv_kernel_memory *m,bool full);
#endif
