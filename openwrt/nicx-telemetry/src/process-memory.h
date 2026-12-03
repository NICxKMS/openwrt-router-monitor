#ifndef NICX_PROCESS_MEMORY_H
#define NICX_PROCESS_MEMORY_H
#include "core.h"
#define NV_MEM_TASKS 256u
#define NV_SERVICE_ROOTS 96u
enum nv_task_mem_field { NV_TASK_RSS,NV_TASK_PSS,NV_TASK_USS,NV_TASK_ANON,NV_TASK_FILE,NV_TASK_SHMEM,NV_TASK_SWAP_PSS,NV_TASK_HUGE,NV_TASK_SWAP,NV_TASK_MEM_FIELDS };
struct nv_service_root {uint32_t pid;uint64_t start;char name[81],package[161];};
struct nv_service_roots {size_t count;struct nv_service_root row[NV_SERVICE_ROOTS];};
struct nv_task_mem {uint32_t pid,ppid;uint64_t start;uint64_t v[NV_TASK_MEM_FIELDS];uint32_t present;char name[65];};
struct nv_mem_capture {uint64_t source_ms;uint32_t observed,count;bool available;struct nv_task_mem row[NV_MEM_TASKS];};
/* Exact bounded snapshots; failed identity recheck contributes no measurement. */
bool nv_mem_status(const char *s,size_t n,uint32_t pid,struct nv_task_mem *out);
bool nv_mem_smaps(const char *s,size_t n,struct nv_task_mem *out);
bool nv_capture_task_memory(int procfd,bool pss,struct nv_mem_capture *out);
bool nv_mem_identity(int procfd,uint32_t pid,uint64_t *start);
bool nv_mem_label(const char *s,size_t cap,bool package);
#define NV_GRAPH_ROOTS 24u
#define NV_GRAPH_RELATED 12u
struct nv_package_row {
    unsigned root,related[NV_GRAPH_RELATED],count,resolved,unresolved;
    bool limited;
};
struct nv_package_graph {
    bool available;
    unsigned count,omitted;
    struct nv_package_row row[NV_GRAPH_ROOTS];
};
#define NV_CGROUP_ROWS 24u
#define NV_CGROUP_FIELDS 12u
enum nv_cgroup_memory { NV_CG_UNAVAILABLE,NV_CG_INACTIVE,NV_CG_PARTIAL,NV_CG_ACTIVE };
struct nv_cgroup_row {
    char name[81];
    uint64_t dev,ino,source_ms,cpu_ms,v[NV_CGROUP_FIELDS];
    uint32_t present,verified,memory_instances;
    enum nv_cgroup_memory state;
};
struct nv_cgroups {
    bool attempted,agent_verified;
    uint64_t source_ms;
    unsigned discovered,count,cores;
    int32_t cpu[NV_CPU_MAX-1];
    struct nv_cgroup_row row[NV_CGROUP_ROWS];
};
bool nv_capture_cgroups(int proc,int root,const struct nv_service_roots *roots,uint32_t agent,struct nv_cgroups *out);
bool nv_cgroups_ok(const struct nv_cgroups *c);
struct nv_memory_reply {struct nv_mem_capture memory;struct nv_service_roots roots;struct nv_package_graph graph;struct nv_cgroups cgroups;};
bool nv_service_packages(const char *path,struct nv_service_roots *roots);
#endif
