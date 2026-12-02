#!/bin/sh
# Experimental V2 runtime. Only the main process owns the spool and sequence.
v2_library_mode=${NICX_AGENT_LIBRARY_ONLY:-0}
NICX_AGENT_LIBRARY_ONLY=1
. "${NICX_LIB:-/usr/lib/nicx-telemetry}/agent.sh"
NICX_AGENT_LIBRARY_ONLY=$v2_library_mode

v2_now() { uptime_now; now_ms=$(awk -v t="$uptime" 'BEGIN{printf "%.0f",t*1000}'); }
v2_uint() { case "$1" in ''|*[!0-9]*|0?*)return 1;;esac; [ "${#1}" -le 13 ]; }
v2_scalar() { # Numeric/null value from locally generated JSON only.
    local v
    v=$(jsonfilter -i "$1" -e "$2" 2>/dev/null)
    case "$v" in ''|null|*[!0-9.]*|*.*.*)printf null;;*)printf '%s' "$v";;esac
}
v2_ms() { awk -v t="$1" 'BEGIN{if(t~/^[0-9]+([.][0-9]+)?$/)printf "%.0f",t*1000;else print "null"}'; }
v2_interval() {
    start_ms=null
    [ "$2" != null ] || return 0
    local duration
    duration=$(v2_ms "$2")
    if v2_uint "$duration" && [ "$duration" -gt 0 ] && [ "$duration" -le "$1" ];then start_ms=$(( $1-duration ));fi
}
# Reported clock evidence is not external attestation. Read one atomic
# proof snapshot before and after sampling realtime; reject races, stale
# evidence, another boot, implausible offsets or delayed captures.
v2_clock_at() {
    local source="$1" proof="${V2_CLOCK_PROOF:-/tmp/nicx-telemetry-clock-synced.v2}"
    local evidence after proof_boot epoch sync_ms sync_wall before_ms after_ms stamp uptime drift
    observed_at=null;clock_synced=false;clock_epoch='';clock_sync_ms=0;clock_wall=0
    [ -r "$proof" ] || return 0
    IFS= read -r evidence < "$proof" || return 0
    read -r proof_boot epoch sync_ms sync_wall <<EOF
$evidence
EOF
    [ "$proof_boot" = "$boot_id" ] && valid_uuid "$epoch" && v2_uint "$sync_ms" && v2_uint "$sync_wall" || return 0
    [ "$sync_wall" -gt 1735689600 ] && [ "$source" -ge "$sync_ms" ] && [ "$((source-sync_ms))" -le 1800000 ] || return 0
    uptime_now;before_ms=$(v2_ms "$uptime")
    stamp=$(date -u '+%s %Y-%m-%dT%H:%M:%SZ') || return 0
    uptime_now;after_ms=$(v2_ms "$uptime")
    IFS= read -r after < "$proof" || return 0
    [ "$evidence" = "$after" ] || return 0
    v2_uint "$before_ms" && v2_uint "$after_ms" || return 0
    [ "$before_ms" -ge "$source" ] && [ "$after_ms" -ge "$before_ms" ] && [ "$((after_ms-source))" -le 1000 ] && [ "$((after_ms-sync_ms))" -le 1800000 ] || return 0
    local wall iso
    read -r wall iso <<EOF
$stamp
EOF
    v2_uint "$wall" && [ "$wall" -gt 1735689600 ] || return 0
    case "$iso" in ????-??-??T??:??:??Z);;*)return 0;;esac
    drift=$(((wall-sync_wall)*1000-(before_ms-sync_ms)))
    [ "$drift" -ge -2000 ] && [ "$drift" -le 2000 ] || return 0
    observed_at="\"$iso\"";clock_synced=true;clock_epoch=$epoch;clock_sync_ms=$sync_ms;clock_wall=$wall
}
# Sparse updates occur only on loss, skipped slots or terminal rejection.
v2_coverage_apply() {
    local reason="$1" event="${2:-}" ledger=/dev/null
    [ ! -e "$STATE/coverage.tsv" ] || ledger="$STATE/coverage.tsv"
    LC_ALL=C awk -v ledger="$ledger" -v mode=apply -v reason="$reason" -v event="$event" -f "$LIB/v2-coverage.awk" > "$STATE/coverage.new" &&
      mv "$STATE/coverage.new" "$STATE/coverage.tsv"
}
v2_coverage_add() {
    printf '%s %s\n' "$1" "${3:-1}" | v2_coverage_apply "$2"
}
# Known failures are journaled even when no observation marker is possible.
v2_drop() {
    v2_failure_begin "${1:-unknown}" && rm -f "$STATE/failure-journal"
}
v2_coverage_read() {
    local ledger=/dev/null
    [ ! -e "$STATE/coverage.tsv" ] || ledger="$STATE/coverage.tsv"
    LC_ALL=C awk -v ledger="$ledger" -v mode="$1" -f "$LIB/v2-coverage.awk" </dev/null
}
v2_file_stream() {
    local name="${1##*/}";name=${name#*.};file_stream=${name%%.*}
}
# Quarantine state is a single atomic record: batch ID, spool filename
# (or "-" for a heartbeat), consecutive isolation count, cumulative losses.
# Its cumulative count is independent of ordinary local loss so a restart
# between journaling and deleting the quarantined file cannot double-count.
v2_quarantine_read() {
    quarantine_bid='' quarantine_name='-' quarantine_streak=0 quarantine_loss=0
    [ ! -r "$STATE/quarantine-last" ] || {
      read -r quarantine_bid quarantine_name quarantine_streak quarantine_loss < "$STATE/quarantine-last" || return 1
      valid_uuid "$quarantine_bid" && v2_uint "$quarantine_streak" && v2_uint "$quarantine_loss" || return 1
      [ "$quarantine_streak" -le 3 ] && [ "$quarantine_loss" -le 999999999 ] || return 1
    }
}
v2_quarantine_write() {
    printf '%s %s %s %s\n' "$quarantine_bid" "$quarantine_name" "$quarantine_streak" "$quarantine_loss" > "$STATE/quarantine-last.new" &&
      mv "$STATE/quarantine-last.new" "$STATE/quarantine-last"
}
# A journal is written before the loss ledger or optional failure marker.
# Main loop is the only writer. Restart replays the ledger idempotently,
# not the optional marker (which may have been published before a crash).
v2_failure_recover() {
    local event stream
    [ -e "$STATE/failure-journal" ] || return 0
    read -r event stream < "$STATE/failure-journal" || return 1
    valid_uuid "$event" || return 1
    printf '%s 1\n' "$stream" | v2_coverage_apply failed "$event" || return 1
    rm -f "$STATE/failure-journal"
}
v2_failure_begin() {
    local stream="$1" event
    [ ! -e "$STATE/failure-journal" ] || return 1
    read -r event < /proc/sys/kernel/random/uuid && valid_uuid "$event" || return 1
    printf '%s %s\n' "$event" "$stream" > "$STATE/failure-journal.new" &&
      mv "$STATE/failure-journal.new" "$STATE/failure-journal" || return 1
    printf '%s 1\n' "$stream" | v2_coverage_apply failed "$event"
}
v2_record_slow_failure() {
    local stream="$1" source="$2" reason="$3" observation_wall=null tail rc
    v2_failure_begin "$stream" || return 1
    case "$reason" in
      byte_budget)tail=',"detail":{"collection_failure":true,"reason":"byte_budget"}';;
      *)tail=',"detail":{"collection_failure":true}';;
    esac
    # The ledger is authoritative; marker delivery is best effort.
    case "$stream" in structural|diagnostics);;*)
      v2_emit "$stream" "$source" null unavailable "$tail";rc=$?
      # Post-publication maintenance failure must stop the writer, not
      # turn an already committed failure marker into another failure.
      [ "$rc" != 3 ] || return 1;;
    esac
    rm -f "$STATE/failure-journal"
}
# Slow periodic collection may be interrupted before a result or loss
# record is published. Keep a bounded sticky provenance flag, not an
# invented exact loss count. A crash just after successful publication
# is also uncertain, so never increment the ordinary failure ledger here.
v2_slow_stream_valid() {
    case "$1" in pressure|connectivity|wifi|sqm|cake_tins|process_cpu|process_memory|conntrack|routing|services|hardware|filesystem|agent_health)return 0;;*)return 1;;esac
}
v2_fast_stream_valid() {
    case "$1" in cpu|memory|traffic|temperature)return 0;;*)return 1;;esac
}
v2_attempt_begin() {
    local lane="$1" stream="$2"
    case "$lane" in fast|slow);;*)return 1;;esac
    "v2_${lane}_stream_valid" "$stream" && [ ! -e "$STATE/$lane-attempt" ] || return 1
    printf '%s\n' "$stream" > "$STATE/$lane-attempt.new" &&
      mv "$STATE/$lane-attempt.new" "$STATE/$lane-attempt"
}
v2_attempt_finish() {
    case "$1" in fast|slow);;*)return 1;;esac
    rm -f "$STATE/$1-attempt"
}
v2_attempt_recover() {
    local lane="$1" stream
    case "$lane" in fast|slow);;*)return 1;;esac
    rm -f "$STATE/$lane-attempt.new" "$STATE/$lane-uncertain.new" || return 1
    [ -e "$STATE/$lane-attempt" ] || return 0
    IFS= read -r stream < "$STATE/$lane-attempt" && "v2_${lane}_stream_valid" "$stream" || return 1
    {
      if [ -f "$STATE/$lane-uncertain" ];then cat "$STATE/$lane-uncertain" || return 1;fi
      printf '%s\n' "$stream"
    } > "$STATE/$lane-uncertain.input" || return 1
    LC_ALL=C sort -u "$STATE/$lane-uncertain.input" > "$STATE/$lane-uncertain.new" &&
      mv "$STATE/$lane-uncertain.new" "$STATE/$lane-uncertain" &&
      rm -f "$STATE/$lane-uncertain.input" || return 1
    v2_attempt_finish "$lane"
}
v2_attempt_uncertain_json() {
    local lane="$1" stream comma=''
    case "$lane" in fast|slow);;*)return 1;;esac
    printf '['
    if [ -f "$STATE/$lane-uncertain" ];then
      while IFS= read -r stream;do
        "v2_${lane}_stream_valid" "$stream" || return 1
        printf '%s"%s"' "$comma" "$stream";comma=,
      done < "$STATE/$lane-uncertain"
    fi
    printf ']'
}
v2_slow_attempt_begin() { v2_attempt_begin slow "$1"; }
v2_slow_attempt_finish() { v2_attempt_finish slow; }
v2_slow_uncertain_json() { v2_attempt_uncertain_json slow; }
v2_total_loss() {
    local totals
    totals=$(v2_coverage_read totals) || return 1
    printf '%s\n' "${totals%% *}"
}
v2_init() {
    init_state_dirs || return 1
    mkdir -p "$STATE/spool" "$STATE/schedule" || return 1
    chmod 700 "$STATE/spool" "$STATE/schedule" || return 1
    local old_endpoint='' old_device='' old_boot=''
    if [ -r "$STATE/scope" ];then
      { read -r old_endpoint && read -r old_device && read -r old_boot; } < "$STATE/scope" || old_boot=''
    fi
    if [ "$old_endpoint" != "$endpoint" ] || [ "$old_device" != "$device_id" ] || [ "$old_boot" != "$boot_id" ];then
      rm -f "$STATE/spool/"* "$STATE/logs/"* "$STATE/pending" "$STATE/selected" "$STATE/sequence" "$STATE/producer" "$STATE/lost" "$STATE/coverage.tsv" "$STATE/slow-attempt" "$STATE/slow-attempt.new" "$STATE/slow-uncertain" "$STATE/slow-uncertain.new" "$STATE/slow-uncertain.input" "$STATE/fast-attempt" "$STATE/fast-attempt.new" "$STATE/fast-uncertain" "$STATE/fast-uncertain.new" "$STATE/fast-uncertain.input" "$STATE/failure-journal" "$STATE/failure-journal.new" "$STATE/skip-journal" "$STATE/skip-journal.new" "$STATE/eviction-journal" "$STATE/eviction-journal.new" "$STATE/privacy-journal" "$STATE/privacy-journal.new" "$STATE/log-dropped" "$STATE/log-import.ready" "$STATE/log-import.cursor" "$STATE/log-import.cursor.new" "$STATE/log-backlog-uncertain" "$STATE/log-reader-epoch" "$STATE/registered" "$STATE/"structural-* "$STATE/last_ack" "$STATE/"*.json "$STATE/"*.cache "$STATE/router-timezone" "$STATE/last_rejected" "$STATE/skipped" "$STATE/diagnostic-seen" "$STATE/diagnostic-seen.new" "$STATE/diagnostic-job" "$STATE/diagnostic-offer" "$STATE/diagnostic-offer.new" "$STATE/diagnostic-poll-at" "$STATE/policy-state" "$STATE/isolation-limit" "$STATE/quarantine-last" "$STATE/plain-transport" "$STATE/quarantine-streak" "$STATE/response" "$STATE/http.code" "$STATE/ack-journal" "$STATE/session-epoch" "$STATE/session-epoch.new" "$STATE/session-gap" || return 1
      printf '%s\n%s\n%s\n' "$endpoint" "$device_id" "$boot_id" > "$STATE/scope.new" && mv "$STATE/scope.new" "$STATE/scope" || return 1
    fi
    if [ ! -s "$STATE/producer" ];then
      # Missing identity cannot safely reuse old spool records.
      rm -f "$STATE/spool/"* "$STATE/pending" "$STATE/selected" "$STATE/ack-journal" "$STATE/registered" "$STATE/coverage.tsv" "$STATE/slow-attempt" "$STATE/slow-attempt.new" "$STATE/slow-uncertain" "$STATE/slow-uncertain.new" "$STATE/slow-uncertain.input" "$STATE/fast-attempt" "$STATE/fast-attempt.new" "$STATE/fast-uncertain" "$STATE/fast-uncertain.new" "$STATE/fast-uncertain.input" "$STATE/failure-journal" "$STATE/failure-journal.new" "$STATE/skip-journal" "$STATE/skip-journal.new" "$STATE/eviction-journal" "$STATE/eviction-journal.new" "$STATE/privacy-journal" "$STATE/privacy-journal.new" "$STATE/log-import.ready" "$STATE/log-import.cursor" "$STATE/log-import.cursor.new" "$STATE/logs/"* "$STATE/log-backlog-uncertain" "$STATE/log-reader-epoch" "$STATE/session-epoch" "$STATE/session-epoch.new" "$STATE/session-gap" "$STATE/"structural-* "$STATE/quarantine-last" "$STATE/lost" "$STATE/skipped" || return 1
      read -r producer_id < /proc/sys/kernel/random/uuid || return 1
      # Publish the sequence baseline before the identity. If interrupted,
      # a missing producer can safely restart initialization.
      printf '0\n' > "$STATE/sequence.new" && mv "$STATE/sequence.new" "$STATE/sequence" || return 1
      printf '%s\n' "$producer_id" > "$STATE/producer.new" && mv "$STATE/producer.new" "$STATE/producer" || return 1
    fi
    read -r producer_id < "$STATE/producer";valid_uuid "$producer_id" || return 1
    read -r seq < "$STATE/sequence" || return 1
    v2_uint "$seq" || return 1
    rm -f "$STATE/spool/"*.new "$STATE/pending.new" "$STATE/selected.new" "$STATE/registered" "$STATE/schedule/"* "$STATE/"*.previous "$STATE/"*.previous.new "$STATE/traffic.clock" "$STATE/traffic.clock.new" "$STATE/"*.dirty "$STATE/"*.last "$STATE/slow.result" "$STATE/slow.new" "$STATE/diagnostic-job" "$STATE/diagnostic-job.new" "$STATE/diagnostic-offer" "$STATE/diagnostic-offer.new" "$STATE/diagnostic-seen.new" "$STATE/diagnostic-capture" "$STATE/diagnostic-capture.new" "$STATE/sequence.new" "$STATE/producer.new" || return 1
    # Credentials and compressed bodies are transient; a killed uploader
    # may not have executed its EXIT trap. Only the plain pending body is
    # authoritative. It will be compressed anew if retried.
    rm -f "$STATE/auth" "$STATE/pending.gz" "$STATE/upload-response" "$STATE/quarantine-last.new" "$STATE/coverage.new" "$STATE/coverage-delta" "$STATE/privacy-plan" "$STATE/"structural-*.new || return 1
    # Only transient scratch files; the immutable pending body, selection,
    # producer identity, journals and imported chunks remain authoritative.
    rm -f "$STATE/ack.new" "$STATE/expected.new" "$STATE/actual.new" "$STATE/expected.unsorted" "$STATE/actual.unsorted" "$STATE/session-epoch.new" "$STATE/v2-queue-sizes" "$STATE/v2-queue-evict" "$STATE/v2-seal-discard.new" || return 1
    # A seal interrupted before publication must not pin its candidate files.
    if [ -s "$STATE/pending" ];then
      [ -f "$STATE/selected" ] || return 1
    else
      rm -f "$STATE/selected" || return 1
    fi
    # Experimental journal format changed; an old two-field summary had
    # already counted its loss in the ordinary counter.
    if [ -r "$STATE/quarantine-streak" ];then
      rm -f "$STATE/quarantine-streak" "$STATE/quarantine-last" || return 1
    elif [ -r "$STATE/quarantine-last" ];then
      local old_bid old_name old_streak old_loss
      read -r old_bid old_name old_streak old_loss < "$STATE/quarantine-last" || return 1
      if [ -z "$old_streak" ] && [ -z "$old_loss" ];then rm -f "$STATE/quarantine-last" || return 1;fi
    fi
    if [ ! -e "$STATE/coverage.tsv" ];then
      local old_lost=0 old_skipped=0 quarantine_bid quarantine_name quarantine_streak quarantine_loss
      [ ! -r "$STATE/lost" ] || read -r old_lost < "$STATE/lost"
      [ ! -r "$STATE/skipped" ] || read -r old_skipped < "$STATE/skipped"
      v2_uint "$old_lost" || old_lost=0;v2_uint "$old_skipped" || old_skipped=0
      v2_quarantine_read || return 1
      [ "$old_lost" -le 999999999 ] || old_lost=999999999
      [ "$old_skipped" -le 999999999 ] || old_skipped=999999999
      if [ "$old_lost" -gt 0 ] || [ "$old_skipped" -gt 0 ] || [ "$quarantine_loss" -gt 0 ];then
        { [ -z "$quarantine_bid" ] || printf '@quarantined %s\n' "$quarantine_bid"
          printf 'unknown %s %s 0 0 0 %s\n' "$old_skipped" "$old_lost" "$quarantine_loss"
        } > "$STATE/coverage.new" && mv "$STATE/coverage.new" "$STATE/coverage.tsv" || return 1
      else
        # Establish the ledger before any new-format quarantine is journaled.
        : > "$STATE/coverage.new" && mv "$STATE/coverage.new" "$STATE/coverage.tsv" || return 1
      fi
    fi
    rm -f "$STATE/lost" "$STATE/skipped" "$STATE/failure-journal.new" "$STATE/eviction-journal.new" "$STATE/privacy-journal.new" "$STATE/skip-journal.new" || return 1
    v2_attempt_recover fast && v2_attempt_recover slow && v2_system_capture_cleanup && v2_log_recover && v2_failure_recover && v2_skip_recover && v2_ack_recover && v2_evict_recover
}
# Load stream schedule from a generated registry, with bounded local overrides.
# count mode is evenly spaced using integer milliseconds and never catches up.
v2_policy() {
    local stream="$1" sample="$2" publish="$3" min="$4" max="$5" override points active
    active=$(uget "v2_${stream}_enabled");[ "$active" != 0 ] || return 1
    override=$(uget "v2_${stream}_sample");sample=$(clamp "$override" "$min" "$max" "$sample")
    override=$(uget "v2_${stream}_publish");publish=$(clamp "$override" 15 3600 "$publish")
    points=$(uget "v2_${stream}_points")
    if number "$points" && [ "$points" -ge 1 ] && [ "$points" -le 720 ] &&
      [ "$publish" -ge $((points*min)) ] && [ "$publish" -le $((points*max)) ];then
      printf '%s %s %s\n' "$stream" "$((publish*1000))" "$points" > "$STATE/schedule/$stream.policy"
    else
      printf '%s %s %s\n' "$stream" "$((publish*1000))" "$((sample*1000))" > "$STATE/schedule/$stream.policy"
      points=0
    fi
    # The scheduling table is loaded once per process; no UCI calls in tick.
    printf '%s %s %s %s\n' "$stream" "$((publish*1000))" "$((sample*1000))" "$points"
}
# Monotonic policy revision within the persisted producer scope. Store the
# digest and revision atomically; already queued records are never rewritten.
v2_load_policy_revision() {
    local hash previous='' revision=0
    hash=$(sha256sum "$STATE/policies") || return 1
    hash=${hash%% *}
    if [ -r "$STATE/policy-state" ];then
      read -r previous revision < "$STATE/policy-state" || return 1
      v2_uint "$revision" || return 1
    fi
    if [ "$previous" != "$hash" ];then
      [ "$revision" -lt 9999999999999 ] || return 1
      revision=$((revision+1))
      printf '%s %s\n' "$hash" "$revision" > "$STATE/policy-state.new" &&
        mv "$STATE/policy-state.new" "$STATE/policy-state" || return 1
    fi
    policy_revision=$revision
}
v2_slot() {
    # Absolute phase. At most one attempt per tick, even after a suspension.
    local span="$1" step="$2" count="$3" t="$4" phase w i
    if [ "$count" -eq 0 ];then ordinal=$((t/step));slot=$((ordinal*step));else
      w=$((t/span));phase=$((t%span));i=$((phase*count/span))
      # floor(i*span/count) can be <=phase even when inverse division rounds down.
      if [ "$((i+1))" -lt "$count" ] && [ "$(((i+1)*span/count))" -le "$phase" ];then i=$((i+1));fi
      slot=$((w*span+i*span/count));ordinal=$((w*count+i))
    fi
}
# Persist a known gap before changing the ledger or the scheduling cursor.
# The cursor is process-local and intentionally discarded at restart;
# replay only the already determined skipped-slot count, not downtime.
v2_skip_recover() {
    local event stream count extra
    [ -e "$STATE/skip-journal" ] || return 0
    read -r event stream count extra < "$STATE/skip-journal" || return 1
    valid_uuid "$event" && v2_uint "$count" && [ "$count" -gt 0 ] &&
      [ "$count" -le 999999999 ] && [ -z "$extra" ] || return 1
    printf '%s %s\n' "$stream" "$count" | v2_coverage_apply skipped "$event" || return 1
    rm -f "$STATE/skip-journal"
}
# The cursor separates the last actual attempt (for fairness and adaptive
# policy) from the last ordinal already accounted as attempted or missed.
# It is process-local; a restart never infers time between sessions.
v2_read_cursor() {
    local stream="$1" extra
    previous='';prior='';accounted=''
    [ -e "$STATE/schedule/$stream.last" ] || return 0
    read -r previous prior accounted extra < "$STATE/schedule/$stream.last" || return 1
    [ -z "$extra" ] || return 1
    if [ "$previous:$prior" != "-:-" ];then
      v2_uint "$previous" && v2_uint "$prior" || return 1
    fi
    v2_uint "$accounted" || return 1
    [ "$prior" = - ] || [ "$accounted" -ge "$prior" ]
}
v2_commit_cursor() {
    local stream="$1" attempt_slot="$2" attempt_ordinal="$3" through="$4" skipped="$5" event
    [ ! -e "$STATE/skip-journal" ] || return 1
    if [ "$skipped" -gt 0 ];then
      [ "$skipped" -le 999999999 ] || skipped=999999999
      read -r event < /proc/sys/kernel/random/uuid || return 1
      printf '%s %s %s\n' "$event" "$stream" "$skipped" > "$STATE/skip-journal.new" &&
        mv "$STATE/skip-journal.new" "$STATE/skip-journal" || return 1
      printf '%s %s\n' "$stream" "$skipped" | v2_coverage_apply skipped "$event" || return 1
    fi
    printf '%s %s %s\n' "$attempt_slot" "$attempt_ordinal" "$through" > "$STATE/schedule/$stream.last" || return 1
    [ "$skipped" -eq 0 ] || rm -f "$STATE/skip-journal"
}
v2_mark_attempt() {
    local stream="$1" attempt_slot="$2" attempt_ordinal="$3" previous prior accounted skipped=0 slot ordinal
    [ ! -e "$STATE/skip-journal" ] || return 1
    v2_read_cursor "$stream" || return 1
    if [ -z "$accounted" ] && [ "$#" -eq 6 ] && v2_uint "${schedule_start_ms:-}";then
      v2_slot "$4" "$5" "$6" "$schedule_start_ms"
      accounted=$((ordinal-1))
    fi
    if [ -n "$accounted" ];then
      [ "$attempt_ordinal" -gt "$accounted" ] || return 1
      skipped=$((attempt_ordinal-accounted-1))
    fi
    v2_commit_cursor "$stream" "$attempt_slot" "$attempt_ordinal" "$attempt_ordinal" "$skipped"
}
# Account only closed slots, including those deferred by a busy/pressure-
# limited slow lane that may never run again in this session. The current
# slot stays eligible for collection. No extra collector or new state
# file per stream: reuse the attempt cursor; journal positive gaps only.
v2_account_tails() {
    local now="$1" stream span step count slot ordinal previous prior accounted through skipped
    v2_uint "${schedule_start_ms:-}" && v2_uint "$now" && [ "$now" -ge "$schedule_start_ms" ] || return 1
    while read -r stream span step count;do
      v2_read_cursor "$stream" || return 1
      if [ -z "$accounted" ];then
        v2_slot "$span" "$step" "$count" "$schedule_start_ms"
        accounted=$((ordinal-1));previous=-;prior=-
      fi
      v2_slot "$span" "$step" "$count" "$now"
      through=$((ordinal-1))
      [ "$through" -gt "$accounted" ] || continue
      skipped=$((through-accounted))
      v2_commit_cursor "$stream" "$previous" "$prior" "$through" "$skipped" || return 1
    done < "$STATE/policies"
}
# Earliest last-served slot wins; never-attempted families first. Fixed
# registry order breaks ties only. Busy jobs are not spawned or queued.
v2_choose_slow() {
    local now="$1" stream span step count previous prior accounted ordinal slot rank
    slow_choice='';slow_rank=10000000000001
    while read -r stream span step count;do
      case "$stream" in cpu|memory|traffic|temperature)continue;;esac
      v2_slot "$span" "$step" "$count" "$now"
      v2_read_cursor "$stream" || return 2
      [ "$slot" != "$previous" ] || continue
      # Under sustained pressure defer every other optional planned attempt.
      # Preserve the original ordinal, so skipped attempts remain observable.
      if [ "${adaptive_active:-0}" = 1 ] && v2_uint "$prior";then
        case "$stream" in process_memory|hardware|filesystem)
          [ "$((ordinal-prior))" -ge 2 ] || continue;;
        esac
      fi
      rank=-1;! v2_uint "$previous" || rank=$previous
      if [ "$rank" -lt "$slow_rank" ];then
        slow_choice=$stream;slow_rank=$rank;slow_slot=$slot;slow_ordinal=$ordinal;slow_span=$span;slow_step=$step;slow_count=$count
      fi
    done < "$STATE/policies"
    [ -n "$slow_choice" ]
}
# A published eviction plan is an irrevocable local discard decision.
# Count the entire plan once, then delete it. No new seal may include
# journaled files. Restart completes the same plan before collection.
v2_discard_recover() {
    local journal="$1" reason="$2" event name mode='' extra
    [ -e "$journal" ] || return 0
    {
      read -r event mode extra || return 1
      valid_uuid "$event" && [ -z "$extra" ] || return 1
      case "$reason:$mode" in evicted:|privacy:logs|privacy:diagnostics);;*)return 1;;esac
      while IFS= read -r name;do
        case "$name" in *[!0-9a-z_.]*|.*|*..*)return 1;;esac
        case "$name" in ?????????????.*.?????????????.[onkac]);;*)return 1;;esac
        v2_file_stream "$name"
        case "$reason:$mode:$file_stream" in
          evicted::*|privacy:logs:logs|privacy:logs:critical|privacy:diagnostics:diagnostics);;*)return 1;;
        esac
        printf '%s 1\n' "$file_stream" || return 1
      done
    } < "$journal" > "$STATE/coverage-delta" || return 1
    read -r event mode < "$journal" || return 1
    if [ "$reason" = privacy ];then v2_unpublish_private "$mode" || return 1;fi
    v2_coverage_apply "$reason" "$event" < "$STATE/coverage-delta" || return 1
    {
      read -r event
      while IFS= read -r name;do
        rm -f "$STATE/spool/$name" || return 1
      done
    } < "$journal" || return 1
    if [ "$reason:$mode" = privacy:logs ];then v2_purge_log_backlog || return 1;fi
    rm -f "$STATE/coverage-delta" "$journal"
}
v2_discard_plan() {
    local journal="$1" reason="$2" mode="$3" event file
    [ ! -e "$journal" ] || return 1
    read -r event < /proc/sys/kernel/random/uuid || return 1
    {
      printf '%s%s\n' "$event" "${mode:+ $mode}" || return 1
      while IFS= read -r file;do
        [ -f "$file" ] || return 1
        printf '%s\n' "${file##*/}" || return 1
      done
    } > "$journal.new" || return 1
    mv "$journal.new" "$journal" || return 1
    v2_discard_recover "$journal" "$reason"
}
v2_evict_recover() {
    v2_discard_recover "$STATE/eviction-journal" evicted &&
      v2_discard_recover "$STATE/privacy-journal" privacy
}
v2_evict_plan() {
    v2_discard_plan "$STATE/eviction-journal" evicted ''
}
v2_trim() {
    # Reserve space for the sealed body separately. Never evict a selected file.
    local usage file
    v2_evict_recover || return 1
    usage=$(du -sk "$STATE/spool") || return 1;usage=${usage%%[!0-9]*};v2_uint "$usage" || return 1
    [ "$((usage*1024))" -gt "$queue_limit" ] || return 0
    local pinned=/dev/null
    [ ! -s "$STATE/pending" ] || pinned="$STATE/selected"
    du -ak "$STATE/spool" > "$STATE/v2-queue-sizes" || return 1
    LC_ALL=C awk -v root="$STATE/spool" -v limit="$queue_limit" -v pinned="$pinned" -f "$LIB/v2-queue-evict.awk" "$STATE/v2-queue-sizes" > "$STATE/v2-queue-evict" || return 1
    if [ -s "$STATE/v2-queue-evict" ];then
      v2_evict_plan < "$STATE/v2-queue-evict" || return 1
    fi
    rm -f "$STATE/v2-queue-sizes" "$STATE/v2-queue-evict"
    usage=$(du -sk "$STATE/spool") || return 1;usage=${usage%%[!0-9]*}
    v2_uint "$usage" && [ "$((usage*1024))" -le "$queue_limit" ]
}
v2_state_budget() {
    local total spool other allowance
    total=$(du -sk "$STATE") || return 1;total=${total%%[!0-9]*}
    spool=$(du -sk "$STATE/spool") || return 1;spool=${spool%%[!0-9]*}
    v2_uint "$total" && v2_uint "$spool" || return 1
    other=$(((total-spool)*1024));[ "$other" -ge 0 ] || other=0
    allowance=$((whole_state_limit-other-262144));[ "$allowance" -ge 0 ] || allowance=0
    [ "$allowance" -le "$spool_ceiling" ] || allowance=$spool_ceiling
    queue_limit=$allowance
    v2_trim
}
v2_emit() {
    # stream, actual source_ms, interval start/null, status, typed/detail JSON tail.
    local stream="$1" source="$2" start="$3" quality="$4" tail="$5"
    v2_evict_recover || return 3
    local span max_points max_bytes class due target limit_row cost
    limit_row=$(awk -v s="$stream" '$1==s{print $2,$3,$4,$5;exit}' "$STATE/limits")
    set -- $limit_row;[ "$#" -eq 4 ] || return 1
    span=$1;max_points=$2;max_bytes=$3;class=$4
    v2_uint "$source" || return 1
    due=$(((source/span+1)*span))
    [ "$seq" -lt 9999999999999 ] || return 1
    seq=$((seq+1))
    printf '%s\n' "$seq" > "$STATE/sequence.new" && mv "$STATE/sequence.new" "$STATE/sequence" || return 1
    target=$(printf '%013d.%s.%013d.%s' "$seq" "$stream" "$due" "$class")
    printf '{"stream":"%s","seq":%s,"policy_revision":%s,"source_ms":%s,"interval_start_ms":%s,"observed_at":%s,"status":"%s"%s}\n' "$stream" "$seq" "${policy_revision:-0}" "$source" "$start" "${observation_wall:-null}" "$quality" "$tail" > "$STATE/spool/$target.new" || { rm -f "$STATE/spool/$target.new";return 1; }
    cost=$(json_budget_bytes "$STATE/spool/$target.new") || { rm -f "$STATE/spool/$target.new";return 1; }
    if ! v2_uint "$cost";then rm -f "$STATE/spool/$target.new";return 1;fi
    if [ "$cost" -gt "$max_bytes" ];then
      rm -f "$STATE/spool/$target.new";return 2
    fi
    # Only structural callers set the hint path. Sequence is already
    # reserved and size validated. A hint before the atomic publication
    # closes the crash gap; a missing witness never suppresses retries.
    if [ "$stream" = structural ] && [ -n "${structural_hint:-}" ];then
      if ! { printf '%s %s %s\n' "$structural_fingerprint" "$source" "$target" > "$structural_hint.new" &&
        mv "$structural_hint.new" "$structural_hint"; };then
        rm -f "$STATE/spool/$target.new";return 1
      fi
    fi
    # Publish the diagnostic witness before publishing the result. A
    # restart between publication and job cleanup must not recapture it.
    if [ "$stream" = diagnostics ] && [ -n "${diagnostic_hint_id:-}" ];then
      if ! { printf '%s %s\n' "$diagnostic_hint_id" "$target" > "$STATE/diagnostic-seen.new" &&
        mv "$STATE/diagnostic-seen.new" "$STATE/diagnostic-seen"; };then
        rm -f "$STATE/spool/$target.new";return 1
      fi
    fi
    mv "$STATE/spool/$target.new" "$STATE/spool/$target" || { rm -f "$STATE/spool/$target.new";return 1; }
    # The log importer commits its cursor before any possible eviction.
    [ "${log_import_defer_trim:-0}" != 1 ] || return 0
    # Emission and eviction are distinct. If pinned data alone prevents the
    # cap from being met, the new observation may already have been evicted.
    # Never let the caller count that same loss again. If trim itself failed
    # before evicting the new record, discard only that unpinned record.
    if ! v2_trim;then
      # Do not create a second plan over an unfinished first plan,
      # even if the new observation was already removed by that plan.
      [ ! -e "$STATE/eviction-journal" ] || return 3
      if [ -f "$STATE/spool/$target" ];then
        printf '%s\n' "$STATE/spool/$target" | v2_evict_plan || return 3
      fi
    fi
    return 0
}
v2_seal() {
    v2_evict_recover || return 1
    [ ! -s "$STATE/pending" ] || return 0
    local file due batch_id count=0 row item_limit=128 heartbeat="${1:-0}"
    if [ "$heartbeat" != 1 ];then
      local ready=0 padded_now
      padded_now=$(printf '%013d' "$now_ms")
      for file in "$STATE/spool/"*;do
        [ -f "$file" ] || continue
        row=${file##*/};row=${row#*.};row=${row#*.};due=${row%%.*}
        # Compare fixed-width decimal strings without octal interpretation.
        if [ "$due" = "$padded_now" ] || [ "$due" \< "$padded_now" ];then ready=1;break;fi
      done
      [ "$ready" = 1 ] || return 1
    fi
    : > "$STATE/selected.new" || return 1
    : > "$STATE/pending.new" || return 1
    : > "$STATE/v2-seal-discard.new" || return 1
    read -r batch_id < /proc/sys/kernel/random/uuid || return 1
    printf '{"schema_version":2,"device_id":"%s","boot_id":"%s","producer_id":"%s","batch_id":"%s","sent_uptime_ms":%s,"items":[' "$device_id" "$boot_id" "$producer_id" "$batch_id" "$now_ms" > "$STATE/pending.new" || return 1
    [ ! -r "$STATE/isolation-limit" ] || read -r item_limit < "$STATE/isolation-limit"
    v2_uint "$item_limit" && [ "$item_limit" -ge 1 ] && [ "$item_limit" -le 128 ] || return 1
    # Single scan of locally generated, immutable spool files.
    set -- "$STATE/spool/"*
    if [ -f "$1" ];then
      count=$(LC_ALL=C awk -v limits="$STATE/limits" -v now="$now_ms" -v item_limit="$item_limit" -v bodyfile="$STATE/pending.new" -v selected="$STATE/selected.new" -v discardfile="$STATE/v2-seal-discard.new" -f "$LIB/v2-batch-select.awk" "$@") || return 1
      v2_uint "$count" || return 1
    fi
    if [ -s "$STATE/v2-seal-discard.new" ];then
      v2_evict_plan < "$STATE/v2-seal-discard.new" || return 1
    fi
    rm -f "$STATE/v2-seal-discard.new" || return 1
    [ "$count" -gt 0 ] || [ "$heartbeat" = 1 ] || { rm -f "$STATE/pending.new" "$STATE/selected.new";return 1; }
    printf ']}\n' >> "$STATE/pending.new" &&
      mv "$STATE/selected.new" "$STATE/selected" && mv "$STATE/pending.new" "$STATE/pending"
}
v2_ack() {
    # Parse only bounded response files. Verify every exact selected identity,
    # including rejected items, before removing any queued data.
    local version did bid expected keys key stream seq_value disposition reason
    [ ! -e "$STATE/ack-journal" ] || return 1
    parse_json_file "$STATE/response" || return 1
    json_get_var version schema_version;json_get_var did device_id;json_get_var bid batch_id
    expected=$(jsonfilter -i "$STATE/pending" -e '@.batch_id') || return 1
    [ "$version" = 2 ] && [ "$did" = "$device_id" ] && [ "$bid" = "$expected" ] && valid_uuid "$bid" || return 1
    json_select items || return 1;json_get_keys keys
    set -- $keys;[ "$#" -le 128 ] || return 1
    printf '%s\n' "$bid" > "$STATE/ack.new" || return 1
    for key in $keys;do
      json_select "$key" || return 1
      json_get_var stream stream;json_get_var seq_value seq;json_get_var disposition status;json_get_var reason reason
      v2_uint "$seq_value" || return 1
      case "$stream" in ''|*[!a-z_]*)return 1;;esac
      [ "$stream:$reason" != traffic:capacity_priority ] || return 1
      [ "$reason" != diagnostic_request ] || [ "$stream" = diagnostics ] || return 1
      case "$disposition:$reason" in stored:|duplicate:|rejected:admission_time|rejected:pruned_identity|rejected:traffic_overlap|rejected:capacity_priority|rejected:diagnostic_request) ;;*)return 1;;esac
      printf '%013d.%s %s\n' "$seq_value" "$stream" "$disposition" >> "$STATE/ack.new" || return 1
      json_select .. || return 1
    done
    v2_ack_compare "$STATE/ack.new" || return 1
    # Keep only verified identity/disposition rows, not the response body.
    # Publish before touching counters or files. Recovery must finish this
    # receipt before privacy withdrawal can reseal any surviving records.
    mv "$STATE/ack.new" "$STATE/ack-journal" || return 1
    v2_apply_ack "$bid"
}
v2_ack_compare() {
    local ack_file="$1"
    awk -F. '{print $1 "." $2}' "$STATE/selected" > "$STATE/expected.unsorted" &&
      LC_ALL=C sort "$STATE/expected.unsorted" > "$STATE/expected.new" || return 1
    awk 'NR>1{if(NF!=2||$1!~/^[0-9]+[.][a-z_]+$/||$2!~/^(stored|duplicate|rejected)$/||NR>129){bad=1;exit 1}print $1}END{if(bad)exit 1}' "$ack_file" > "$STATE/actual.unsorted" &&
      LC_ALL=C sort "$STATE/actual.unsorted" > "$STATE/actual.new" || return 1
    rm -f "$STATE/expected.unsorted" "$STATE/actual.unsorted" || return 1
    cmp -s "$STATE/expected.new" "$STATE/actual.new"
}
v2_ack_recover() {
    local bid expected
    [ -e "$STATE/ack-journal" ] || return 0
    IFS= read -r bid < "$STATE/ack-journal" && valid_uuid "$bid" || return 1
    if [ ! -e "$STATE/pending" ];then
      # Pending is removed only after every disposition has been applied.
      rm -f "$STATE/selected" "$STATE/isolation-limit" && rm -f "$STATE/ack-journal"
      return $?
    fi
    expected=$(jsonfilter -i "$STATE/pending" -e '@.batch_id') || return 1
    [ "$bid" = "$expected" ] && v2_ack_compare "$STATE/ack-journal" || return 1
    v2_apply_ack "$bid"
}
v2_apply_ack() {
    local bid="$1" name disposition
    # Keep the last disposition summary, not an additive retry counter.
    awk '$2=="rejected"{n++}END{print n+0}' "$STATE/ack-journal" > "$STATE/last_rejected.new" &&
      mv "$STATE/last_rejected.new" "$STATE/last_rejected" || return 1
    local rejected_count
    read -r rejected_count < "$STATE/last_rejected" || return 1
    if [ "$rejected_count" -gt 0 ];then
      awk '$2=="rejected"{split($1,f,".");print f[2],1}' "$STATE/ack-journal" > "$STATE/coverage-delta" &&
        v2_coverage_apply rejected "$bid" < "$STATE/coverage-delta" || return 1
      rm -f "$STATE/coverage-delta" || return 1
    fi
    # Resolve only the exact tracked structural identity. A newer
    # fingerprint may already be queued while this batch is in flight.
    local identity
    while read -r identity disposition;do
      case "$identity" in *.structural)
        case "$disposition" in stored|duplicate)v2_structural_outcome "$identity" accepted || return 1;;
          rejected)v2_structural_outcome "$identity" discarded || return 1;;esac;;
      esac
    done < "$STATE/ack-journal"
    # A real receipt ends the isolation streak; preserve the cumulative
    # quarantine loss and last identity. Reset is itself idempotent.
    local quarantine_bid quarantine_name quarantine_streak quarantine_loss
    v2_quarantine_read || return 1
    if [ "$quarantine_streak" -ne 0 ];then
      quarantine_streak=0;v2_quarantine_write || return 1
    fi
    # Ack may be retried after interruption; absence of an already deleted
    # queue file is harmless. Pending remains until all deletes complete.
    while IFS= read -r name;do rm -f "$STATE/spool/$name" || return 1;done < "$STATE/selected"
    rm -f "$STATE/pending" || return 1
    rm -f "$STATE/selected" "$STATE/expected.new" "$STATE/actual.new" "$STATE/isolation-limit" &&
      rm -f "$STATE/ack-journal"
}
# A session must have opted in, and the saved settings must still allow
# diagnostics at each private capture/publication/send boundary. Opt-in
# during a running session takes effect only on its normal reload.
v2_diagnostic_consent() {
    [ "$remote_v2_diagnostics" = 1 ] &&
      [ "$(uget diagnostics_enabled)" = 1 ] && [ "$(uget v2_remote_diagnostics)" = 1 ]
}
v2_log_consent() {
    # V1/V2 default is enabled unless explicitly off, but a failed UCI
    # read at the private-send boundary must not authorize new exposure.
    [ "$logs_enabled" = 1 ] && saved_log_consent
}
v2_check_private_send() {
    [ "$1" = telemetry ] || return 0
    [ -f "$STATE/selected" ] || return 1
    local matched=0 reason='' pattern mode
    for mode in diagnostics logs;do
      case "$mode" in diagnostics)pattern='\.diagnostics\.';;logs)pattern='\.(logs|critical)\.';;esac
      matched=0;grep -Eq "$pattern" "$STATE/selected" || matched=$?
      case "$matched" in
        0)case "$mode" in
            diagnostics)v2_diagnostic_consent || reason=local_diagnostic_consent_changed;;
            logs)v2_log_consent || reason=local_log_consent_changed;;
          esac;;
        1);;
        *)return 1;;
      esac
      [ -z "$reason" ] || break
    done
    if [ -n "$reason" ];then
      printf '{"error":"%s"}\n' "$reason" > "$STATE/response" &&
        printf '0\n' > "$STATE/http.code"
      return 1
    fi
}
v2_send() (
    local path="$1" body="$2" status rc original_body="$2" transport_content_type=application/json
    rm -f "$STATE/http.code" "$STATE/response"
    make_curl_config "$STATE/auth" || return 1
    trap 'rm -f "$STATE/auth" "$STATE/pending.gz"' EXIT
    if [ "$path" = telemetry ] && [ ! -f "$STATE/plain-transport" ] && command -v gzip >/dev/null && [ "$(wc -c < "$body")" -ge 1024 ] &&
      timeout -k 1 3 gzip -c "$body" > "$STATE/pending.gz" &&
      [ "$(wc -c < "$STATE/pending.gz")" -lt "$(wc -c < "$body")" ];then
       body="$STATE/pending.gz";transport_content_type=application/gzip
    fi
    v2_check_private_send "$path" || return 1
    (https --request POST --data-binary "@$body" "$endpoint/api/v2/$path") > "$STATE/http.code";rc=$?
    read -r status < "$STATE/http.code"
    # A transport codec mismatch is not a poisoned observation. Try the
    # same immutable JSON body once, then persist plain transport for this scope.
    if [ "$transport_content_type" = application/gzip ] && [ "$rc" = 0 ] &&
       { [ "$status" = 415 ] || [ "$(jsonfilter -i "$STATE/response" -e '@.error' 2>/dev/null)" = invalid_gzip ]; };then
      : > "$STATE/plain-transport"
      transport_content_type=application/json
      v2_check_private_send "$path" || return 1
      (https --request POST --data-binary "@$original_body" "$endpoint/api/v2/$path") > "$STATE/http.code";rc=$?
      read -r status < "$STATE/http.code"
    fi
    [ "$rc" = 0 ] && [ "$status" = 200 ]
)
# Explicit fence/receipt response only. Never infer abandonment from a
# missing receipt, a timeout, a bare HTTP error, or an invalid response.
v2_recover_pending() {
    local bid
    bid=$(jsonfilter -i "$STATE/pending" -e '@.batch_id') || return 1
    valid_uuid "$bid" || return 1
    printf '{"schema_version":2,"device_id":"%s","boot_id":"%s","producer_id":"%s","batch_id":"%s"}\n' "$device_id" "$boot_id" "$producer_id" "$bid" > "$STATE/recover-request" || return 1
    v2_send recover-batch "$STATE/recover-request" || return 1
    return 0
}
v2_finish_recovery() {
    local bid reply_bid version did abandoned count cap keys type
    bid=$(jsonfilter -i "$STATE/pending" -e '@.batch_id') || return 1
    parse_json_file "$STATE/response" || return 1
    json_get_var version schema_version;json_get_var did device_id;json_get_var reply_bid batch_id
    [ "$version" = 2 ] && [ "$did" = "$device_id" ] && [ "$reply_bid" = "$bid" ] || return 1
    json_get_var abandoned abandoned
    if [ "$abandoned" != 1 ];then
      v2_ack || return 1
      return 0
    fi
    json_get_type type abandoned;[ "$type" = boolean ] || return 1
    json_get_keys keys;set -- $keys;[ "$#" -eq 4 ] || return 1
    [ -f "$STATE/selected" ] || return 1
    count=$(awk 'END{print NR+0}' "$STATE/selected");v2_uint "$count" || return 1
    # Isolate only after an explicit server fence; never let a poisoned
    # singleton block all subsequent accounting indefinitely.
    if [ "$count" -le 1 ];then
      local quarantine_bid quarantine_name quarantine_streak quarantine_loss name='-'
      v2_quarantine_read || return 1
      [ "$count" = 0 ] || read -r name < "$STATE/selected"
      case "$name" in *[!0-9a-z_.-]*|*..*)return 1;;esac
      # A confirmed fence proves no commit under this batch identity.
      # Journal the discard and increment the streak only ONCE per batch.
      # A crash before or after deleting its spool file resumes the same
      # transaction rather than advancing the streak or counting again.
      if [ "$quarantine_bid" != "$bid" ];then
        [ "$quarantine_streak" -lt 3 ] || return 2
        quarantine_bid=$bid;quarantine_name=$name
        quarantine_streak=$((quarantine_streak+1))
        if [ "$name" != "-" ] && [ -f "$STATE/spool/$name" ];then
          [ "$quarantine_loss" -ge 999999999 ] || quarantine_loss=$((quarantine_loss+1))
        fi
        v2_quarantine_write || return 1
      else
        [ "$quarantine_name" = "$name" ] || return 1
      fi
      v2_apply_quarantine "$bid" "$name" || return 1
      return 3
    fi
    cap=$(((count+1)/2))
    printf '%s\n' "$cap" > "$STATE/isolation-limit.new" &&
      mv "$STATE/isolation-limit.new" "$STATE/isolation-limit" || return 1
    # All selected records are still in spool unless an acknowledgement
    # previously deleted some. Their observation identities remain intact.
    rm -f "$STATE/pending" || return 1
    rm -f "$STATE/selected"
    return 0
}
# The quarantine witness is durable within this RAM producer scope.
# A confirmed singleton fence may be completed without retransmitting.
v2_apply_quarantine() {
    local bid="$1" name="$2" file_stream
    if [ "$name" != "-" ] && [ -f "$STATE/spool/$name" ];then
      v2_file_stream "$name"
      printf '%s 1\n' "$file_stream" | v2_coverage_apply quarantined "$bid" || return 1
    fi
    [ "$name" = "-" ] || rm -f "$STATE/spool/$name" || return 1
    rm -f "$STATE/pending" || return 1
    rm -f "$STATE/selected" "$STATE/isolation-limit"
}
v2_quarantine_recover_private() {
    local quarantine_bid quarantine_name quarantine_streak quarantine_loss bid selected_count name=-
    [ -s "$STATE/pending" ] || return 0
    v2_quarantine_read || return 1
    [ -n "$quarantine_bid" ] || return 0
    bid=$(jsonfilter -i "$STATE/pending" -e '@.batch_id') || return 1
    [ "$bid" = "$quarantine_bid" ] || return 0
    [ "$quarantine_streak" -gt 0 ] || return 1
    selected_count=$(awk 'END{print NR+0}' "$STATE/selected") || return 1
    case "$selected_count" in 0);;1)IFS= read -r name < "$STATE/selected" || return 1;;*)return 1;;esac
    [ "$name" = "$quarantine_name" ] || return 1
    case "$name" in *[!0-9a-z_.-]*|*..*)return 1;;esac
    v2_apply_quarantine "$bid" "$name"
}
v2_register() {
    [ ! -s "$STATE/registered" ] || return 0
    printf '{"schema_version":2,"device_id":"%s","boot_id":"%s","producer_id":"%s","uptime_ms":%s}\n' "$device_id" "$boot_id" "$producer_id" "$now_ms" > "$STATE/hello" || return 1
    v2_send registration-challenge "$STATE/hello" || return 1
    local challenge
    challenge=$(jsonfilter -i "$STATE/response" -e '@.challenge') || return 1
    valid_uuid "$challenge" || return 1
    v2_now
    printf '{"schema_version":2,"device_id":"%s","boot_id":"%s","producer_id":"%s","uptime_ms":%s,"challenge":"%s"}\n' "$device_id" "$boot_id" "$producer_id" "$now_ms" "$challenge" > "$STATE/hello" || return 1
    v2_send register "$STATE/hello" || return 1
    parse_json_file "$STATE/response" || return 1
    local active version
    json_get_var active active;json_get_var version schema_version
    [ "$active" = 1 ] && [ "$version" = 2 ] || return 1
    printf '1\n' > "$STATE/registered"
}
# Retain typed core values when optional detail alone exceeds its envelope
# budget. Retry only a proven pre-publication size failure (return 2).
v2_emit_core() {
    local stream="$1" source="$2" start="$3" quality="$4" values="$5" detail="$6" fallback="$7" rc
    v2_emit "$stream" "$source" "$start" "$quality" "$values,$detail"
    rc=$?
    [ "$rc" = 2 ] || return "$rc"
    [ "$quality" != valid ] || quality=partial
    v2_emit "$stream" "$source" "$start" "$quality" "$values,$fallback"
}
# Local pressure sampling must not depend on enabled upload streams.
v2_pressure_check() {
    [ "$adaptive_sampling" = 1 ] || return 0
    local value=null total=0 available=null queued
    if (ulimit -f 32 && timeout -k 1 3 awk -v state="$STATE/pressure-cpu.previous" -v uptime="$uptime" -f "$LIB/cpu.awk" /proc/stat) > "$STATE/pressure-cpu.json" 2>/dev/null;then
        value=$(v2_scalar "$STATE/pressure-cpu.json" '@.cpu_pct')
    else rm -f "$STATE/pressure-cpu.json" "$STATE/pressure-cpu.previous";fi
    if (ulimit -f 32 && timeout -k 1 3 awk -f "$LIB/memory.awk" /proc/meminfo) > "$STATE/pressure-memory.json" 2>/dev/null;then
        total=$(v2_scalar "$STATE/pressure-memory.json" '@.mem_total_kb')
        available=$(v2_scalar "$STATE/pressure-memory.json" '@.mem_available_kb')
    else rm -f "$STATE/pressure-memory.json";fi
    if [ "$total" = null ] || [ "$available" = null ];then total=0;fi
    queued=$(timeout 3 du -sk "$STATE/spool") || return 0
    queued=${queued%%[!0-9]*};v2_uint "$queued" || return 0
    pressure_update "$value" "$available" "$total" "$((queued*1024))" "$queue_limit"
}
v2_reset_failed_baseline() {
    case "$1" in
      cpu)rm -f "$STATE/cpu.previous" "$STATE/cpu.previous.new";;
      traffic)rm -f "$STATE/network.previous" "$STATE/network.previous.new" "$STATE/traffic.clock" "$STATE/traffic.clock.new";;
      pressure)rm -f "$STATE/memory-activity.previous" "$STATE/memory-activity.previous.new" "$STATE/softnet.previous" "$STATE/softnet.previous.new";;
      wifi)rm -f "$STATE/stations.previous" "$STATE/stations.previous.new" "$STATE/survey.previous" "$STATE/survey.previous.new";;
      process_cpu)rm -f "$STATE/process-cpu.previous" "$STATE/process-cpu.previous.new";;
      process_memory)rm -f "$STATE/service-resources.previous" "$STATE/service-resources.previous.new";;
      hardware)rm -f "$STATE/irq.previous" "$STATE/irq.previous.new";;
      *)return 0;;
    esac
}
v2_capture() {
    local stream="$1" source start_ms=null quality=valid value load total available duration frag rx tx previous_wall wall previous_src queued previous_iso start_wall
    v2_now;source=$now_ms;observation_wall=null
    [ "$stream" = traffic ] || { v2_clock_at "$source";observation_wall=$observed_at; }
    case "$stream" in
      cpu)
        (ulimit -f 32 && timeout -k 1 3 awk -v state="$STATE/cpu.previous" -v uptime="$uptime" -f "$LIB/cpu.awk" /proc/stat) > "$STATE/cpu.json" 2>/dev/null || { rm -f "$STATE/cpu.json";v2_reset_failed_baseline cpu || return 3;return 1; }
        value=$(v2_scalar "$STATE/cpu.json" '@.cpu_pct')
        duration=$(v2_scalar "$STATE/cpu.json" '@.window_s');v2_interval "$source" "$duration"
        [ "$start_ms" != null ] || value=null
        read -r load _ < /proc/loadavg;case "$load" in ''|*[!0-9.]*|*.*.*)load=null;;esac
        [ "$value" != null ] && [ "$load" != null ] || quality=partial
        read -r frag < "$STATE/cpu.json"
        v2_emit_core cpu "$source" "$start_ms" "$quality" ",\"values\":{\"cpu_pct\":$value,\"load1\":$load}" "\"detail\":{\"cpu\":$frag}" '"detail":{"detail_omitted":"byte_budget"}';;
      memory)
        (ulimit -f 32 && timeout -k 1 3 awk -f "$LIB/memory.awk" /proc/meminfo) > "$STATE/memory.json" 2>/dev/null || { rm -f "$STATE/memory.json";return 1; }
        total=$(v2_scalar "$STATE/memory.json" '@.mem_total_kb');available=$(v2_scalar "$STATE/memory.json" '@.mem_available_kb')
        if [ "$total" = null ] || [ "$total" = 0 ];then total=null;available=null;fi
        [ "$available" != null ] || quality=partial
        # A contradictory total/available pair is not a valid measurement.
        # Keep the positive total, but do not publish contradictory detail.
        if [ "$available" != null ] && [ "$available" -gt "$total" ];then
          v2_emit memory "$source" null partial ",\"values\":{\"mem_total_kb\":$total,\"mem_available_kb\":null}"
          return $?
        fi
        read -r frag < "$STATE/memory.json"
        v2_emit_core memory "$source" null "$quality" ",\"values\":{\"mem_total_kb\":$total,\"mem_available_kb\":$available}" "\"detail\":$frag" '"detail":{"detail_omitted":"byte_budget"}';;
      traffic)
        local network_v2=1
        collect_network || { v2_reset_failed_baseline traffic || return 3;return 1; }
        source=$(v2_ms "$uptime")
        rx=$(v2_scalar "$STATE/network.json" '@.rx_bytes_delta');tx=$(v2_scalar "$STATE/network.json" '@.tx_bytes_delta')
        duration=$(v2_scalar "$STATE/network.json" '@.elapsed_s')
        [ "$duration" != null ] || duration=$(v2_scalar "$STATE/network.json" '@.uplink_elapsed_s')
        v2_interval "$source" "$duration"
        if [ "$duration" != null ] && { [ "$start_ms" = null ] || [ "$((source-start_ms))" -gt 3600000 ]; };then
          # Do not publish per-role/detail deltas after invalidating their
          # interval. The next counter sweep retains its fresh baseline.
          rm -f "$STATE/traffic.clock" || return 1
          v2_emit traffic "$source" null unavailable ',"values":{"rx_bytes_delta":null,"tx_bytes_delta":null}'
          return $?
        fi
        if [ "$start_ms" = null ];then rx=null;tx=null;fi
        # Same boot and uninterrupted fresh clock epoch at both ends.
        # A step or stale marker does not erase measured counter bytes.
        local previous_epoch='' previous_sync=0 proof_json=null
        v2_clock_at "$source";observation_wall=null
        wall=$clock_wall;start_wall=null
        previous_wall=0;previous_src=0;previous_iso=null
        [ ! -r "$STATE/traffic.clock" ] || read -r previous_wall previous_src previous_iso previous_epoch previous_sync < "$STATE/traffic.clock"
        if v2_uint "$previous_wall" && v2_uint "$previous_src" && v2_uint "$previous_sync" &&
          [ "$wall" -gt 0 ] && [ "$previous_wall" -gt 0 ] && [ -n "$clock_epoch" ] &&
          [ "$previous_epoch" = "$clock_epoch" ] && [ "$previous_sync" -le "$clock_sync_ms" ] &&
          [ "$start_ms" != null ] && [ "$previous_src" = "$start_ms" ];then
          local drift=$(((wall-previous_wall)*1000-(source-start_ms)))
          if [ "$drift" -ge -2000 ] && [ "$drift" -le 2000 ];then
            case "$previous_iso" in \"????-??-??T??:??:??Z\")
              observation_wall=$observed_at;start_wall=$previous_iso
              proof_json=$(printf '{"start_epoch":"%s","end_epoch":"%s","start_sync_ms":%s,"end_sync_ms":%s}' "$previous_epoch" "$clock_epoch" "$previous_sync" "$clock_sync_ms");;
            esac
          fi
        fi
        printf '%s %s %s %s %s\n' "$wall" "$source" "$observed_at" "${clock_epoch:--}" "$clock_sync_ms" > "$STATE/traffic.clock.new" &&
          mv "$STATE/traffic.clock.new" "$STATE/traffic.clock" || { rm -f "$STATE/traffic.clock";observation_wall=null;start_wall=null;proof_json=null; }
        [ "$rx" = null ] || rx="\"$rx\"";[ "$tx" = null ] || tx="\"$tx\""
        [ "$rx" != null ] && [ "$tx" != null ] || quality=partial
        read -r frag < "$STATE/network.json"
        frag="${frag%\}},\"clock_proof\":$proof_json}"
        local core_values=",\"interval_start_at\":$start_wall,\"values\":{\"rx_bytes_delta\":$rx,\"tx_bytes_delta\":$tx}" rc uplinks
        v2_emit traffic "$source" "$start_ms" "$quality" "$core_values,\"detail\":$frag"
        rc=$?
        [ "$rc" = 2 ] || return "$rc"
        uplinks=$(jsonfilter -i "$STATE/network.json" -e '@.uplinks') || return 1
        case "$uplinks" in \{*\});;*)return 1;;esac
        # Never shed per-role accounting or clock proof with interface detail.
        v2_emit traffic "$source" "$start_ms" partial "$core_values,\"detail\":{\"uplinks\":$uplinks,\"clock_proof\":$proof_json,\"detail_omitted\":\"byte_budget\"}";;
      temperature)
        value=null
        [ ! -r /sys/class/thermal/thermal_zone0/temp ] || value=$(awk '$1~/^-?[0-9]+$/&&$1>=-100000&&$1<=200000{print $1/1000;ok=1}END{if(!ok)print "null"}' /sys/class/thermal/thermal_zone0/temp)
        [ "$value" != null ] || quality=unavailable
        v2_emit temperature "$source" null "$quality" ",\"values\":{\"temp_c\":$value}";;
      *)return 1;;
    esac
}
v2_extend_detail() {
    local base="$1" addition="$2" ceiling="$3" label="$4" a b comma=, cost
    [ -s "$base" ] || return 1
    cost=$(json_budget_bytes "$base") && v2_uint "$cost" && [ "$cost" -le "$ceiling" ] || return 1
    [ -s "$addition" ] || return 0
    IFS= read -r a < "$base" || return 1
    IFS= read -r b < "$addition" || return 1
    case "$a:$b" in \{*\}:\{*\}) ;;*)return 1;;esac
    b=${b#\{};b=${b%\}}
    [ -n "$b" ] || return 0
    [ "$a" != "{}" ] || comma=''
    printf '%s%s%s}\n' "${a%\}}" "$comma" "$b" > "$base.merge" || return 1
    if ! { cost=$(json_budget_bytes "$base.merge") && v2_uint "$cost"; };then
      rm -f "$base.merge";return 1
    fi
    if [ "$cost" -le "$ceiling" ];then
      mv "$base.merge" "$base"
    else
      printf '%s%s"%s_omitted":"combined_byte_budget"}\n' "${a%\}}" "$comma" "$label" > "$base.merge" || return 1
      if ! { cost=$(json_budget_bytes "$base.merge") && v2_uint "$cost" && [ "$cost" -le "$ceiling" ]; };then
        rm -f "$base.merge";return 1
      fi
      mv "$base.merge" "$base"
    fi
}
# Rare Wi-Fi budget fallback. Reproject the same captured snapshot;
# never run iw twice or advance station/survey baselines again.
v2_wifi_copy_scalars() {
    local key type value
    for key in "$@";do
      json_get_type type "$key" || continue
      json_get_var value "$key" || return 1
      json_set_namespace V2W_
      case "$type" in
        string)json_add_string "$key" "$value";;
        int)json_add_int "$key" "$value";;
        double)json_add_double "$key" "$value";;
        boolean)json_add_boolean "$key" "$value";;
        *)json_set_namespace '';return 1;;
      esac
      json_set_namespace ''
    done
}
v2_wifi_summary() (
    local radio keys
    json_set_namespace ''
    parse_json_file "$1" || return 1
    json_set_namespace V2W_;json_init;json_set_namespace ''
    v2_wifi_copy_scalars wifi_uptime_s || return 1
    json_select wifi || return 1
    json_set_namespace V2W_;json_add_object wifi;json_set_namespace ''
    v2_wifi_copy_scalars available interfaces_complete country phy_detail_limit || return 1
    json_set_namespace V2W_;json_add_int phy_detail_reported 0;json_add_string client_detail_omitted byte_budget;json_add_array radios;json_set_namespace ''
    json_select radios || return 1
    json_get_keys keys
    for radio in $keys;do
      json_select "$radio" || return 1
      json_set_namespace V2W_;json_add_object '';json_set_namespace ''
      v2_wifi_copy_scalars name stations_available stations signal_samples frequency width_mhz signal_avg_dbm || return 1
      json_set_namespace V2W_;json_add_array clients;json_close_array;json_add_object survey;json_set_namespace ''
      json_select survey || return 1
      v2_wifi_copy_scalars active_ms busy_ms frequency noise_dbm window_s interval_busy_pct || return 1
      json_select ..;json_select ..
      json_set_namespace V2W_;json_close_object;json_close_object;json_set_namespace ''
    done
    json_set_namespace V2W_;json_close_array;json_close_object;json_dump
)
# Preserve memory pressure gauges and PSI from the original capture if the
# detailed memory and network snapshots cannot fit together. Extract only
# fixed typed fields; do not round counters through a second numeric parser.
v2_pressure_summary() {
    local source="$1" target="$2" uptime window slab swap psi vm zram
    uptime=$(v2_scalar "$source" '@.memory_activity.uptime_s') || return 1
    window=$(v2_scalar "$source" '@.memory_activity.window_s') || return 1
    slab=$(jsonfilter -i "$source" -e '@.memory_activity.slab') || return 1
    swap=$(jsonfilter -i "$source" -e '@.memory_activity.swap') || return 1
    psi=$(jsonfilter -i "$source" -e '@.memory_activity.psi') || return 1
    vm=$(jsonfilter -i "$source" -e '@.memory_activity.vm') || return 1
    zram=$(jsonfilter -i "$source" -e '@.memory_activity.zram') || return 1
    case "$slab:$swap" in \{*\}:\{*\});;*)return 1;;esac
    case "$psi:$vm:$zram" in \[*\]:\[*\]:\[*\]);;*)return 1;;esac
    printf '{"memory_activity":{"uptime_s":%s,"window_s":%s,"slab":%s,"swap":%s,"psi":%s,"vm":[],"zram":[],"detail_omitted":"combined_byte_budget"}}\n' \
      "$uptime" "$window" "$slab" "$swap" "$psi" > "$target"
}
# One slow job at a time. Only the main process queues completed results.
v2_capture_slow() {
    local stream="$1" path stamp fragment value cpu pid name kind total available lost skipped cost
    rm -f "$STATE/slow.result" "$STATE/slow.new"
    case "$stream" in
      pressure)
        rm -f "$STATE/memory-activity.json" "$STATE/softnet.json" "$STATE/v2-pressure.full" "$STATE/v2-pressure.summary"
        collect_memory_activity || return 1
        collect_softnet || return 1
        [ -s "$STATE/memory-activity.json" ] && [ -s "$STATE/softnet.json" ] || return 1
        uptime_now
        IFS= read -r fragment < "$STATE/memory-activity.json" || return 1
        printf '%s,"source_uptime_s":%s}\n' "${fragment%\}}" "$uptime" > "$STATE/v2-pressure.json" || return 1
        # Try complete detail first, then a reduced memory projection
        # with complete network detail. Finally omit the network section.
        cp "$STATE/v2-pressure.json" "$STATE/v2-pressure.full" || return 1
        if v2_extend_detail "$STATE/v2-pressure.json" "$STATE/softnet.json" 7800 softnet &&
           ! grep -q '"softnet_omitted"' "$STATE/v2-pressure.json";then :
        elif v2_pressure_summary "$STATE/memory-activity.json" "$STATE/v2-pressure.summary";then
          IFS= read -r fragment < "$STATE/v2-pressure.summary" || return 1
          printf '%s,"source_uptime_s":%s}\n' "${fragment%\}}" "$uptime" > "$STATE/v2-pressure.json" || return 1
          v2_extend_detail "$STATE/v2-pressure.json" "$STATE/softnet.json" 7800 softnet || return 1
          # If even the summary cannot retain network data, prefer the
          # fuller original memory activity snapshot when it fits.
          if grep -q '"softnet_omitted"' "$STATE/v2-pressure.json" &&
             v2_extend_detail "$STATE/v2-pressure.full" "$STATE/softnet.json" 7800 softnet;then
            mv "$STATE/v2-pressure.full" "$STATE/v2-pressure.json" || return 1
          fi
        else
          # An unavailable memory source has no arrays to project.
          mv "$STATE/v2-pressure.full" "$STATE/v2-pressure.json" || return 1
          v2_extend_detail "$STATE/v2-pressure.json" "$STATE/softnet.json" 7800 softnet || return 1
        fi
        rm -f "$STATE/v2-pressure.full" "$STATE/v2-pressure.summary" || return 1
        path="$STATE/v2-pressure.json";stamp='@.source_uptime_s';;
      connectivity)rm -f "$STATE/connectivity.json";collect_connectivity || return 1;path="$STATE/connectivity.json";stamp='@.connectivity_uptime_s';;
      wifi)
        rm -f "$STATE/wifi.json" "$STATE/v2-wifi-summary.json"
        collect_wifi || return 1;path="$STATE/wifi.json";stamp='@.wifi_uptime_s'
        cost=$(json_budget_bytes "$path") && v2_uint "$cost" || return 1
        if [ "$cost" -gt 12000 ];then
          v2_wifi_summary "$path" > "$STATE/v2-wifi-summary.json" || return 1
          path="$STATE/v2-wifi-summary.json"
        fi;;
      sqm)
        rm -f "$STATE/qdisc.json";collect_qdiscs || return 1
        path="$STATE/qdisc.json";stamp='@.qdisc_uptime_s'
        cost=$(json_budget_bytes "$path") && v2_uint "$cost" || return 1
        if [ "$cost" -gt 3750 ];then
            value=$(v2_scalar "$path" "$stamp")
            printf '{"qdiscs":null,"qdisc_status":"oversize","qdisc_uptime_s":%s}\n' "$value" > "$path" || return 1
        fi;;
      cake_tins)
        rm -f "$STATE/cake-tins.last" "$STATE/cake-tins.json";collect_qdiscs || return 1
        path="$STATE/cake-tins.json";stamp='@.cake_tins_uptime_s'
        cost=$(json_budget_bytes "$path") && v2_uint "$cost" || return 1
        if [ "$cost" -gt 7800 ];then
            value=$(v2_scalar "$path" "$stamp")
            printf '{"cake_tins":null,"cake_tins_uptime_s":%s}\n' "$value" > "$path" || return 1
        fi;;
      process_cpu)
        local process_cpu_coverage_file="$STATE/v2-process-cpu-coverage.json" cpu_coverage
        rm -f "$process_cpu_coverage_file" || return 1
        collect_process_cpu || return 1
        [ -s "$STATE/process-cpu.previous" ] || return 1
        json_init;json_add_array processes_cpu
        while read -r cpu pid name;do
          json_add_object '';json_add_string name "$name";json_add_int pid "$pid";json_add_double cpu_pct "$cpu";json_close_object
        done < "$STATE/process-cpu.input"
        json_close_array;uptime_now;json_add_double processes_uptime_s "$uptime"
        [ -s "$process_cpu_coverage_file" ] || return 1
        IFS= read -r cpu_coverage < "$process_cpu_coverage_file" || return 1
        fragment=$(json_dump) || return 1
        printf '%s,"process_cpu_coverage":%s}\n' "${fragment%\}}" "$cpu_coverage" > "$STATE/v2-process-cpu.json" || return 1
        path="$STATE/v2-process-cpu.json";stamp='@.processes_uptime_s';;
      process_memory)rm -f "$STATE/process.json";collect_processes memory_only || return 1;path="$STATE/process.json";stamp='@.processes_uptime_s';;
      routing)
        rm -f "$STATE/routing-status.json" "$STATE/link-errors.json"
        collect_routing_status || return 1;collect_link_errors || :
        path="$STATE/routing-status.json";stamp='@.routing_status_uptime_s'
        v2_extend_detail "$path" "$STATE/link-errors.json" 3750 link_errors || return 1;;
      services)
        detect_policy_services
        json_init;json_add_object services
        for name in dnsmasq odhcpd sysntpd https-dns-proxy adguardhome hostapd rpcd network uhttpd;do
          [ -x "/etc/init.d/$name" ] || continue
          case "$(procd_service_status "$name")" in true)json_add_boolean "$name" 1;;false)json_add_boolean "$name" 0;;*)json_add_null "$name";;esac
        done
        case "$firewall_active" in 0|1)json_add_boolean firewall "$firewall_active";;*)json_add_null firewall;;esac
        case "$adblock_active" in 0|1)json_add_boolean adblock-fast "$adblock_active";;*)json_add_null adblock-fast;;esac
        json_close_object;json_add_object service_checks
        json_add_string firewall "$firewall_check";json_add_string adblock-fast "$adblock_check";json_close_object
        uptime_now;json_add_double source_uptime_s "$uptime"
        json_dump > "$STATE/v2-services.json";path="$STATE/v2-services.json";stamp='@.source_uptime_s'
        rm -f "$STATE/adguard-stats.json";collect_adguard_stats || :
        v2_extend_detail "$path" "$STATE/adguard-stats.json" 3750 adguard_stats || return 1;;
      hardware)
        rm -f "$STATE/hardware.json" "$STATE/steering.json"
        collect_hardware_detail || return 1
        path="$STATE/hardware.json";stamp='@.hardware_uptime_s'
        json_init;json_add_object memory;collect_memory_diagnostics /proc /sys;json_close_object
        collect_cpu_diagnostics /proc /sys;uptime_now;json_add_double diagnostic_uptime_s "$uptime"
        json_dump > "$STATE/v2-kernel-detail.json"
        v2_extend_detail "$path" "$STATE/steering.json" 11600 steering || return 1
        v2_extend_detail "$path" "$STATE/v2-kernel-detail.json" 11600 kernel_detail || return 1;;
      filesystem)
        json_init;json_add_object storage
        for kind in overlay tmp;do
          [ -d "/$kind" ] || continue
          set -- $(df -k "/$kind" 2>/dev/null | awk 'NR==2{print $2,$3,$4}')
          [ "$#" -eq 3 ] || continue
          json_add_object "$kind";json_add_int total_kb "$1";json_add_int used_kb "$2";json_add_int available_kb "$3";json_close_object
        done
        json_close_object;uptime_now;json_add_double source_uptime_s "$uptime"
        json_dump > "$STATE/v2-filesystem.json";path="$STATE/v2-filesystem.json";stamp='@.source_uptime_s';;
      conntrack)
        total=null;available=null
        [ ! -r /proc/sys/net/netfilter/nf_conntrack_count ] || read -r total < /proc/sys/net/netfilter/nf_conntrack_count
        [ ! -r /proc/sys/net/netfilter/nf_conntrack_max ] || read -r available < /proc/sys/net/netfilter/nf_conntrack_max
        v2_uint "$total" || total=null;v2_uint "$available" || available=null
        json_init;json_add_object firewall
        [ "$total" = null ] && json_add_null conntrack_count || json_add_int conntrack_count "$total"
        [ "$available" = null ] && json_add_null conntrack_max || json_add_int conntrack_max "$available"
        for kind in flow_offloading flow_offloading_hw;do
          value=$(uci -q get "firewall.@defaults[0].$kind")
          case "$value" in 0|1)json_add_boolean "$kind" "$value";;*)json_add_null "$kind";;esac
        done
        json_close_object;uptime_now;json_add_double source_uptime_s "$uptime"
        json_dump > "$STATE/v2-conntrack.json"
        path="$STATE/v2-conntrack.json";stamp='@.source_uptime_s';;
      agent_health)
        local coverage reader_dropped=null backlog_uncertain=false reader_epoch=null uncertain_slow uncertain_fast session_epoch=null session_gap=false
        if [ -r "$STATE/session-epoch" ];then
          read -r session_epoch < "$STATE/session-epoch"
          if valid_uuid "$session_epoch";then session_epoch="\"$session_epoch\"";else session_epoch=null;fi
        fi
        [ ! -e "$STATE/session-gap" ] || session_gap=true
        coverage=$(v2_coverage_read snapshot) || return 1
        uncertain_slow=$(v2_slow_uncertain_json) && uncertain_fast=$(v2_attempt_uncertain_json fast) || return 1
        total=$(du -sk "$STATE/spool") || return 1
        total=${total%%[!0-9]*};v2_uint "$total" || return 1
        if [ -r "$STATE/log-dropped" ];then
          read -r reader_dropped < "$STATE/log-dropped"
          v2_uint "$reader_dropped" || reader_dropped=null
          [ "$reader_dropped" = null ] || [ "$reader_dropped" -le 999999999 ] || reader_dropped=999999999
        fi
        if [ -r "$STATE/log-reader-epoch" ];then
          read -r reader_epoch < "$STATE/log-reader-epoch"
          if valid_uuid "$reader_epoch";then reader_epoch="\"$reader_epoch\"";else reader_epoch=null;fi
        fi
        [ ! -e "$STATE/log-backlog-uncertain" ] || backlog_uncertain=true
        uptime_now;printf '{"queue_allocated_kb":%s,"adaptive_active":%s,"source_uptime_s":%s,"reader_dropped_occurrences":%s,"reader_backlog_discard_uncertain":%s,"reader_epoch":%s,"session_epoch":%s,"session_gap_uncertain":%s,"uncertain_slow_streams":%s,"uncertain_fast_streams":%s,%s\n' "$total" "${adaptive_active:-0}" "$uptime" "$reader_dropped" "$backlog_uncertain" "$reader_epoch" "$session_epoch" "$session_gap" "$uncertain_slow" "$uncertain_fast" "${coverage#\{}" > "$STATE/v2-health.json"
        path="$STATE/v2-health.json";stamp='@.source_uptime_s';;
      *)return 1;;
    esac
    [ -s "$path" ] || return 1
    value=$(v2_scalar "$path" "$stamp");value=$(v2_ms "$value");v2_uint "$value" || return 1
    IFS= read -r fragment < "$path" || return 1
    case "$fragment" in \{*\}) ;;*)return 1;;esac
    printf '%s\n%s\n' "$value" "$fragment" > "$STATE/slow.new" &&
      mv "$STATE/slow.new" "$STATE/slow.result"
}
# Test fixed data containers, not timestamps or a failed source's metadata.
v2_quality_has_keys() (
    local key keys
    for key in "$@";do json_select "$key" 2>/dev/null || return 1;done
    json_get_keys keys
    [ -n "$keys" ]
)
v2_hardware_has_data() (
    local value key keys field
    if json_select hardware 2>/dev/null;then
      json_get_var value irq_cpu_count
      if v2_uint "$value" && [ "$value" -gt 0 ];then return 0;fi
      json_select ..
    fi
    if json_select conntrack_events 2>/dev/null;then
      json_get_var value complete
      if [ "$value" = 1 ] && v2_quality_has_keys counters;then return 0;fi
      json_select ..
    fi
    if json_select steering 2>/dev/null;then
      json_get_var value reason
      if [ -z "$value" ];then
        json_get_var value queue_files_seen
        v2_uint "$value" && return 0
      fi
      json_select ..
    fi
    if json_select memory 2>/dev/null;then
      for key in page_kb dt_ram_bytes;do json_get_var value "$key";v2_uint "$value" && return 0;done
      for key in accounting_kb kernel_kb zones free_blocks slab allocinfo reservations swap zram;do
        v2_quality_has_keys "$key" && return 0
      done
      if json_select sockets 2>/dev/null;then
        json_get_var value used;v2_uint "$value" && return 0
        for key in TCP UDP UDPLITE RAW FRAG;do v2_quality_has_keys "$key" && return 0;done
        json_select ..
      fi
      json_select ..
    fi
    v2_quality_has_keys cpu_softirq && return 0
    if json_select cpu_frequency 2>/dev/null;then
      json_get_keys keys
      for key in $keys;do
        json_select "$key" || return 1
        for field in scaling_cur_freq scaling_min_freq scaling_max_freq;do
          json_get_var value "$field";v2_uint "$value" && return 0
        done
        json_select ..
      done
    fi
    return 1
)
# Conservative status: known source absence is not a zero measurement.
# Rich collectors with incomplete internal coverage stay partial.
v2_slow_quality() (
    local stream="$1" available count max family observed=0 disabled keys
    parse_json "$2" || return 1
    case "$stream" in
      agent_health)echo valid;;
      pressure)
        # A successful parser may produce empty arrays and null gauges
        # after all its source reads fail. Timestamps alone are not data.
        if json_select memory_activity 2>/dev/null;then
          for family in vm psi zram;do
            v2_quality_has_keys "$family" && observed=1
          done
          if json_select slab 2>/dev/null;then
            for family in total_kb reclaimable_kb unreclaimable_kb;do
              json_get_var available "$family";v2_uint "$available" && observed=1
            done
            json_select ..
          fi
          if json_select swap 2>/dev/null;then
            for family in total_kb free_kb;do
              json_get_var available "$family";v2_uint "$available" && observed=1
            done
            json_select ..
          fi
          json_select ..
        fi
        v2_quality_has_keys softnet cores && observed=1
        if [ "$observed" = 1 ];then echo partial;else echo unavailable;fi;;
      sqm|cake_tins)
        local field=qdiscs type
        [ "$stream" != cake_tins ] || field=cake_tins
        json_get_type type "$field"
        case "$type" in null)echo unavailable;;array|object)echo partial;;*)return 1;;esac;;
      process_cpu)
        json_select process_cpu_coverage || { echo partial;return; }
        json_get_var available status
        case "$available" in observed)echo partial;;baseline_unavailable|no_comparable_tasks)echo unavailable;;*)return 1;;esac;;
      process_memory)
        json_select process_accounting || return 1
        json_get_var disabled reason
        if [ "$disabled" = 'scan timed out or unavailable' ];then echo unavailable;else echo partial;fi;;
      wifi)
        json_select wifi || return 1
        json_get_var available available
        case "$available" in 0)echo unavailable;;1)echo partial;;*)return 1;;esac;;
      connectivity)
        json_select connectivity || return 1
        json_get_var disabled reason
        if [ "$disabled" = 'optional probes disabled' ];then echo skipped;return;fi
        for family in ipv4 ipv6 gateway dns;do
          if json_select "$family" 2>/dev/null;then
            json_get_var available available
            [ "$available" != 1 ] || observed=1
            json_select ..
          fi
        done
        if [ "$observed" = 1 ];then echo partial;else echo unavailable;fi;;
      conntrack)
        json_select firewall || return 1
        json_get_var count conntrack_count;json_get_var max conntrack_max
        if v2_uint "$count" && v2_uint "$max" && [ "$max" -gt 0 ];then echo valid
        elif v2_uint "$count" || v2_uint "$max";then echo partial
        else echo unavailable;fi;;
      routing)
        for family in routing_status link_errors;do
          if json_select "$family" 2>/dev/null;then
            json_get_var available status
            [ "$available" != observed ] || observed=1
            json_select ..
          fi
        done
        if [ "$observed" = 1 ];then echo partial;else echo unavailable;fi;;
      services)
        json_select services || return 1
        json_get_keys keys
        for family in $keys;do
          json_get_type available "$family"
          [ "$available" != boolean ] || observed=1
        done
        json_select ..
        if json_select adguard_stats 2>/dev/null;then
          json_get_var available status
          [ "$available" != observed ] || observed=1
          json_select ..
        fi
        if [ "$observed" = 1 ];then echo partial;else echo unavailable;fi;;
      hardware)
        if v2_hardware_has_data;then echo partial;else echo unavailable;fi;;
      filesystem)
        json_select storage || return 1
        json_get_keys keys
        case "$keys" in '')echo unavailable;;'overlay tmp'|'tmp overlay')echo valid;;*)echo partial;;esac;;
      *)echo partial;;
    esac
)
v2_finish_slow() {
    local source fragment observation_wall=null rc quality
    { read -r source && IFS= read -r fragment; } < "$STATE/slow.result" ||
      { v2_reset_failed_baseline "$1" || return 3;return 1; }
    quality=$(v2_slow_quality "$1" "$fragment") ||
      { v2_reset_failed_baseline "$1" || return 3;return 1; }
    v2_emit "$1" "$source" null "$quality" ",\"detail\":$fragment"
    rc=$?
    # Cleanup after publication is not a second failed measurement.
    rm -f "$STATE/slow.result" || return 3
    # An oversized slow item is not a measurement. Preserve its original
    # source time and explicit reason using the same bounded stream.
    if [ "$rc" = 2 ];then
        v2_record_slow_failure "$1" "$source" byte_budget || return 3
        return 0
    fi
    return "$rc"
}
# One failed collection is counted once and gets a small explicit marker.
# If the queue cannot retain even that marker, the existing loss ledger
# still reports the failed attempt. Do not invent numeric observations.
v2_failed_slow() {
    local stream="$1" observation_wall=null
    [ ! -e "$STATE/failure-journal" ] || return 1
    v2_now
    v2_record_slow_failure "$stream" "$now_ms" collection
}
# rc=3 denotes an unresolved state transition, never a known failed
# measurement. Keep attempt witnesses intact and let restart recover.
v2_complete_fast() {
    local stream="$1" rc
    v2_capture "$stream" </dev/null;rc=$?
    case "$rc" in 0) ;;3)return 1;;*)v2_drop "$stream" || return 1;;esac
    v2_attempt_finish fast
}
v2_complete_slow() {
    local stream="$1" rc
    v2_finish_slow "$stream";rc=$?
    case "$rc" in 0) return 0;;3)return 1;;*)v2_failed_slow "$stream";;esac
}
v2_status() {
    local root="$1" lost=0 queued=0 ack=0 skipped=0 whole=0
    local totals rejected status_uptime rest
    read -r status_uptime rest < /proc/uptime || return 1
    case "$status_uptime" in ''|*[!0-9.]*)return 1;;esac
    totals=$(v2_coverage_read totals) || return 1
    read -r lost skipped rejected <<EOF
$totals
EOF
    [ ! -r "$STATE/last_ack" ] || read -r ack < "$STATE/last_ack"
    queued=$(du -sk "$STATE/spool") || return 1;queued=${queued%%[!0-9]*}
    whole=$(du -sk "$STATE") || return 1;whole=${whole%%[!0-9]*}
    v2_uint "$lost" && v2_uint "$skipped" && v2_uint "$rejected" &&
      v2_uint "$ack" && v2_uint "$queued" && v2_uint "$whole" || return 1
    printf '{"running":true,"status_uptime_s":%s,"protocol_version":2,"boot_id":"%s","device_id":"%s","queue_bytes":%s,"queue_limit_bytes":%s,"state_bytes":%s,"state_limit_bytes":%s,"dropped_samples":%s,"skipped_slots":%s,"server_rejected_count":%s,"last_ack_uptime_ms":%s,"last_error":"%s"}\n' "$status_uptime" "$boot_id" "$device_id" "$((queued*1024))" "$queue_limit" "$((whole*1024))" "$whole_state_limit" "$lost" "$skipped" "$rejected" "$ack" "${last_error:-}" > "$root/status.new" &&
      mv "$root/status.new" "$root/status.json"
}

# One owned immutable chunk, one cursor, at most one in-flight record.
# No trim/seal before cursor commit: the reserved sequence's published
# file witnesses success. A failed pre-publication attempt may leave a gap.
v2_log_cursor() {
    printf '%s\n' "$*" > "$STATE/log-import.cursor.new" &&
      mv "$STATE/log-import.cursor.new" "$STATE/log-import.cursor"
}
v2_log_recover() {
    local done=0 reserved='' event='' failed='' extra='' prefix file
    [ ! -e "$STATE/log-import.cursor.new" ] || rm -f "$STATE/log-import.cursor.new" || return 1
    if [ ! -e "$STATE/log-import.ready" ];then
      [ ! -e "$STATE/log-import.cursor" ] || rm -f "$STATE/log-import.cursor"
      return $?
    fi
    [ -e "$STATE/log-import.cursor" ] || return 0
    read -r done reserved event failed extra < "$STATE/log-import.cursor" || return 1
    v2_uint "$done" && [ "$done" -le 12 ] && [ -z "$extra" ] || return 1
    [ -n "$reserved" ] || return 0
    v2_uint "$reserved" && valid_uuid "$event" && [ "$done" -lt 12 ] || return 1
    case "$failed" in
      logs|critical|unknown)
        printf '%s 1\n' "$failed" | v2_coverage_apply failed "$event" || return 1
        v2_log_cursor "$((done+1))";;
      '')
        prefix=$(printf '%013d' "$reserved")
        for file in "$STATE/spool/$prefix".logs.* "$STATE/spool/$prefix".critical.*;do
          if [ -f "$file" ];then v2_log_cursor "$((done+1))";return $?;fi
        done
        v2_log_cursor "$done";;
      *)return 1;;
    esac
}
v2_log_failed() {
    v2_log_cursor "$1" "$2" "$3" "$4" && v2_log_recover
}
v2_log_detail() {
    json_init;json_add_int severity "$severity";json_add_string service "$service"
    json_add_string message "$message";json_add_int count "$count"
    case "$first_at" in ""|null);;*)json_add_string first_at "$first_at";;esac
    case "$last_at" in ""|null);;*)json_add_string last_at "$last_at";;esac
    [ "$1" != omitted ] || json_add_string message_omitted byte_budget
    json_dump
}
v2_import_logs() {
    local chunk record severity stream source detail count done=0 line=0 reserved event rc prefix file size
    local service message first_at last_at uptime_s log_import_defer_trim=1 observation_wall=null
    [ "$logs_enabled" = 1 ] || return 0
    v2_log_recover || return 1
    if [ ! -e "$STATE/log-import.ready" ];then
      for chunk in "$STATE/logs/"*.ready;do
        [ -f "$chunk" ] || continue
        mv "$chunk" "$STATE/log-import.ready" || return 1
        break
      done
    fi
    [ -e "$STATE/log-import.ready" ] || return 0
    [ ! -e "$STATE/log-import.cursor" ] || read -r done < "$STATE/log-import.cursor" || return 1
    v2_uint "$done" && [ "$done" -le 12 ] || return 1
    size=$(wc -c < "$STATE/log-import.ready") || return 1
    if [ "$size" -gt 16000 ];then
      : > "$STATE/log-backlog-uncertain" || return 1
      rm -f "$STATE/log-import.ready" && rm -f "$STATE/log-import.cursor"
      return $?
    fi
    while IFS= read -r record || [ -n "$record" ];do
      line=$((line+1))
      if [ "$line" -gt 12 ];then
        : > "$STATE/log-backlog-uncertain" || return 1
        break
      fi
      [ "$line" -gt "$done" ] || continue
      [ "$seq" -lt 9999999999999 ] || return 1
      reserved=$((seq+1))
      read -r event < /proc/sys/kernel/random/uuid || return 1
      v2_log_cursor "$done" "$reserved" "$event" || return 1
      stream=unknown;severity=;uptime_s=;service=;message=;count=;first_at=;last_at=
      if parse_json "$record";then
        json_get_vars severity uptime_s service message count first_at last_at
        case "$severity" in 0|1|2|3)stream=critical;;4|5|6|7)stream=logs;;esac
      fi
      if [ "$stream" = unknown ];then
        : > "$STATE/log-backlog-uncertain" || return 1
        v2_log_failed "$done" "$reserved" "$event" unknown || return 1
      else
        source=$(v2_ms "$uptime_s")
        if ! v2_uint "$source" || [ -z "$message" ] || ! v2_uint "$count" || [ "$count" -lt 1 ] || [ "$count" -gt 1000000 ];then
          : > "$STATE/log-backlog-uncertain" || return 1
          v2_log_failed "$done" "$reserved" "$event" "$stream" || return 1
        else
          detail=$(v2_log_detail full) || return 1
          v2_emit "$stream" "$source" null valid ",\"detail\":$detail"
          rc=$?
          if [ "$rc" = 2 ];then
            reserved=$((seq+1))
            v2_log_cursor "$done" "$reserved" "$event" || return 1
            message='[message omitted: byte budget]'
            detail=$(v2_log_detail omitted) || return 1
            v2_emit "$stream" "$source" null valid ",\"detail\":$detail"
            rc=$?
          fi
          case "$rc" in
            0)v2_log_cursor "$line" || return 1;;
            2)v2_log_failed "$done" "$reserved" "$event" "$stream" || return 1;;
            *)return 1;;
          esac
        fi
      fi
      done=$line
      if ! v2_trim;then
        [ ! -e "$STATE/eviction-journal" ] || return 1
        # Match ordinary emit's fallback when pinned data alone prevents
        # the cap from being met, or the pre-plan allocation check fails.
        prefix=$(printf '%013d' "$reserved")
        for file in "$STATE/spool/$prefix".logs.* "$STATE/spool/$prefix".critical.*;do
          [ ! -f "$file" ] || { printf '%s\n' "$file" | v2_evict_plan || return 1; }
        done
      fi
    done < "$STATE/log-import.ready"
    rm -f "$STATE/log-import.ready" && rm -f "$STATE/log-import.cursor"
}
# Raw reader groups and queued observations have different units.
v2_purge_log_backlog() {
    local file
    for file in "$STATE/log-import.ready" "$STATE/logs/"*.ready "$STATE/logs/current.tmp";do
      [ ! -s "$file" ] || { : > "$STATE/log-backlog-uncertain" || return 1; }
    done
    rm -f "$STATE/log-import.ready" "$STATE/log-import.cursor" "$STATE/log-import.cursor.new" \
      "$STATE/logs/"*.ready "$STATE/logs/current.tmp"
}
# Fingerprints are hints tied to a retained observation or verified receipt,
# never an unconditional indication that the last collection was delivered.
v2_structural_outcome() {
    local identity="$1" outcome="$2" state fingerprint stamp name
    for state in "$STATE/"structural-*;do
      [ -f "$state" ] || continue
      case "${state##*/}" in structural-cadence|structural-timezone|structural-capabilities|structural-package_dependencies|structural-sqm_config|structural-inventory);;*)continue;;esac
      read -r fingerprint stamp name < "$state" || return 1
      case "$name" in "$identity"|"$identity".*);;*)continue;;esac
      if [ "$outcome" = accepted ];then
        printf '%s %s -\n' "$fingerprint" "$stamp" > "$state.new" &&
          mv "$state.new" "$state" || return 1
      else
        rm -f "$state" || return 1
      fi
    done
}
v2_structural_emit() {
    local kind="$1" payload="$2" fingerprint prior='' previous=0 name='' prefix structural_hint structural_fingerprint
    case "$kind" in cadence|timezone|capabilities|package_dependencies|sqm_config|inventory);;*)return 1;;esac
    [ -n "$payload" ] || return 0
    case "$payload" in \{*\}) ;;*)return 1;;esac
    fingerprint=$(printf '%s' "$payload" | sha256sum) || return 1
    fingerprint=${fingerprint%% *}
    if [ -r "$STATE/structural-$kind" ];then read -r prior previous name < "$STATE/structural-$kind";fi
    v2_uint "$previous" || previous=0
    v2_now
    # A missing spool witness (including an old two-field hint) cannot
    # suppress an unchanged state. An accepted receipt is a '-' witness.
    if [ "$prior" = "$fingerprint" ] && [ "$((now_ms-previous))" -lt 1800000 ];then
      case "$name" in -)return 0;;*.structural.*) [ ! -f "$STATE/spool/$name" ] || return 0;;esac
    fi
    observation_wall=null
    structural_hint="$STATE/structural-$kind";structural_fingerprint=$fingerprint
    v2_emit structural "$now_ms" null valid ",\"detail\":{\"kind\":\"$kind\",\"payload\":$payload}"
}
v2_structural_scan() {
    # Read only existing allowlisted collectors; no command/config upload.
    rm -f "$STATE/inventory.json" "$STATE/kernel-capabilities.last" "$STATE/sqm-config.last" "$STATE/router-timezone" || return 1
    collect_inventory && collect_kernel_capabilities && collect_sqm_config
}
v2_structural_emit_or_loss() {
    local rc
    v2_structural_emit "$@";rc=$?
    case "$rc" in 0)return 0;;3)return 1;;*)v2_drop structural;;esac
}
v2_structural_finish() {
    local payload zone
    if [ -s "$STATE/inventory.json" ];then
      IFS= read -r payload < "$STATE/inventory.json"
      v2_structural_emit_or_loss inventory "$payload" || return 1
    fi
    if [ -s "$STATE/kernel-capabilities.last" ];then
      IFS= read -r payload < "$STATE/kernel-capabilities.last"
      v2_structural_emit_or_loss capabilities "$payload" || return 1
    fi
    if [ -s "$STATE/sqm-config.last" ];then
      IFS= read -r payload < "$STATE/sqm-config.last"
      v2_structural_emit_or_loss sqm_config "$payload" || return 1
    fi
    if [ -s "$STATE/router-timezone" ];then
      read -r zone < "$STATE/router-timezone"
      case "$zone" in ''|*[!a-zA-Z0-9_+/-]*) ;;*)v2_structural_emit_or_loss timezone "{\"zone\":\"$zone\"}" || return 1;;esac
    fi
    if [ -s "$STATE/packages.json" ];then
      IFS= read -r payload < "$STATE/packages.json"
      v2_structural_emit_or_loss package_dependencies "$payload" || return 1
    fi
    # Generated policy rows are fixed identifiers and validated integers.
    payload=$(awk -v rev="${policy_revision:-0}" 'BEGIN{printf "{\"revision\":%s,\"streams\":{",rev} {printf "%s\"%s\":{\"publish_ms\":%s,\"sample_ms\":%s,\"points\":%s}",sep,$1,$2,$3,$4;sep=","}END{print "}}"}' "$STATE/policies")
    v2_structural_emit_or_loss cadence "$payload" || return 1
}

# Validate the fixed Worker response shape. Server-side expiry uses the
# authoritative clock; an unsynchronized router must not invent UTC.
v2_parse_diagnostic_poll() (
    local keys type id kind expires key
    parse_json_file "$STATE/response" || return 1
    json_get_keys keys;set -- $keys;[ "$#" -eq 1 ] && [ "$1" = request ] || return 1
    json_get_type type request;[ "$type" = object ] || return 1
    json_select request || return 1
    json_get_keys keys;set -- $keys;[ "$#" -eq 3 ] || return 1
    for key in id kind expires_at;do
      json_get_type type "$key";[ "$type" = string ] || return 1
    done
    json_get_var id id;json_get_var kind kind;json_get_var expires expires_at
    case "$id" in *[!0-9a-fA-F-]*)return 1;;esac
    printf '%s\n' "$id" | grep -Eq '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' || return 1
    case "$kind" in system|ppe|edma);;*)return 1;;esac
    case "$expires" in *[!0-9TZ:+.-]*)return 1;;esac
    printf '%s\n' "$expires" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$' || return 1
    printf '%s %s\n' "$id" "$kind"
)
# Poll only following successful transport, with explicit local opt-in.
# Restore the immutable upload acknowledgement even if polling fails.
v2_after_upload() {
    v2_diagnostic_consent || return 0
    local previous=0 id kind seen='' seen_file=''
    v2_now
    [ ! -r "$STATE/diagnostic-poll-at" ] || read -r previous < "$STATE/diagnostic-poll-at"
    v2_uint "$previous" || previous=0
    [ "$((now_ms-previous))" -ge 60000 ] || return 0
    printf '%s\n' "$now_ms" > "$STATE/diagnostic-poll-at"
    mv "$STATE/response" "$STATE/upload-response" || return 1
    printf '{"schema_version":2,"device_id":"%s","boot_id":"%s","producer_id":"%s","uptime_ms":%s}\n' "$device_id" "$boot_id" "$producer_id" "$now_ms" > "$STATE/diagnostic-poll"
    if v2_send diagnostic-poll "$STATE/diagnostic-poll";then
      local job=''
      job=$(v2_parse_diagnostic_poll) || job=''
      id=${job%% *};kind=${job#* }
      [ ! -r "$STATE/diagnostic-seen" ] || read -r seen seen_file < "$STATE/diagnostic-seen"
      case "$seen_file" in ''|*[!0-9a-z_.-]*|*..*)seen='';;esac
      if v2_diagnostic_consent && valid_uuid "$id" && { [ "$id" != "$seen" ] || [ ! -f "$STATE/spool/$seen_file" ]; };then
        case "$kind" in system|ppe|edma)
          printf '%s %s\n' "$id" "$kind" > "$STATE/diagnostic-offer.new" &&
            mv "$STATE/diagnostic-offer.new" "$STATE/diagnostic-offer";;
        esac
      fi
    fi
    mv "$STATE/upload-response" "$STATE/response" || return 1
    printf '200\n' > "$STATE/http.code"
}
# The main process alone owns job creation and witness checks.
v2_accept_diagnostic_offer() {
    [ -s "$STATE/diagnostic-offer" ] || return 0
    local id kind seen='' seen_file=''
    read -r id kind < "$STATE/diagnostic-offer" || return 1
    rm -f "$STATE/diagnostic-offer" || return 1
    v2_diagnostic_consent && valid_uuid "$id" || return 0
    [ ! -r "$STATE/diagnostic-seen" ] || read -r seen seen_file < "$STATE/diagnostic-seen"
    case "$seen_file" in ''|*[!0-9a-z_.-]*|*..*)seen='';;esac
    if [ "$id" = "$seen" ] && [ -f "$STATE/spool/$seen_file" ];then return 0;fi
    [ ! -s "$STATE/diagnostic-job" ] || return 0
    case "$kind" in system|ppe|edma)
        printf '%s %s\n' "$id" "$kind" > "$STATE/diagnostic-job.new" &&
          mv "$STATE/diagnostic-job.new" "$STATE/diagnostic-job";;
    esac
}
# On-demand system diagnostics are cumulative-only: the periodic IRQ
# baseline and steering/hardware caches belong to the scheduled collector.
v2_system_capture_cleanup() {
    local work="$STATE/diagnostic-system" scratch
    [ ! -L "$work" ] || return 1
    [ -d "$work" ] || return 0
    # Only V2 owns this private directory. A killed Qualcomm reader may
    # leave its bounded raw debugfs file; do not remove unrelated RPC work.
    for scratch in "$work"/qualcomm.*;do
      [ -d "$scratch" ] || continue
      [ ! -L "$scratch" ] || return 1
      rm -f "$scratch/raw" && rmdir "$scratch" || return 1
    done
    rm -f "$work/irq.previous" "$work/irq.previous.new" "$work/irq.json" \
      "$work/hardware.new" "$work/hardware.json" "$work/hardware.dirty" \
      "$work/steering.new" "$work/steering.json" "$work/steering.dirty" || return 1
    rmdir "$work"
}
v2_capture_system() (
    local parent="$STATE"
    v2_system_capture_cleanup || return 1
    mkdir -m 700 "$parent/diagnostic-system" || return 1
    trap 'STATE="$parent";v2_system_capture_cleanup' EXIT
    trap 'exit 1' INT TERM
    STATE="$parent/diagnostic-system"
    collect_hardware_detail && [ -s "$STATE/hardware.json" ] || return 1
    head -c 12001 "$STATE/hardware.json"
)
v2_capture_qualcomm() (
    local parent="$STATE" kind="$1"
    v2_system_capture_cleanup || return 1
    mkdir -m 700 "$parent/diagnostic-system" || return 1
    trap 'STATE="$parent";v2_system_capture_cleanup' EXIT
    trap 'exit 1' INT TERM
    STATE="$parent/diagnostic-system"
    . "$LIB/qualcomm-snapshot.sh"
    collect_qualcomm_snapshot "$kind"
)
v2_capture_diagnostic() {
    local id kind cost raw_cost
    v2_diagnostic_consent || return 1
    read -r id kind < "$STATE/diagnostic-job" || return 1
    valid_uuid "$id" || return 1
    rm -f "$STATE/diagnostic-capture" "$STATE/diagnostic-capture.new"
    case "$kind" in
      system)
        v2_capture_system > "$STATE/diagnostic-capture.new" || rm -f "$STATE/diagnostic-capture.new";;
      ppe|edma)
        (ulimit -f 32;v2_capture_qualcomm "$kind") > "$STATE/diagnostic-capture.new" 2>/dev/null || rm -f "$STATE/diagnostic-capture.new";;
      *)return 1;;
    esac
    if [ ! -s "$STATE/diagnostic-capture.new" ] ||
       ! { raw_cost=$(wc -c < "$STATE/diagnostic-capture.new") && v2_uint "$raw_cost" && [ "$raw_cost" -le 12000 ]; } ||
       ! { cost=$(json_budget_bytes "$STATE/diagnostic-capture.new") && v2_uint "$cost" && [ "$cost" -le 15000 ]; } ||
       ! parse_json_file "$STATE/diagnostic-capture.new";then
      printf '{"status":"unavailable_or_oversize"}\n' > "$STATE/diagnostic-capture.new" || return 1
    fi
    # Do not publish a captured body if the saved consent changed during
    # collection or if the job disappeared/replaced before completion.
    if ! v2_diagnostic_consent || [ "$(cat "$STATE/diagnostic-job" 2>/dev/null)" != "$id $kind" ];then
      rm -f "$STATE/diagnostic-capture.new"
      return 1
    fi
    mv "$STATE/diagnostic-capture.new" "$STATE/diagnostic-capture"
}
v2_finish_diagnostic() {
    local id kind snapshot observation_wall=null rc diagnostic_hint_id
    v2_diagnostic_consent || return 1
    read -r id kind < "$STATE/diagnostic-job" || return 1
    IFS= read -r snapshot < "$STATE/diagnostic-capture" || return 1
    valid_uuid "$id" || return 1
    case "$kind" in system|ppe|edma);;*)return 1;;esac
    diagnostic_hint_id=$id
    v2_now
    v2_emit diagnostics "$now_ms" null valid ",\"detail\":{\"kind\":\"$kind\",\"request_id\":\"$id\",\"snapshot\":$snapshot}"
    rc=$?
    if [ "$rc" = 2 ];then
      v2_emit diagnostics "$now_ms" null valid ",\"detail\":{\"kind\":\"$kind\",\"request_id\":\"$id\",\"snapshot\":{\"status\":\"unavailable_or_oversize\"}}" || return $?
    elif [ "$rc" != 0 ];then return "$rc";fi
    rm -f "$STATE/diagnostic-job" "$STATE/diagnostic-capture" || return 3
}
v2_complete_diagnostic() {
    local rc
    v2_finish_diagnostic;rc=$?
    case "$rc" in 0)return 0;;3)return 1;;esac
    # Record a known failure before cleaning its transient capture.
    v2_drop diagnostics && rm -f "$STATE/diagnostic-job" "$STATE/diagnostic-capture"
}
# Local opt-out must never resend a sealed private body. Retain unrelated
# observations with their original identities: if the old upload committed,
# server-side per-item deduplication makes the new batch safe; otherwise
# those observations are still deliverable. Cannot undo a prior upload.
v2_unpublish_private() {
    local mode="$1" pattern match=1
    case "$mode" in logs)pattern='\.(logs|critical)\.';;diagnostics)pattern='\.diagnostics\.';;*)return 1;;esac
    if [ -s "$STATE/pending" ];then
      grep -Eq "$pattern" "$STATE/selected";match=$?
      [ "$match" -le 1 ] || return 1
    fi
    if [ "$match" -eq 0 ];then
      rm -f "$STATE/pending" "$STATE/pending.gz" || return 1
      rm -f "$STATE/selected" "$STATE/isolation-limit" || return 1
    fi
}
v2_purge_streams() {
    local mode="$1" file
    v2_ack_recover && v2_quarantine_recover_private && v2_evict_recover || return 1
    case "$mode" in
      logs)set -- "$STATE/spool/"*.logs.* "$STATE/spool/"*.critical.*;;
      diagnostics)set -- "$STATE/spool/"*.diagnostics.*;;
      *)return 1;;
    esac
    # Publish the discard intent BEFORE unpublishing the private body.
    # Even an empty plan can cover selected records missing after an ACK
    # interruption. Recovery runs regardless of the current consent value.
    {
      for file in "$@";do
        [ ! -f "$file" ] || printf '%s\n' "$file"
      done
    } > "$STATE/privacy-plan" || return 1
    v2_discard_plan "$STATE/privacy-journal" privacy "$mode" < "$STATE/privacy-plan" || return 1
    rm -f "$STATE/privacy-plan"
}
v2_purge_diagnostics() {
    v2_purge_streams diagnostics || return 1
    rm -f "$STATE/diagnostic-job" "$STATE/diagnostic-capture" "$STATE/diagnostic-capture.new" "$STATE/diagnostic-job.new" "$STATE/diagnostic-offer" "$STATE/diagnostic-offer.new"
}

# Refresh saved opt-outs even when transport is paused or backlogged. The
# parent alone owns queue mutation. Stop the sender before deleting any
# selected body or diagnostic poll output; ambiguous delivery is covered
# by the existing per-item deduplication, not an assumed failed upload.
# A new opt-in requires a reload, so a running session cannot re-enable.
v2_refresh_private_consent() {
    local revoke_logs=0 revoke_diagnostics=0
    if [ "$logs_enabled" = 1 ] && ! v2_log_consent;then revoke_logs=1;fi
    if [ "$remote_v2_diagnostics" = 1 ] && ! v2_diagnostic_consent;then revoke_diagnostics=1;fi
    [ "$revoke_logs$revoke_diagnostics" != 00 ] || return 0
    if [ -n "$send_pid" ];then
      terminate_roots "$send_pid"
      wait "$send_pid" 2>/dev/null || :
      send_pid=''
    fi
    if [ "$revoke_diagnostics" = 1 ];then
      remote_v2_diagnostics=0
      if [ "$slow_stream" = diagnostics ];then
        terminate_roots "$slow_pid"
        slow_pid='';slow_stream=''
      fi
      v2_purge_diagnostics && v2_system_capture_cleanup || return 1
      rm -f "$STATE/diagnostic-poll" "$STATE/upload-response" || return 1
      last_error=local_diagnostic_consent_changed
    fi
    if [ "$revoke_logs" = 1 ];then
      logs_enabled=0
      v2_stop_logs || return 1
      : > "$STATE/log-backlog-uncertain" || return 1
      v2_purge_streams logs || return 1
      last_error=local_log_consent_changed
    fi
    # If the original selection survived, preserve its recovery state.
    [ -s "$STATE/pending" ] || recover_requested=0
    backoff=5;next_send=0
}

# Launch a single supervisor before either reader. It owns the existing
# tick loop and inherited lock. Each reader publishes its identity before
# opening the FIFO, then checks its supervisor and main process. If the
# supervisor dies, the main process can clean its recorded readers.
v2_process_identity() {
    local stat fields
    v2_uint "$1" && [ "$1" -gt 0 ] || return 1
    IFS= read -r stat < "/proc/$1/stat" || return 1
    fields=${stat##*) };set -- $fields
    [ "$#" -ge 20 ] && [ "$1" != Z ] && [ "$1" != X ] || return 1
    shift 19
    v2_uint "$1" || return 1
    printf '%s\n' "$1"
}
v2_same_process() {
    local identity
    identity=$(v2_process_identity "$1" 2>/dev/null) && [ "$identity" = "$2" ]
}
v2_reader_identity() {
    # Read /proc/self in this shell, not a command substitution ($$ is
    # inherited by BusyBox subshells). Record PID and start ticks.
    local kind="$1" stat pid fields
    IFS= read -r stat < /proc/self/stat || return 1
    pid=${stat%% *};fields=${stat##*) };set -- $fields
    [ "$#" -ge 20 ] || return 1;shift 19
    v2_uint "$pid" && v2_uint "$1" || return 1
    printf '%s %s\n' "$pid" "$1" > "$STATE/reader-$kind.new" &&
      mv "$STATE/reader-$kind.new" "$STATE/reader-$kind"
}
v2_reader_cleanup() {
    local kind pid identity
    for kind in awk logread;do
      if [ -r "$STATE/reader-$kind" ];then
        read -r pid identity < "$STATE/reader-$kind" &&
          v2_same_process "$pid" "$identity" && kill -KILL "$pid" 2>/dev/null || :
      fi
    done
}
v2_reader_logread() { TZ=UTC0 exec logread -f; }
v2_reader_worker() (
    local kind="$1"
    v2_reader_identity "$kind" || exit 1
    v2_same_process "$supervisor_pid" "$supervisor_identity" &&
      v2_same_process "$owner_pid" "$owner_identity" || exit 1
    exec 8>&-
    case "$kind" in
      awk)exec awk -v stream=1 -v spool="$STATE/logs" -v threshold="$log_severity" -v budget=100 \
        -v addresses=0 -v private_v2=1 -v no_wall=1 -v dropfile="$STATE/log-dropped" -f "$LIB/logs.awk" < "$STATE/logpipe";;
      logread)v2_reader_logread > "$STATE/logpipe" 2>/dev/null;;
      *)exit 1;;
    esac
)
v2_reader_supervisor() (
    local supervisor_pid supervisor_identity reader_pid reader_identity logger_pid logger_identity
    v2_reader_identity supervisor || exit 1
    read -r supervisor_pid supervisor_identity < "$STATE/reader-supervisor" || exit 1
    trap 'v2_reader_cleanup' EXIT
    trap 'exit 1' PIPE INT TERM
    v2_same_process "$owner_pid" "$owner_identity" || exit 1
    # Open read/write so child FIFO open cannot wedge startup.
    # All workers close the inherited copy before exec.
    exec 8<> "$STATE/logpipe" || exit 1
    v2_reader_worker awk & reader_pid=$!
    v2_reader_worker logread & logger_pid=$!
    reader_identity=$(v2_process_identity "$reader_pid") &&
      logger_identity=$(v2_process_identity "$logger_pid") || exit 1
    while sleep 5;do
      v2_same_process "$owner_pid" "$owner_identity" &&
      v2_same_process "$reader_pid" "$reader_identity" &&
      v2_same_process "$logger_pid" "$logger_identity" || exit 1
      # A stuck reader cannot indefinitely block the supervisor.
      timeout 2 sh -c 'printf "__NICX_TICK__\n" >&8' || exit 1
    done
)
v2_stop_logs() {
    stop_logs || return 1
    v2_reader_cleanup
    rm -f "$STATE/reader-awk" "$STATE/reader-logread" "$STATE/reader-supervisor" \
      "$STATE/reader-awk.new" "$STATE/reader-logread.new" "$STATE/reader-supervisor.new"
}
v2_start_logs() {
    local owner_pid=$$ owner_identity
    owner_identity=$(v2_process_identity "$owner_pid") || return 1
    rm -f "$STATE/logpipe" "$STATE/reader-awk" "$STATE/reader-logread" "$STATE/reader-supervisor" || return 1
    mkfifo -m 600 "$STATE/logpipe" || return 1
    v2_reader_supervisor & log_pid=$!
    logread_pid=;tick_pid=
}
v2_session_begin() {
    local epoch
    if [ -e "$STATE/session-epoch" ];then
      : > "$STATE/session-gap" || return 1
    fi
    read -r epoch < /proc/sys/kernel/random/uuid && valid_uuid "$epoch" || return 1
    printf '%s\n' "$epoch" > "$STATE/session-epoch.new" &&
      mv "$STATE/session-epoch.new" "$STATE/session-epoch"
}
v2_main() {
    # Use a separate RAM namespace, but share the agent kernel lock.
    local root="$STATE" last_error= last_http=0
    init_state_dirs || exit 1
    exec 9>> "$root/agent.lock";flock -n 9 || exit 1
    STATE="$root/v2";load_config
    saved_log_consent || logs_enabled=0
    [ "$enabled" = 1 ] && valid_endpoint "$endpoint" && valid_uuid "$device_id" || exit 1
    read -r boot_id < /proc/sys/kernel/random/boot_id || exit 1
    v2_init && v2_session_begin || exit 1
    local whole_state_limit=$((buffer_kb*1024)) spool_ceiling=$queue_limit
    : > "$STATE/limits";: > "$STATE/policies"
    local stream sample publish min max points max_bytes class span step count slot ordinal previous prior accounted now next_send=0 backoff=5 send_pid= slow_pid= slow_stream= next_structural=0 next_status=0 next_pressure=0 next_consent=0 heartbeat_due=0 heartbeat=0 recovery=0 recover_requested=0 transport_paused=0
    while read -r stream sample publish min max points max_bytes class;do
      if v2_policy "$stream" "$sample" "$publish" "$min" "$max" >> "$STATE/policies";then
        read -r _ span step < "$STATE/schedule/$stream.policy"
      else
        span=$((publish*1000))
      fi
      printf '%s %s %s %s %s\n' "$stream" "$span" "$points" "$max_bytes" "$class" >> "$STATE/limits"
    done < "$LIB/v2-streams.tsv"
    v2_load_policy_revision || exit 1
    printf 'structural 60000 8 16384 n\nlogs 60000 100 2048 n\ncritical 15000 16 2048 c\ndiagnostics 15000 2 16384 o\n' >> "$STATE/limits"
    privacy_addresses=0
    mkdir -p "$root/lock" || exit 1
    printf '%s\n' "$$" > "$root/lock/pid" || exit 1
    trap 'terminate_roots "$send_pid" "$slow_pid";v2_stop_logs;rm -f "$root/lock/pid" "$STATE/auth" "$STATE/logpipe"' EXIT
    trap 'exit 0' INT TERM
    # The previous reader may have died with unflushed groups even if
    # current.tmp is absent. Keep uncertainty for this producer scope.
    if [ -e "$STATE/log-reader-epoch" ] || [ -s "$STATE/logs/current.tmp" ];then
      : > "$STATE/log-backlog-uncertain" || exit 1
    fi
    rm -f "$STATE/log-dropped" "$STATE/log-dropped.new" "$STATE/log-reader-epoch" || exit 1
    if v2_log_consent;then
      rm -f "$STATE/logs/current.tmp" || exit 1
      read -r reader_epoch < /proc/sys/kernel/random/uuid || exit 1
      printf '%s\n' "$reader_epoch" > "$STATE/log-reader-epoch" || exit 1
      v2_start_logs || exit 1
    else
      logs_enabled=0
      v2_purge_streams logs || exit 1
    fi
    remote_v2_diagnostics=0
    if [ "$diagnostics_enabled" = 1 ] && [ "$(uget v2_remote_diagnostics)" = 1 ];then
      remote_v2_diagnostics=1
    else
      v2_purge_diagnostics && v2_system_capture_cleanup || exit 1
    fi
    v2_now;schedule_start_ms=$now_ms
    while :;do
      v2_evict_recover || exit 1
      v2_now;now=$now_ms
      if [ "$now" -ge "$next_pressure" ];then
        v2_pressure_check
        next_pressure=$(((now/10000+1)*10000))
      fi
      if [ "$now" -ge "$next_consent" ];then
        v2_refresh_private_consent || exit 1
        next_consent=$((now+5000))
      fi
      if [ -n "$slow_pid" ] && ! child_alive "$slow_pid";then
        if wait "$slow_pid";then
          if [ "$slow_stream" = structural ];then v2_structural_finish || exit 1;elif [ "$slow_stream" = diagnostics ];then v2_complete_diagnostic || exit 1;else v2_complete_slow "$slow_stream" || exit 1;fi
        else
          v2_failed_slow "$slow_stream" && v2_reset_failed_baseline "$slow_stream" || exit 1
          [ "$slow_stream" != diagnostics ] || rm -f "$STATE/diagnostic-job" "$STATE/diagnostic-capture" || exit 1
        fi
        if v2_slow_stream_valid "$slow_stream";then v2_slow_attempt_finish || exit 1;fi
        slow_pid='';slow_stream=''
      fi
      if [ -z "$send_pid" ];then v2_accept_diagnostic_offer || exit 1;fi
      if [ -z "$slow_pid" ] && [ "$remote_v2_diagnostics" = 1 ] && [ -s "$STATE/diagnostic-job" ];then
        slow_stream=diagnostics
        (v2_capture_diagnostic) </dev/null & slow_pid=$!
      fi
      if [ -z "$slow_pid" ] && [ "$now" -ge "$next_structural" ];then
        slow_stream=structural
        (v2_structural_scan) </dev/null & slow_pid=$!
        next_structural=$(((now/300000+1)*300000))
      fi
      while read -r stream span step count;do
        case "$stream" in cpu|memory|traffic|temperature);;*)continue;;esac
        v2_slot "$span" "$step" "$count" "$now"
        v2_read_cursor "$stream" || exit 1
        [ "$slot" != "$previous" ] || continue
        v2_attempt_begin fast "$stream" || exit 1
        v2_mark_attempt "$stream" "$slot" "$ordinal" "$span" "$step" "$count" || exit 1
        v2_complete_fast "$stream" || exit 1
      done < "$STATE/policies"
      if [ -z "$slow_pid" ];then v2_now;now=$now_ms;fi
      if [ -z "$slow_pid" ];then
        v2_choose_slow "$now";local choose_rc=$?
        case "$choose_rc" in
          0)
            v2_slow_attempt_begin "$slow_choice" || exit 1
            v2_mark_attempt "$slow_choice" "$slow_slot" "$slow_ordinal" "$slow_span" "$slow_step" "$slow_count" || exit 1
            slow_stream=$slow_choice
            (v2_capture_slow "$slow_stream") </dev/null & slow_pid=$!;;
          1);;
          *)exit 1;;
        esac
      fi
      if [ "$logs_enabled" = 1 ];then
        if ! child_alive "$log_pid";then
          : > "$STATE/log-backlog-uncertain" || exit 1
          exit 1
        fi
      fi
      v2_import_logs || exit 1
      v2_now
      if [ -n "$send_pid" ] && ! child_alive "$send_pid";then
        local completed=0 recovery_rc=1
        if wait "$send_pid";then
          if [ "$recovery" = 1 ];then
            v2_finish_recovery;recovery_rc=$?
            case "$recovery_rc" in 0|3)completed=1;;esac
          else
            v2_ack && completed=1
          fi
        fi
        [ ! -e "$STATE/ack-journal" ] || exit 1
        if [ "$completed" = 1 ];then
          last_error=;last_http=200;recover_requested=0
          backoff=5;next_send=$((now_ms+5000))
          # A fence is not an active upload. Only a real receipt refreshes
          # the liveness timestamp; unsealed work may be sent immediately.
          if [ "$recovery_rc" = 3 ];then last_error=isolated_payload_discarded
          elif [ "$recovery" = 0 ] || [ ! -s "$STATE/isolation-limit" ];then
            heartbeat_due=$((now_ms+60000));printf '%s\n' "$now_ms" > "$STATE/last_ack"
          fi
        else
          last_http=0;[ ! -r "$STATE/http.code" ] || read -r last_http < "$STATE/http.code"
          case "$last_http" in 401|403)last_error=credentials_rejected;;400|413|415)last_error=permanent_or_incompatible_payload;;429)last_error=rate_limited;;200)last_error=invalid_acknowledgment;;*)last_error=transport_failed;;esac
          local refusal
          refusal=$(jsonfilter -i "$STATE/response" -e '@.error' 2>/dev/null)
          if [ "$last_http" = 0 ] && [ "$refusal" = local_diagnostic_consent_changed ];then
            if [ "$slow_stream" = diagnostics ];then
              terminate_roots "$slow_pid";slow_pid='';slow_stream=''
            fi
            remote_v2_diagnostics=0
            v2_purge_diagnostics || exit 1
            recover_requested=0;backoff=5;last_error=local_diagnostic_consent_changed
          elif [ "$last_http" = 0 ] && [ "$refusal" = local_log_consent_changed ];then
            v2_stop_logs || exit 1
            logs_enabled=0
            : > "$STATE/log-backlog-uncertain" || exit 1
            v2_purge_streams logs || exit 1
            recover_requested=0;backoff=5;last_error=local_log_consent_changed
          fi
          if [ "$last_http" = 429 ] && [ ! -f "$STATE/telemetry-attempted" ];then
            case "$(jsonfilter -i "$STATE/response" -e '@.error' 2>/dev/null)" in
              registration_daily_quota)last_error=registration_daily_quota;;
              registration_identity_quota)last_error=registration_identity_quota;;
              registration_storage_unavailable)last_error=registration_storage_unavailable;;
              registration_storage_limit)last_error=registration_storage_limit;;
            esac
          fi
          if [ "$recovery_rc" = 2 ];then
            last_error=isolated_payload_requires_review;recover_requested=1;backoff=900;transport_paused=1
          elif [ "$recovery" = 0 ] && [ -f "$STATE/telemetry-attempted" ];then
            case "$last_http:$(jsonfilter -i "$STATE/response" -e '@.error' 2>/dev/null)" in
              400:validation_failed|400:invalid_json|413:body_too_large)recover_requested=1;;
            esac
          fi
          case "$last_http" in 401|403)transport_paused=1;backoff=900;;400|413|415)
            [ "$recover_requested" = 1 ] && [ "$recovery" = 0 ] || backoff=900;;
          429)[ "$backoff" -ge 60 ] || backoff=60;;esac
          local jitter_uuid jitter
          read -r jitter_uuid < /proc/sys/kernel/random/uuid;jitter=${jitter_uuid%%-*}
          jitter=$((0x$jitter%(backoff/4+1)))
          next_send=$((now_ms+(backoff+jitter)*1000));backoff=$((backoff*2));[ "$backoff" -le 900 ] || backoff=900
        fi
        send_pid=''
        v2_accept_diagnostic_offer || exit 1
      fi
      heartbeat=0;[ "$now_ms" -lt "$heartbeat_due" ] || heartbeat=1
      if [ "$transport_paused" = 0 ] && [ -z "$send_pid" ] && [ "$now_ms" -ge "$next_send" ] && v2_seal "$heartbeat";then
        if [ "$recover_requested" = 1 ];then
          recovery=1;(v2_recover_pending) & send_pid=$!
        else
          recovery=0;rm -f "$STATE/telemetry-attempted"
          (v2_register && : > "$STATE/telemetry-attempted" && v2_send telemetry "$STATE/pending" && v2_after_upload) & send_pid=$!
        fi
      fi
      if [ "$now_ms" -ge "$next_status" ];then
        v2_account_tails "$now_ms" || exit 1
        v2_state_budget || :;v2_status "$root";next_status=$((now_ms+10000))
      fi
      sleep 1
    done
}
[ "${NICX_AGENT_LIBRARY_ONLY:-0}" = 1 ] || v2_main "$@"
