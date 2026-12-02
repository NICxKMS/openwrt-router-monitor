#ifndef NICX_HARDWARE_H
#define NICX_HARDWARE_H
#include "pressure.h"
#include "kernel-memory.h"
#define NV_IRQ_MAX 24u
#define NV_IRQ_CPUS 8u
#define NV_CT_EVENTS 9u
#define NV_STEER_MAX 48u
#define NV_FREQ_MAX 16u
#define NV_SOFTIRQ_TYPES 10u
struct nv_irq_row {uint32_t irq;char action[129];uint64_t count[NV_IRQ_CPUS];char affinity[129],effective[129];};
struct nv_irq_capture {bool available;unsigned cpus,count,omitted,invalid;uint32_t ids[NV_IRQ_CPUS];struct nv_irq_row row[NV_IRQ_MAX];};
struct nv_ct_events {bool available,complete;unsigned rows;struct nv_value count[NV_CT_EVENTS];};
struct nv_steer_row {char name[16],queue[16],mask[129];bool tx;};
struct nv_freq_row {uint32_t id;struct nv_value value[3];};
struct nv_hardware {
    uint64_t source_ms,completed_ms,memory_ms;
    struct nv_irq_capture irq;
    struct nv_kernel_memory memory;
    struct nv_ct_events ct;
    bool steering_ok;
    unsigned steering_seen,steering_count,freq_count;
    struct nv_steer_row steering[NV_STEER_MAX];
    struct nv_freq_row freq[NV_FREQ_MAX];
    struct nv_value softirq[NV_SOFTIRQ_TYPES];
};
extern const char *const nv_ct_names[NV_CT_EVENTS];
extern const char *const nv_softirq_names[NV_SOFTIRQ_TYPES];
bool nv_irq_action(const char *s);
bool nv_irq_parse(const char *s,size_t n,struct nv_irq_capture *out);
bool nv_ct_events_parse(const char *s,size_t n,struct nv_ct_events *out);
bool nv_softirq_parse(const char *s,size_t n,struct nv_value out[NV_SOFTIRQ_TYPES]);
bool nv_steer_mask(const char *s,size_t cap,bool affinity);
bool nv_capture_hardware(int proc,int net,int freq,struct nv_hardware *out,char *text,size_t cap);
#endif
