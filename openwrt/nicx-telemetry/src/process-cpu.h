#ifndef NICX_PROCESS_CPU_H
#define NICX_PROCESS_CPU_H
#include "core.h"
#define NV_TASK_MAX 512u
#define NV_TASK_TOP 8u
struct nv_task {uint64_t start,ticks;uint32_t pid;char name[65];};
struct nv_tasks {
    uint64_t source_ms,total;
    size_t count;
    bool valid,limited;
    struct nv_task row[NV_TASK_MAX];
};
enum nv_task_status {NV_TASK_BASELINE,NV_TASK_NO_COMPARABLE,NV_TASK_OBSERVED};
struct nv_task_cpu {
    enum nv_task_status status;
    size_t scanned,matched,active,reported;
    bool limited;
    struct {uint32_t pid;char name[65];double pct;} top[NV_TASK_TOP];
};
bool nv_task_parse(const char *text,size_t len,uint32_t pid,struct nv_task *out);
bool nv_capture_tasks(int procfd,struct nv_tasks *out);
bool nv_tasks_measure(const struct nv_tasks *old,const struct nv_tasks *now,struct nv_task_cpu *out);
#endif
