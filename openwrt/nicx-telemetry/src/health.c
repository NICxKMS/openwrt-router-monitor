#include "health.h"
#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

static uint32_t sat(uint64_t n){return n>NV_LOSS_MAX?NV_LOSS_MAX:(uint32_t)n;}
bool nv_health_snapshot(const struct nv_runtime *r,const struct nv_spool *q,bool adaptive,uint64_t source_ms,struct nv_health *out){
    if(!r||!q||!out||r->dirfd<0||q->dirfd<0||q->poisoned||
       strcmp(r->boot,q->boot)||strcmp(r->producer,q->producer)||q->state.count>NV_SPOOL_ITEMS||source_ms>NV_WIRE_TIME_MAX)return false;
    struct nv_health h={.session_gap=r->state.session_gap,.uncertain=r->state.uncertain,.adaptive=adaptive};
    uint64_t totals[NV_LOSS_REASONS]={0};
    for(unsigned i=0;i<NV_STREAM_COUNT;i++){
        for(unsigned j=0;j<NV_LOSS_REASONS;j++)h.coverage[i][j]=q->state.loss[i][j];
        if(i<NV_PERIODIC_COUNT){
            if(q->state.highwater[i]>r->state.row[i].seq)return false;
            h.coverage[i][NV_SKIPPED]=sat((uint64_t)h.coverage[i][NV_SKIPPED]+r->state.row[i].skipped);
            h.coverage[i][NV_FAILED]=sat((uint64_t)h.coverage[i][NV_FAILED]+r->state.row[i].failed);
        }
        for(unsigned j=0;j<NV_LOSS_REASONS;j++)totals[j]+=h.coverage[i][j];
    }
    // An uncommitted event reservation may be interrupted; absence of
    // an item is not evidence of a confirmed failed occurrence.
    for(unsigned i=0;i<4;i++)if(q->state.reserved[i]>q->state.highwater[NV_PERIODIC_COUNT+i])h.session_gap=true;
    h.local_loss=sat(totals[NV_FAILED]+totals[NV_EVICTED]+totals[NV_PRIVACY]+totals[NV_QUARANTINED]);
    h.skipped=sat(totals[NV_SKIPPED]);h.rejected=sat(totals[NV_REJECTED]);
    size_t bytes=nv_spool_allocated(q);
    h.queue_kb=bytes/1024+(bytes%1024!=0);
    // Count indexed observations, not files or bytes. Pinned observations
    // remain retained until a receipt or fence settles the pending batch.
    h.queue_record_count=q->state.count;
    h.queue_age_known=h.queue_record_count!=0;
    uint64_t oldest=source_ms;
    for(size_t i=0;i<h.queue_record_count;i++){
        uint64_t stamp=q->state.item[i].source;
        if(stamp>source_ms)h.queue_age_known=false;
        if(stamp<oldest)oldest=stamp;
    }
    if(h.queue_age_known)h.queue_oldest_age_ms=source_ms-oldest;
    *out=h;return true;
}
struct writer{char *out;size_t cap,used;bool ok;};
static void writef(struct writer *w,const char *fmt,...) __attribute__((format(printf,2,3)));
static void writef(struct writer *w,const char *fmt,...){
    if(!w->ok)return;
    va_list ap;va_start(ap,fmt);
    int n=vsnprintf(w->out+w->used,w->cap-w->used,fmt,ap);va_end(ap);
    if(n<0||(size_t)n>=w->cap-w->used){w->ok=false;return;}
    w->used+=(size_t)n;
}
static bool fast(unsigned i){return i==0||i==1||i==2||i==4;}
static void uncertainty(struct writer *w,uint32_t mask,bool fast_lane){
    bool comma=false;writef(w,"[");
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)if((mask&(1u<<i))&&fast(i)==fast_lane){
        writef(w,"%s\"%s\"",comma?",":"",nv_stream(i+1)->name);comma=true;
    }
    writef(w,"]");
}
bool nv_wire_health(const struct nv_meta *meta,const struct nv_health *h,const char *session,
    char *out,size_t cap,size_t *len){
    if(!meta||!h||!out||!len||!cap||!meta->revision||meta->revision>NV_MAX_TIME||
       meta->seq>NV_MAX_TIME||meta->source_ms>NV_WIRE_TIME_MAX||
       (h->reader.known&&(!nv_uuid(h->reader.epoch)||h->reader.dropped>NV_LOSS_MAX))||h->queue_kb>NV_JSON_INT_MAX||h->queue_record_count>NV_SPOOL_ITEMS||
       (h->queue_age_known&&(!h->queue_record_count||h->queue_oldest_age_ms>meta->source_ms))||(h->uncertain&~NV_PERIODIC_MASK)||(session&&!nv_uuid(session)))return false;
    uint64_t totals[NV_LOSS_REASONS]={0};
    for(unsigned i=0;i<NV_STREAM_COUNT;i++)for(unsigned j=0;j<NV_LOSS_REASONS;j++){
        if(h->coverage[i][j]>NV_LOSS_MAX)return false;
        totals[j]+=h->coverage[i][j];
    }
    if(h->local_loss!=sat(totals[NV_FAILED]+totals[NV_EVICTED]+totals[NV_PRIVACY]+totals[NV_QUARANTINED])||
       h->skipped!=sat(totals[NV_SKIPPED])||h->rejected!=sat(totals[NV_REJECTED]))return false;
    struct writer w={out,cap,0,true};
    writef(&w,"{\"stream\":\"agent_health\",\"seq\":%" PRIu64 ",\"policy_revision\":%" PRIu64 ",\"source_ms\":%" PRIu64
        ",\"interval_start_ms\":null,\"observed_at\":null,\"status\":\"valid\",\"detail\":{\"coverage\":{\"version\":1,\"streams\":{",
        meta->seq,meta->revision,meta->source_ms);
    bool comma=false;
    for(unsigned i=0;i<NV_STREAM_COUNT;i++){
        bool any=false;for(unsigned j=0;j<NV_LOSS_REASONS;j++)if(h->coverage[i][j])any=true;
        if(!any)continue;
        writef(&w,"%s\"%s\":[",comma?",":"",nv_stream(i+1)->name);
        for(unsigned j=0;j<NV_LOSS_REASONS;j++)writef(&w,"%s%" PRIu32,j?",":"",h->coverage[i][j]);
        writef(&w,"]");comma=true;
    }
    writef(&w,"}},\"local_loss_count\":%" PRIu32 ",\"skipped_slots\":%" PRIu32
        ",\"server_rejected_count\":%" PRIu32,
        h->local_loss,h->skipped,h->rejected);
    if(h->reader.known)writef(&w,",\"reader_dropped_occurrences\":%" PRIu32 ",\"reader_epoch\":\"%s\"",h->reader.dropped,h->reader.epoch);
    else writef(&w,",\"reader_dropped_occurrences\":null");
    writef(&w,",\"reader_backlog_discard_uncertain\":%s",(!h->reader.known||h->reader.uncertain)?"true":"false");
    if(session)writef(&w,",\"session_epoch\":\"%s\"",session);
    writef(&w,",\"session_gap_uncertain\":%s,\"uncertain_fast_streams\":",h->session_gap?"true":"false");
    uncertainty(&w,h->uncertain,true);writef(&w,",\"uncertain_slow_streams\":");uncertainty(&w,h->uncertain,false);
    writef(&w,",\"queue_record_count\":%zu,\"queue_oldest_age_ms\":",h->queue_record_count);
    if(h->queue_age_known)writef(&w,"%" PRIu64,h->queue_oldest_age_ms);
    else writef(&w,"null");
    writef(&w,",\"queue_allocated_kb\":%" PRIu64 ",\"adaptive_active\":%u,\"source_uptime_s\":%" PRIu64 ".%03" PRIu64 "}}",
        h->queue_kb,h->adaptive?1u:0u,meta->source_ms/1000,meta->source_ms%1000);
    if(!w.ok)return false;
    size_t budget=w.used;
    for(size_t i=0;i<w.used;i++)if(out[i]==':'||out[i]==',')budget++;
    if(budget>nv_stream(17)->max_bytes)return false;
    *len=w.used;return true;
}
