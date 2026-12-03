#ifndef NICX_SCHEDULE_H
#define NICX_SCHEDULE_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Compatible with the JS wire's exact safe integer range. UINT64_MAX
 * is internal only and never serialized. */
#define NV_MAX_TIME UINT64_C(9007199254740991)
#define NV_NONE UINT64_MAX
#define NV_PERIODIC_COUNT 17
#define NV_STREAM_COUNT 21

enum nv_mode { NV_INTERVAL = 0, NV_COUNT = 1 };
enum nv_priority { NV_ACCOUNTING, NV_CORE, NV_NORMAL, NV_OPTIONAL, NV_CRITICAL };
struct nv_definition {
    unsigned code;
    const char *name;
    uint32_t sample_s, publish_s, min_s, max_s, max_points, max_bytes;
    enum nv_priority priority;
};
extern const struct nv_definition nv_registry[NV_STREAM_COUNT];
const struct nv_definition *nv_stream(unsigned code);
struct nv_policy {
    bool enabled;
    enum nv_mode mode;
    uint32_t publish_s, sample_s, points;
};
struct nv_schedule {
    unsigned code;
    struct nv_policy policy;
    uint64_t next_ordinal, last_publication_window, last_now, last_attempt;
};
struct nv_tick {
    uint64_t collect_at, skipped, publication_at, elapsed_publication_windows;
};
bool nv_validate(unsigned code,const struct nv_policy *p);
struct nv_policy nv_default(unsigned code);
bool nv_init(struct nv_schedule *s,unsigned code,const struct nv_policy *p,uint64_t now);
bool nv_update(struct nv_schedule *s,const struct nv_policy *p,uint64_t now);
bool nv_tick(struct nv_schedule *s,uint64_t now,bool busy,struct nv_tick *out);
/* Slow lane: advance only closed slots while another job is active.
 * The current open slot remains eligible, as in v2_account_tails. */
bool nv_closed(struct nv_schedule *s,uint64_t now,uint64_t *skipped);
uint64_t nv_next_deadline(const struct nv_schedule *s);

bool nv_init_open(struct nv_schedule *s,unsigned code,const struct nv_policy *p,uint64_t now);
struct nv_retired {
    bool changed;
    uint64_t skipped, publication_at, publication_windows;
};
/* Transactional planning only; journal retired effects and revision before
 * applying next. On failure both output arrays are unchanged. */
bool nv_plan_reload(const struct nv_schedule current[NV_PERIODIC_COUNT],
    const struct nv_policy policies[NV_PERIODIC_COUNT],uint64_t now,
    struct nv_schedule next[NV_PERIODIC_COUNT],struct nv_retired retired[NV_PERIODIC_COUNT]);

bool nv_due(const struct nv_schedule *s,uint64_t now);
/* Only advances publication state; preserves collect_at/skipped in out. */
bool nv_publish(struct nv_schedule *s,uint64_t now,struct nv_tick *out);
bool nv_last_slot_recent(const struct nv_schedule *s,uint64_t now);
uint64_t nv_next_future_deadline(const struct nv_schedule *s,uint64_t now);
#endif
