#define _GNU_SOURCE
#include "daemon.h"
#include "config.h"
#include "release-channel.h"
#include "scope.h"
#include "driver.h"
#include "upload.h"
#include "structural.h"
#include "log-reader.h"
#include "diagnostic.h"
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stddef.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define STATE_LIMIT (2u*1024u*1024u)
struct daemon_state {
    struct nv_scope scope;
    struct nv_driver driver;
    struct nv_upload upload;
    struct nv_configuration cfg;
    const struct nv_daemon_paths *paths;
    struct uloop_timeout status_timer,log_timer;
    struct nv_log_reader logs;
    struct nv_child environment_child;
    uint64_t environment_until,environment_retry_at;
    struct nv_diagnostic diagnostic;
    struct uloop_signal reload_signal;
    int root,credentials,pid_dir;
    bool failed,config_error;
    unsigned status_ticks;
    bool inventory_loaded;
    struct nv_inventory inventory;
};
/* Production paths are fixed by daemon-main.c; existing synthetic daemon
 * fixtures have no installed APK and exercise the unchanged generic scope. */
static bool channel_matches(const struct nv_daemon_paths *p,const char *origin){
#ifdef NV_DAEMON_FIXTURE
    if(!p->package_version&&!p->package_version_file)return true;
#endif
    const char *expected=nv_channel_origin(p->package_version);
    return expected&&origin&&!strcmp(expected,origin)&&
        nv_channel_version_matches(p->package_version_file,p->package_version);
}
static bool upload_scope_current(void *arg){
    struct daemon_state *d=arg;
    if(!channel_matches(d->paths,d->scope.origin))return false;
    /* A committed different destination is a scope change, not a
     * withdrawal of consent. Preserve the source queue and stop transport. */
    struct nv_local_settings current;
    if(nv_load_settings(d->paths->config,&current)&&current.origin[0]&&
       strcmp(current.origin,d->scope.origin))return false;
    return true;
}
/* Reuse the bounded, exec-only child supervisor. This job identity is
 * private to the probe and never enters collector scheduling or accounting. */
static void environment_done(void *arg,const struct nv_job *job,bool ok,const void *data,size_t len){
    struct daemon_state *d=arg;
    (void)job;
    if(!d->upload.running)return;
    uint64_t now;
    if(!nv_boot_ms(&now))return;
    if(ok&&len==1&&data&&*(const char *)data=='1'&&upload_scope_current(d)){
        d->environment_until=now+300000u;
        d->environment_retry_at=0;
        (void)nv_upload_kick(&d->upload);
    }else{
        d->environment_until=0;
        d->environment_retry_at=now+60000u;
    }
}
static bool upload_environment_ready(void *arg){
    struct daemon_state *d=arg;
#ifdef NV_DAEMON_FIXTURE
    /* Existing generic offline daemon fixtures are not installed APKs. */
    if(!d->paths->package_version&&!d->paths->package_version_file)return true;
#endif
    uint64_t now;
    if(!upload_scope_current(d)||!nv_boot_ms(&now))return false;
    if(now<d->environment_until)return true;
    if(nv_child_busy(&d->environment_child)||now<d->environment_retry_at)return false;
    const char *environment=!strcmp(d->scope.origin,"https://beta.router.nicx.me")?"beta":"production";
    char *const argv[]={(char *)d->paths->http_helper,"--environment",(char *)environment,NULL};
    struct nv_job job={.code=1,.seq=1,.revision=1,.slot=now};
    if(!nv_child_start(&d->environment_child,d->paths->http_helper,argv,&job,1,environment_done,d))
        d->environment_retry_at=now+60000u;
    return false;
}
static bool same_scope(struct daemon_state *d,const struct nv_local_settings *s){
    return s->enabled&&s->protocol_v2&&!strcmp(s->origin,d->scope.origin)&&!strcmp(s->device,d->scope.spool.device);
}
static bool authorize(void *arg,uint32_t *allowed){
    struct daemon_state *d=arg;struct nv_local_settings current;
    if(d->config_error||!nv_load_settings(d->paths->config,&current)||!same_scope(d,&current)){nv_log_reader_stop(&d->logs);return false;}
    if((current.private_allowed&NV_LOG_MASK)!=NV_LOG_MASK)nv_log_reader_stop(&d->logs);
    *allowed=current.private_allowed;return true;
}
#ifdef NV_DAEMON_FIXTURE
/* Exercise the real authorization callback, including an opt-out observed
 * between reader ticks. These directories contain only committed fixture UCI. */
bool nv_daemon_fixture_consent(const char *allowed_path,const char *withdrawn_path){
    struct nv_daemon_paths paths={.config=allowed_path};
    struct daemon_state d={.paths=&paths};
    struct nv_local_settings cfg;
    if(!nv_load_settings(allowed_path,&cfg))return false;
    memcpy(d.scope.origin,cfg.origin,sizeof d.scope.origin);
    memcpy(d.scope.spool.device,cfg.device,sizeof d.scope.spool.device);
    nv_log_reader_init(&d.logs);d.logs.enabled=true;
    struct nv_log_event event;
    const char message[]="fixture: ordinary event";
    if(nv_log_parse_event(1,5,false,message,sizeof message-1,&event)!=NV_LOG_SAFE)return false;
    nv_log_add(&d.logs.buffer,&event,1000,5);
    uint32_t allowed=0;
    if(d.logs.buffer.count!=1||!authorize(&d,&allowed)||(allowed&NV_LOG_MASK)!=NV_LOG_MASK||
       !d.logs.enabled||d.logs.buffer.count!=1)return false;
    // Uninterrupted consent leaves the reader's pending group unchanged.
    if(!authorize(&d,&allowed)||d.logs.buffer.count!=1||!d.logs.enabled)return false;
    paths.config=withdrawn_path;
    if(!authorize(&d,&allowed)||(allowed&NV_LOG_MASK)||d.logs.enabled||d.logs.buffer.count)return false;
    // Consent is restored and reloaded before the next reader tick.
    paths.config=allowed_path;
    if(!authorize(&d,&allowed)||(allowed&NV_LOG_MASK)!=NV_LOG_MASK||d.logs.buffer.count)return false;
    d.logs.enabled=true;
    if(nv_log_parse_event(2,5,false,message,sizeof message-1,&event)!=NV_LOG_SAFE)return false;
    nv_log_add(&d.logs.buffer,&event,2000,5);
    bool ok=d.logs.buffer.count==1&&d.logs.buffer.rows[0].count==1;
    nv_log_reader_stop(&d.logs);return ok;
}
#endif
static void settled(void *arg){
    struct daemon_state *d=arg;
    if(d->driver.loop.running&&!nv_loop_kick(&d->driver.loop)){
        d->failed=true;nv_loop_stop(&d->driver.loop);
    }
}
static int dir(const char *p){return p?open(p,O_RDONLY|O_DIRECTORY|O_CLOEXEC):-1;}
static int private_dir(const char *p){
    if(mkdir(p,0700)&&errno!=EEXIST)return -1;
    int fd=open(p,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    struct stat st;
    if(fd>=0&&(fstat(fd,&st)||st.st_uid!=geteuid()||(st.st_mode&0777)!=0700)){close(fd);return -1;}
    return fd;
}
static bool private_regular(int fd){
    struct stat st;
    return !fstat(fd,&st)&&S_ISREG(st.st_mode)&&st.st_uid==geteuid()&&(st.st_mode&0777)==0600&&st.st_nlink==1;
}
static bool atomic_text(int parent,const char *name,const char *temporary,const char *text,size_t len){
    int old=openat(parent,temporary,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(old>=0){
        bool ok=private_regular(old);close(old);
        if(!ok||unlinkat(parent,temporary,0))return false;
    }else if(errno!=ENOENT)return false;
    int fd=openat(parent,temporary,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(fd<0)return false;
    bool ok=!fchmod(fd,0600);size_t used=0;
    while(ok&&used<len){
        ssize_t n=write(fd,text+used,len-used);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)ok=false;else used+=(size_t)n;
    }
    if(close(fd))ok=false;
    if(ok)ok=!renameat(parent,temporary,parent,name);
    if(!ok)(void)unlinkat(parent,temporary,0);
    return ok;
}
static bool pidfile(struct daemon_state *d){
    if(mkdirat(d->root,"lock",0700)&&errno!=EEXIST)return false;
    d->pid_dir=openat(d->root,"lock",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    struct stat st;
    if(d->pid_dir<0||fstat(d->pid_dir,&st)||st.st_uid!=geteuid()||(st.st_mode&0777)!=0700)return false;
    char text[32];int n=snprintf(text,sizeof text,"%ld\n",(long)getpid());
    return n>0&&(size_t)n<sizeof text&&atomic_text(d->pid_dir,"pid","pid.new",text,(size_t)n);
}
static const char *status_name(const struct daemon_state *d){
    if(d->failed)return "native_runtime_failed";
    if(d->config_error)return "configuration_invalid";
    if(!d->upload.permitted)return "local_authorization_unavailable";
    switch(d->upload.status){
        case NV_UPLOAD_CREDENTIAL:return "credential_unavailable";
        case NV_UPLOAD_AUTH:return "credentials_rejected";
        case NV_UPLOAD_REVIEW:return "isolated_payload_requires_review";
        case NV_UPLOAD_BACKOFF:
            switch(d->upload.server_error){
                case NV_SERVER_REG_DAILY:return "registration_daily_quota";
                case NV_SERVER_REG_IDENTITY:return "registration_identity_quota";
                case NV_SERVER_REG_UNAVAILABLE:return "registration_storage_unavailable";
                case NV_SERVER_REG_LIMIT:return "registration_storage_limit";
                default:return "upload_backoff";
            }
        case NV_UPLOAD_ERROR:return "transport_local_failure";
        default:return "";
    }
}
static bool status_append(char *text,size_t cap,size_t *used,const char *fmt,...) __attribute__((format(printf,4,5)));
static bool status_append(char *text,size_t cap,size_t *used,const char *fmt,...){
    if(*used>=cap)return false;
    va_list ap;va_start(ap,fmt);int n=vsnprintf(text+*used,cap-*used,fmt,ap);va_end(ap);
    if(n<0||(size_t)n>=cap-*used)return false;
    *used+=(size_t)n;return true;
}
static bool status_write(struct daemon_state *d,bool running){
    uint64_t bytes,now;
    struct nv_health h;
    if(!nv_boot_ms(&now)||!nv_scope_allocated(&d->scope,&bytes)||
       !nv_health_snapshot(&d->scope.runtime,&d->scope.spool,d->driver.governor.active,now,&h))return false;
    // Reserve two complete 8 KiB status files (old and atomic replacement)
    // and one PID page. This is tmpfs allocation, not process PSS.
    uint64_t page=d->scope.spool.page;
    uint64_t extra=page*(2*((8192+page-1)/page)+1);
    if(extra>STATE_LIMIT||bytes>STATE_LIMIT-extra)return false;
    bytes+=extra;
    char text[8192];
    int n=snprintf(text,sizeof text,
        "{\"running\":%s,\"status_uptime_s\":%" PRIu64 ".%03" PRIu64
        ",\"protocol_version\":2,\"native\":true,\"boot_id\":\"%s\",\"device_id\":\"%s\",\"producer_id\":\"%s\""
        ",\"queue_bytes\":%zu,\"queue_limit_bytes\":%u,\"state_bytes\":%" PRIu64
        ",\"state_limit_bytes\":%u,\"dropped_samples\":%" PRIu32 ",\"skipped_slots\":%" PRIu32
        ",\"server_rejected_count\":%" PRIu32 ",\"last_ack_uptime_ms\":%" PRIu64
        ",\"last_http\":%" PRIu32 ",\"policy_revision\":%" PRIu64 ",\"adaptive_sampling\":%s"
        ",\"session_gap_uncertain\":%s,\"cloud_diagnostics_enabled\":%s,\"last_error\":\"%s\"",
        running?"true":"false",now/1000,now%1000,d->scope.spool.boot,d->scope.spool.device,d->scope.spool.producer,
        nv_spool_allocated(&d->scope.spool),NV_SPOOL_BYTES,bytes,STATE_LIMIT,h.local_loss,h.skipped,h.rejected,
        d->upload.have_receipt?d->upload.last_receipt_ms:0,d->upload.last_http,d->scope.runtime.state.revision,
        h.adaptive?"true":"false",h.session_gap?"true":"false",(d->upload.allowed&NV_DIAG_MASK)?"true":"false",status_name(d));
    if(n<=0||(size_t)n>=sizeof text)return false;
    size_t used=(size_t)n;
    if(!status_append(text,sizeof text,&used,",\"destination_identity_verified\":%s",
        running&&d->environment_until>now?"true":"false"))return false;
    if(!status_append(text,sizeof text,&used,",\"queue_record_count\":%zu,\"queue_oldest_age_ms\":",h.queue_record_count))return false;
    if(h.queue_age_known){
        if(!status_append(text,sizeof text,&used,"%" PRIu64,h.queue_oldest_age_ms))return false;
    }else if(!status_append(text,sizeof text,&used,"null"))return false;
    if(!status_append(text,sizeof text,&used,",\"pressure_reason\":\"%s\",\"emergency_protection\":%s,\"last_receipt_encoding\":%s,\"applied_policies\":{",
        nv_pressure_reason_name(d->driver.governor.reason),d->driver.governor.emergency?"true":"false",
        !d->upload.receipt_encoding_known?"null":d->upload.receipt_gzip?"\"gzip\"":"\"plain\""))return false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        const struct nv_policy *p=&d->scope.runtime.state.row[i].policy;
        if(!status_append(text,sizeof text,&used,"%s\"%s\":{\"enabled\":%s,\"mode\":\"%s\",\"sample_s\":%" PRIu32 ",\"publish_s\":%" PRIu32 ",\"points\":%" PRIu32 "}",
            i?",":"",nv_stream(i+1)->name,p->enabled?"true":"false",p->mode==NV_INTERVAL?"interval":"count",p->sample_s,p->publish_s,p->points))return false;
    }
    if(!status_append(text,sizeof text,&used,"},\"uncertain_streams\":["))return false;
    bool comma=false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++)if(h.uncertain&(1u<<i)){
        if(!status_append(text,sizeof text,&used,"%s\"%s\"",comma?",":"",nv_stream(i+1)->name))return false;
        comma=true;
    }
    if(!status_append(text,sizeof text,&used,"],\"reader_backlog_discard_uncertain\":%s,\"collector_attempts\":{",
        (!d->driver.reader.known||d->driver.reader.uncertain)?"true":"false"))return false;
    for(unsigned i=0;i<NV_PERIODIC_COUNT;i++){
        const struct nv_attempt_health *a=&d->driver.loop.attempt[i];
        if(!status_append(text,sizeof text,&used,"%s\"%s\":",i?",":"",nv_stream(i+1)->name))return false;
        if(a->known){
            if(!status_append(text,sizeof text,&used,"{\"finished_ms\":%" PRIu64 ",\"lag_ms\":%" PRIu64 ",\"duration_ms\":%" PRIu64 ",\"published\":%s}",
                a->finished_ms,a->lag_ms,a->duration_ms,a->published?"true":"false"))return false;
        }else if(!status_append(text,sizeof text,&used,"null"))return false;
    }
    return status_append(text,sizeof text,&used,"}}\n")&&atomic_text(d->root,"status.json","status.new",text,used);
}
static void stop(struct daemon_state *d,bool failed){
    if(nv_child_busy(&d->environment_child))(void)nv_child_cancel(&d->environment_child,&d->environment_child.job);
    d->failed|=failed;(void)nv_diagnostic_cancel(&d->diagnostic,false);nv_log_reader_stop(&d->logs);nv_upload_stop(&d->upload);nv_loop_stop(&d->driver.loop);
}
static bool pressure_enter(void *arg){
    struct daemon_state *d=arg;return nv_diagnostic_cancel(&d->diagnostic,false);
}
static bool diagnostic_authorized(void *arg){
    struct daemon_state *d=arg;uint32_t current=0;
    return d->upload.running&&(d->upload.allowed&NV_DIAG_MASK)&&authorize(d,&current)&&(current&NV_DIAG_MASK);
}
static bool diagnostic_ready(void *arg){
    struct daemon_state *d=arg;
    return d->driver.loop.running&&!d->driver.governor.active&&!d->driver.slow_child.active&&
        !d->driver.external_slow_busy&&d->paths->debug_root;
}
static void diagnostic_busy(void *arg,bool busy){
    struct daemon_state *d=arg;d->driver.external_slow_busy=busy;
}
static void diagnostic_settled(void *arg,bool ok){
    struct daemon_state *d=arg;
    if(!ok){stop(d,true);return;}
    if(d->driver.loop.running&&!nv_loop_kick(&d->driver.loop)){stop(d,true);return;}
    if(d->upload.running&&!nv_upload_kick(&d->upload))stop(d,true);
}
static bool diagnostic_poll_ready(void *arg){
    struct daemon_state *d=arg;return nv_diagnostic_ready(&d->diagnostic);
}
static bool diagnostic_start(void *arg,const struct nv_diagnostic_job *job){
    struct daemon_state *d=arg;return nv_diagnostic_start(&d->diagnostic,job,d->scope.runtime.state.revision);
}
static bool cadence(struct daemon_state *d){
    uint64_t now;
    struct nv_metadata meta;
    if(!nv_boot_ms(&now)||!nv_structural_cadence(&d->scope.spool,&d->scope.runtime,now)||
       !nv_load_metadata(d->paths->config,&meta)||!nv_structural_metadata(&d->scope.spool,&meta,d->scope.runtime.state.revision,now))return false;
    if(!d->paths->inventory_root)return true;
    int root=dir(d->paths->inventory_root);if(root<0)return true;
    if(!d->inventory_loaded){nv_inventory_read(root,&d->inventory);d->inventory_loaded=true;}
    struct nv_capabilities c;nv_capabilities_read(root,&d->inventory,&c);close(root);
    return nv_structural_inventory(&d->scope.spool,&d->inventory,&c,d->scope.runtime.state.revision,now);
}
static bool logs_tick(struct daemon_state *d){
    if(!upload_scope_current(d))return false;
    uint64_t now;uint32_t current=0;
    bool allowed=authorize(d,&current);
    if(!allowed)current=0;
    // Withdrawal is sticky until explicit local reload, and must purge
    // queued private observations before the reader can publish again.
    if(allowed)d->upload.allowed&=current;
    uint32_t effective=allowed?d->upload.allowed:0;
    if(d->diagnostic.busy&&(!(effective&NV_DIAG_MASK)||d->driver.governor.active)&&
       !nv_diagnostic_cancel(&d->diagnostic,!(effective&NV_DIAG_MASK)))return false;
    if(!nv_boot_ms(&now)||!nv_spool_withdraw(&d->scope.spool,NV_PRIVATE_MASK&~effective))return false;
    if(!nv_log_reader_tick(&d->logs,&d->scope.spool,d->scope.runtime.state.revision,now,
        (effective&NV_LOG_MASK)==NV_LOG_MASK,d->cfg.local.log_severity,d->paths->capture_helper,d->paths->ubus_socket))return false;
    d->driver.reader=(struct nv_reader_health){.known=nv_uuid(d->logs.epoch),.uncertain=d->logs.buffer.uncertain,.dropped=d->logs.buffer.dropped};
    memcpy(d->driver.reader.epoch,d->logs.epoch,37);
    return true;
}
static void log_tick(struct uloop_timeout *t){
    struct daemon_state *d=(struct daemon_state *)((char *)t - offsetof(struct daemon_state,log_timer));
    if(!channel_matches(d->paths,d->scope.origin)){stop(d,true);return;}
    if(!logs_tick(d)||uloop_timeout_set(t,5000))stop(d,true);
}
static void status_tick(struct uloop_timeout *t){
    struct daemon_state *d=(struct daemon_state *)((char *)t - offsetof(struct daemon_state,status_timer));
    if(!channel_matches(d->paths,d->scope.origin)){stop(d,true);return;}
    // Reconcile bounded spool files every minute, before exposing health.
    if(++d->status_ticks>=6){
        d->status_ticks=0;
        if(!nv_spool_audit(&d->scope.spool)||!cadence(d)){stop(d,true);return;}
    }
    uint64_t now;
    if(!d->upload.running||!nv_boot_ms(&now)||!nv_driver_guard(&d->driver,now)||!status_write(d,true)||uloop_timeout_set(t,10000))stop(d,true);
}
static void reload(struct uloop_signal *sig){
    struct daemon_state *d=(struct daemon_state *)((char *)sig - offsetof(struct daemon_state,reload_signal));
    if(!channel_matches(d->paths,d->scope.origin)){stop(d,true);return;}
    struct nv_configuration next;
    if(!nv_load_configuration(d->paths->config,&next)){
        // Keep last valid scheduling policy, but live authorization
        // fails closed on the next transport check.
        d->config_error=true;(void)nv_diagnostic_cancel(&d->diagnostic,true);nv_log_reader_stop(&d->logs);(void)nv_upload_kick(&d->upload);(void)status_write(d,true);return;
    }
    if(!next.local.enabled){stop(d,false);return;}
    if(!same_scope(d,&next.local)){stop(d,true);return;}
    // Seal buffered events under their original policy. Never emit them
    // when consent was withdrawn or the severity policy changed.
    uint64_t now;
    uint32_t current=0;
    if(!nv_boot_ms(&now)){stop(d,true);return;}
    if(authorize(d,&current)&&(current&d->upload.allowed&next.local.private_allowed&NV_LOG_MASK)==NV_LOG_MASK&&
       d->cfg.local.log_severity==next.local.log_severity){
        if(!nv_log_flush(&d->logs.buffer,&d->scope.spool,d->scope.runtime.state.revision,now)){stop(d,true);return;}
    }else nv_log_reader_stop(&d->logs);
    struct nv_offload offload={0};(void)nv_load_offload(d->paths->config,&offload);
    if(!nv_driver_reload(&d->driver,next.policies,offload)){
        d->config_error=true;(void)nv_diagnostic_cancel(&d->diagnostic,true);nv_log_reader_stop(&d->logs);(void)nv_upload_kick(&d->upload);(void)status_write(d,true);return;
    }
    if(d->driver.slow_child.active&&d->driver.slow_child.job.code==6&&
       (d->driver.src.probes.enabled!=next.local.probes.enabled||
        strcmp(d->driver.src.probes.ipv4,next.local.probes.ipv4)||strcmp(d->driver.src.probes.ipv6,next.local.probes.ipv6))){
        if(!nv_child_cancel(&d->driver.slow_child,&d->driver.slow_child.job)){stop(d,true);return;}
    }
    if(d->driver.slow_child.active&&d->driver.slow_child.job.code==14&&
       (d->cfg.local.adguard_details_enabled!=next.local.adguard_details_enabled||d->cfg.local.autorate_enabled!=next.local.autorate_enabled||d->cfg.local.adguard_enabled!=next.local.adguard_enabled||d->cfg.local.adguard_port!=next.local.adguard_port||strcmp(d->cfg.local.adguard_address,next.local.adguard_address))){
        if(!nv_child_cancel(&d->driver.slow_child,&d->driver.slow_child.job)){stop(d,true);return;}
    }
    if(!nv_driver_set_uplinks(&d->driver,&next.local.uplinks)){stop(d,true);return;}
    d->driver.src.adguard_details_enabled=next.local.adguard_details_enabled;
    d->driver.src.autorate_enabled=next.local.autorate_enabled;
    d->driver.src.adguard_enabled=next.local.adguard_enabled;
    d->driver.src.adguard_port=next.local.adguard_port;
    memcpy(d->driver.src.adguard_address,next.local.adguard_address,sizeof d->driver.src.adguard_address);
    d->driver.src.probes=next.local.probes;
    d->driver.src.adaptive_sampling=next.local.adaptive_sampling;
    if(!next.local.adaptive_sampling){d->driver.governor=(struct nv_governor){0};d->driver.guard_cpu_valid=false;}
    // Enrollment can create or replace the credential directory while
    // the service is running. Drop the old descriptor even on failure.
    int credentials=open(d->paths->credentials,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    if(d->credentials>=0)close(d->credentials);
    d->credentials=credentials;d->upload.credential_dir=credentials;
    d->cfg=next;d->config_error=false;
    if(!nv_boot_ms(&now)||!nv_driver_guard(&d->driver,now)||!cadence(d)||!nv_upload_reload(&d->upload,next.local.private_allowed)||!logs_tick(d)||!status_write(d,true))stop(d,true);
}
static bool read_boot(const char *path,char boot[37]){
    int fd=dir(path);if(fd<0)return false;
    char text[64];size_t n=0;
    bool ok=nv_read_at(fd,"boot_id",text,sizeof text,&n)&&n==37&&text[36]=='\n';
    close(fd);if(!ok)return false;
    memcpy(boot,text,36);boot[36]=0;return nv_uuid(boot);
}
static bool reap(struct daemon_state *d){
    if(nv_child_busy(&d->environment_child))(void)nv_child_cancel(&d->environment_child,&d->environment_child.job);
    (void)nv_diagnostic_cancel(&d->diagnostic,false);nv_log_reader_stop(&d->logs);nv_upload_stop(&d->upload);nv_loop_stop(&d->driver.loop);
    if(nv_child_busy(&d->driver.traffic_child))
        (void)nv_child_cancel(&d->driver.traffic_child,&d->driver.traffic_child.job);
    if(nv_child_busy(&d->driver.slow_child))
        (void)nv_child_cancel(&d->driver.slow_child,&d->driver.slow_child.job);
    uint64_t start,now;if(!nv_boot_ms(&start))return false;
    while(nv_child_busy(&d->environment_child)||d->diagnostic.busy||d->logs.active||!nv_upload_reaped(&d->upload)||nv_child_busy(&d->driver.traffic_child)||nv_child_busy(&d->driver.slow_child)){
        if(uloop_run_timeout(50)<0||!nv_boot_ms(&now)||now-start>=2000)return false;
    }
    return nv_driver_destroy(&d->driver);
}
int nv_daemon_run(const struct nv_daemon_paths *p){
    if(!p||!p->config||!p->state||!p->credentials||!p->capture_helper||!p->http_helper)return 1;
    static struct daemon_state d;
    memset(&d,0,sizeof d);nv_child_init(&d.environment_child);nv_log_reader_init(&d.logs);d.root=d.credentials=d.pid_dir=-1;d.paths=p;
    if(!nv_load_configuration(p->config,&d.cfg))return 1;
    if(!d.cfg.local.enabled)return 0;
    if(!channel_matches(p,d.cfg.local.origin))return 1;
    if(!nv_driver_policies_supported(d.cfg.policies))return 1;
    char boot[37];uint64_t now;
    if(!read_boot(p->boot_dir,boot))return 1;
    d.root=private_dir(p->state);
    if(d.root<0)return 1;
    // Missing credentials still permits offline core collection and
    // status. A later procd reload/restart reopens the private directory.
    d.credentials=open(p->credentials,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    if(!nv_scope_open(&d.scope,d.root,d.cfg.local.origin,d.cfg.local.device,boot,d.cfg.policies,UINT64_MAX))goto early;
    struct nv_driver_sources src={.proc=dir(p->proc),.zone=dir(p->zone),.netfilter=dir(p->netfilter),
        .overlay=dir(p->overlay),.tmp=dir(p->tmp),.clock_proof=p->clock_proof,
        .proc_path=p->proc,.helper=p->capture_helper,.credentials=p->credentials,.ubus_socket=p->ubus_socket,.net_class=p->net_class,
        .adaptive_sampling=d.cfg.local.adaptive_sampling,.probes=d.cfg.local.probes,.uplinks=d.cfg.local.uplinks,
        .adguard_details_enabled=d.cfg.local.adguard_details_enabled,.autorate_enabled=d.cfg.local.autorate_enabled,.adguard_enabled=d.cfg.local.adguard_enabled,.adguard_port=d.cfg.local.adguard_port,
        .pressure_enter=pressure_enter,.pressure_arg=&d};
    memcpy(src.adguard_address,d.cfg.local.adguard_address,sizeof src.adguard_address);
    (void)nv_load_offload(p->config,&src.offload);
    bool loop_ready=!uloop_init(),driver_ready=false,upload_ready=false,signal_ready=false;
    if(!loop_ready)goto done;
    driver_ready=nv_driver_init(&d.driver,&d.scope.runtime,&d.scope.spool,&src);
    if(!driver_ready)goto done;
    if(!cadence(&d)){d.failed=true;goto done;}
    struct nv_diagnostic_ops diag_ops={.authorized=diagnostic_authorized,.ready=diagnostic_ready,.busy=diagnostic_busy,.settled=diagnostic_settled};
    nv_diagnostic_init(&d.diagnostic,&d.scope.spool,p->capture_helper,p->proc,p->net_class,p->debug_root,&diag_ops,&d);
    struct nv_upload_ops ops={.scope_current=upload_scope_current,.environment_ready=upload_environment_ready,.consent=authorize,.settled=settled,.diagnostic_ready=diagnostic_poll_ready,.diagnostic=diagnostic_start};
    upload_ready=nv_upload_init(&d.upload,&d.scope.spool,p->http_helper,d.credentials,"token",d.scope.origin,d.cfg.local.private_allowed,&ops,&d);
    if(!upload_ready)goto done;
    d.reload_signal=(struct uloop_signal){.signo=SIGHUP,.cb=reload};
    signal_ready=!uloop_signal_add(&d.reload_signal);
    d.status_timer.cb=status_tick;d.log_timer.cb=log_tick;
    if(!signal_ready||!pidfile(&d)||!nv_boot_ms(&now)||!nv_driver_guard(&d.driver,now)||!logs_tick(&d)||!status_write(&d,true)||uloop_timeout_set(&d.status_timer,10000)||uloop_timeout_set(&d.log_timer,5000)){d.failed=true;goto done;}
    if(uloop_run()<0||d.driver.loop.failed)d.failed=true;
done:
    if(d.log_timer.pending)(void)uloop_timeout_cancel(&d.log_timer);
    if(d.status_timer.pending)(void)uloop_timeout_cancel(&d.status_timer);
    if(signal_ready)(void)uloop_signal_delete(&d.reload_signal);
    if(driver_ready&&upload_ready){
        if(!reap(&d))d.failed=true;
        (void)status_write(&d,false);
    }else if(driver_ready){nv_loop_stop(&d.driver.loop);(void)nv_driver_destroy(&d.driver);}
    if(d.pid_dir>=0){(void)unlinkat(d.pid_dir,"pid",0);close(d.pid_dir);}
    if(loop_ready)uloop_done();
    const int fds[]={src.proc,src.zone,src.netfilter,src.overlay,src.tmp};
    for(size_t i=0;i<sizeof fds/sizeof fds[0];i++)if(fds[i]>=0)close(fds[i]);
    nv_scope_close(&d.scope);
    if(d.credentials>=0)close(d.credentials);
    close(d.root);
    return loop_ready&&driver_ready&&upload_ready&&!d.failed?0:1;
early:
    if(d.credentials>=0)close(d.credentials);
    close(d.root);return 1;
}
