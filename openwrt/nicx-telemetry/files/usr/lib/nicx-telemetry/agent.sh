#!/bin/sh
. "${NICX_LIB:-/usr/lib/nicx-telemetry}/common.sh"
. "${NICX_JSHN:-/usr/share/libubox/jshn.sh}"
. "$LIB/collectors.sh"

import_logs() {
    local chunk record severity priority target
    for chunk in "$STATE/logs/"*.ready;do
        [ -s "$chunk" ] || continue
        while IFS= read -r record;do
            if ! parse_json "$record";then add_drop 1;continue;fi
            json_get_var severity severity
            case "$severity" in
                0|1|2|3)priority=c;;
                4|5|6|7)priority=l;;
                *)add_drop 1;continue;;
            esac
            # This process is the sole sequence allocator and queue writer.
            # Use the payload sequence for its filename too, without copying
            # a separate logitem file or incrementing the sequence twice.
            if ! queue_admission_ready;then add_drop 1;continue;fi
            next_seq || { add_drop 1;continue; }
            target=$(printf '%s/queue/%010d.%s' "$STATE" "$seq" "$priority")
            json_add_int seq "$seq"
            if ! json_dump > "$target.new" || ! mv "$target.new" "$target";then
                rm -f "$target.new";add_drop 1;continue
            fi
            finish_queue_maintenance || :
        done < "$chunk"
        rm -f "$chunk"
    done
}
write_pending_tail() {
    printf '],"logs":[' && cat "$STATE/logs.part" &&
        printf '],"dropped_samples":%s' "$pending_drops" || return 1
    if [ "${inventory_sent:-0}" = 0 ] && [ -s "$STATE/inventory.json" ];then
        printf ',"inventory":' && cat "$STATE/inventory.json" || return 1
    fi
    if [ "$include_snapshot" = 1 ];then
        printf ',"diagnostics":' && cat "$STATE/snapshot" || return 1
    fi
    printf '}\n'
}
# The selection belongs to pending only after the immutable body is published.
# No new queue records reuse a sequence within a boot. Cleanup can be replayed.
recover_sealed_selection() {
    [ -s "$STATE/pending" ] && [ -f "$STATE/selected" ] || return 0
    while IFS= read -r selected_path;do
        case "$selected_path" in "$STATE/queue/"*) rm -f "$selected_path" || return 1;; *) return 1;; esac
    done < "$STATE/selected"
    rm -f "$STATE/selected" "$STATE/samples.part" "$STATE/logs.part"
}
# Acknowledgment journal records the absolute post-ack count before changing it.
# Only the main agent writes dropped. Recover before collection or another seal.
recover_ack() {
    [ -f "$STATE/ack.target" ] || return 0
    local target
    read -r target < "$STATE/ack.target" && number "$target" || return 1
    printf '%s\n' "$target" > "$STATE/dropped.new" && mv "$STATE/dropped.new" "$STATE/dropped" || return 1
    rm -f "$STATE/pending" "$STATE/pending.drops" "$STATE/snapshot.pending" "$STATE/transport-error" || return 1
    rm -f "$STATE/ack.target"
}
seal_batch() {
    recover_sealed_selection || return 1
    [ ! -s "$STATE/pending" ] || return 0
    if [ -s "$STATE/snapshot.pending" ];then
        mv "$STATE/snapshot.pending" "$STATE/snapshot" || return 1
    fi
    : > "$STATE/selected" && : > "$STATE/logs.part" && : > "$STATE/rejected.part" || return 1
    local first_sample='' cost limit=80000
    sample_count=0;log_count=0;body_size=2048
    include_snapshot=0
    if [ "${inventory_sent:-0}" = 0 ] && [ -s "$STATE/inventory.json" ];then
        cost=$(json_budget_bytes "$STATE/inventory.json") || return 1
        body_size=$((body_size+cost))
    fi
    if [ "$diagnostics_enabled" = 1 ] && [ "${remote_diagnostics_enabled:-0}" = 1 ] && [ -s "$STATE/snapshot" ];then
        include_snapshot=1
        cost=$(json_budget_bytes "$STATE/snapshot") || return 1
        body_size=$((body_size+cost))
    fi
    # Reserve the oldest sample before critical logs. Stage selected files in
    # one awk process rather than one size calculation and cat per record.
    set --
    for file in "$STATE/queue/"*.s;do
        [ -f "$file" ] || continue
        if [ ! -s "$file" ];then rm -f "$file" || return 1;add_drop 1;continue;fi
        first_sample=$file;set -- "$@" "$file";break
    done
    for priority in c s l;do
        for file in "$STATE/queue/"*."$priority";do
            [ -f "$file" ] && [ "$file" != "$first_sample" ] || continue
            if [ ! -s "$file" ];then rm -f "$file" || return 1;add_drop 1;continue;fi
            set -- "$@" "$file"
        done
    done
    # With no records, awk would otherwise read the agent's stdin.
    [ "$#" -gt 0 ] || [ "$include_snapshot" = 1 ] || return 1
    # Stage sample JSON directly into the eventual immutable body rather than
    # holding a duplicate samples.part file. All selected queue records remain
    # untouched until the final atomic rename has succeeded.
    clock_now;read -r batch_id < /proc/sys/kernel/random/uuid || return 1
    read -r pending_drops < "$STATE/dropped" || return 1
    if ! printf '{"schema_version":1,"device_id":"%s","boot_id":"%s","batch_id":"%s","clock_synced":%s,"sent_at":%s,"samples":[' "$device_id" "$boot_id" "$batch_id" "$clock_synced" "$observed_at" > "$STATE/pending.new";then
        rm -f "$STATE/pending.new";return 1
    fi
    local selection
    if [ "$#" -eq 0 ];then selection="0 0"
    elif ! selection=$(LC_ALL=C timeout 3 awk -v used="$body_size" -v limit="$limit" \
        -v sample_file="$STATE/pending.new" -v log_file="$STATE/logs.part" \
        -v selected_file="$STATE/selected" -v rejected_file="$STATE/rejected.part" -v record_limit=45000 -f "$LIB/batch-select.awk" "$@");then
        rm -f "$STATE/pending.new";return 1
    fi
    set -- $selection
    if [ "$#" -ne 2 ];then rm -f "$STATE/pending.new";return 1;fi
    sample_count=$1;log_count=$2
    local rejected_path rejected_count=0
    while IFS= read -r rejected_path;do
        case "$rejected_path" in "$STATE/queue/"*)rm -f "$rejected_path" || return 1;rejected_count=$((rejected_count+1));;*)return 1;;esac
    done < "$STATE/rejected.part"
    rm -f "$STATE/rejected.part" || return 1
    [ "$rejected_count" -eq 0 ] || add_drop "$rejected_count"
    read -r pending_drops < "$STATE/dropped" || return 1
    if [ $((sample_count+log_count)) -le 0 ] && [ "$include_snapshot" != 1 ];then rm -f "$STATE/pending.new";return 1;fi
    if ! write_pending_tail >> "$STATE/pending.new" ||
        ! printf '%s\n' "$pending_drops" > "$STATE/pending.drops";then
        rm -f "$STATE/pending.new" "$STATE/pending.drops"
        return 1
    fi
    if [ "$include_snapshot" = 1 ] && ! mv "$STATE/snapshot" "$STATE/snapshot.pending";then
        rm -f "$STATE/pending.new" "$STATE/pending.drops"
        return 1
    fi
    # Atomic immutable body: retries use the identical batch UUID, sent_at and content.
    if [ -d "$STATE/pending" ] || ! mv "$STATE/pending.new" "$STATE/pending";then
        rm -f "$STATE/pending.new" "$STATE/pending.drops"
        if [ "$include_snapshot" = 1 ];then mv "$STATE/snapshot.pending" "$STATE/snapshot";fi
        return 1
    fi
    sealed_inventory=0
    if [ "${inventory_sent:-0}" = 0 ] && [ -s "$STATE/inventory.json" ];then sealed_inventory=1;fi
    recover_sealed_selection
}
apply_remote_config() {
    # Server may adjust safe intervals and reduce/restore locally permitted logging. Local limits and privacy stay authoritative.
    # Local UCI intervals are ceilings on collection frequency (max local/remote seconds).
    parse_json "$(cat "$STATE/response")" || return
    json_select config >/dev/null 2>&1 || return
    for key in sample_interval upload_interval wifi_interval process_interval detail_interval;do
        json_get_var value "$key"
        number "$value" || continue
        case "$key" in
            sample_interval)[ "$value" -ge "${local_sample_interval:-$sample_interval}" ] && [ "$value" -le 300 ] && sample_interval=$value;;
            upload_interval)[ "$value" -ge "${local_upload_interval:-$upload_interval}" ] && [ "$value" -le 900 ] && upload_interval=$value;;
            wifi_interval)[ "$value" -ge "${local_wifi_interval:-$wifi_interval}" ] && [ "$value" -le 900 ] && wifi_interval=$value;;
            process_interval)[ "$value" -ge "${local_process_interval:-$process_interval}" ] && [ "$value" -le 1800 ] && process_interval=$value;;
            detail_interval)[ "$value" -ge "${local_detail_interval:-$detail_interval}" ] && [ "$value" -le 3600 ] && detail_interval=$value;;
        esac
    done
    json_get_var remote_logs logs_enabled
    case "$remote_logs" in
        0|false)if [ "$logs_enabled" = 1 ];then stop_logs;logs_enabled=0;purge_logs;fi;;
        1|true)if [ "$local_logs_enabled" = 1 ] && [ "$logs_enabled" = 0 ];then logs_enabled=1;start_logs;fi;;
    esac
    json_get_var remote_diag diagnostics_enabled
    case "$remote_diag" in 1|true)remote_diagnostics_enabled=1;;*)remote_diagnostics_enabled=0
        if [ -s "$STATE/snapshot" ];then
            snapshot_mark failed cloud_diagnostics_disabled "$(jsonfilter -i "$STATE/snapshot" -e '@.request_id' 2>/dev/null)"
            rm -f "$STATE/snapshot"
        fi;;esac
}
upload_transport() {
    # Runs in a child. Only the main loop mutates queues or drop counters.
    snapshot_mark uploading '' "$(pending_snapshot_id)"
    if ! make_curl_config "$STATE/auth";then
        echo '1 credentials' > "$STATE/upload.done.new"
        mv "$STATE/upload.done.new" "$STATE/upload.done";return 1
    fi
    trap '[ -z "$transport_pid" ] || kill "$transport_pid" 2>/dev/null; rm -f "$STATE/auth" "$STATE/pending.gz"; exit 1' INT TERM
    local body_bytes original_bytes compressed_bytes body_path="$STATE/pending" encoding=identity
    local transport_content_type=application/json
    body_bytes=$(wc -c < "$STATE/pending") || body_bytes=0
    original_bytes=$body_bytes
    # Negotiate only after an acknowledged upload in this agent session.
    # Never mutate the canonical pending body used for replay.
    if [ "${telemetry_gzip:-0}" = 1 ] && [ "$body_bytes" -ge 1024 ] &&
       command -v gzip >/dev/null 2>&1 &&
       timeout 3 gzip -c "$STATE/pending" > "$STATE/pending.gz" 2>/dev/null &&
       compressed_bytes=$(wc -c < "$STATE/pending.gz") &&
       [ "$compressed_bytes" -gt 0 ] && [ "$compressed_bytes" -le $((body_bytes*4/5)) ];then
        body_path="$STATE/pending.gz";body_bytes=$compressed_bytes
        encoding=gzip;transport_content_type=application/gzip
    fi
    https --request POST --data-binary "@$body_path" "$endpoint/api/v1/telemetry" > "$STATE/http.code" &
    transport_pid=$!
    wait "$transport_pid";result=$?
    read -r status < "$STATE/http.code"
    rm -f "$STATE/auth" "$STATE/http.code" "$STATE/pending.gz"
    printf '%s %s %s %s %s\n' "$result" "${status:-000}" "$body_bytes" "$encoding" "$original_bytes" > "$STATE/upload.done.new"
    mv "$STATE/upload.done.new" "$STATE/upload.done"
}
upload_failure() {
    last_error=$1;snapshot_mark retrying "$last_error" "$(pending_snapshot_id)"
}
finish_upload() {
    failed_uploads=$(( ${failed_uploads:-0} + 1 ))
    local body_bytes=0 encoding=identity supported_encoding original_bytes=0
    result=1;status=''
    [ ! -r "$STATE/upload.done" ] || read -r result status body_bytes encoding original_bytes < "$STATE/upload.done"
    number "$body_bytes" || body_bytes=0
    attempted_body_bytes=$((${attempted_body_bytes:-0}+body_bytes))
    rm -f "$STATE/upload.done"
    if [ "$result" -eq 0 ] && [ "$status" = 200 ];then
        parse_json "$(cat "$STATE/response")" 2>/dev/null || { upload_failure invalid_response;return 1; }
        json_get_var accepted accepted
        [ "$accepted" = 1 ] || [ "$accepted" = true ] || { upload_failure not_accepted;return 1; }
        acknowledged_snapshot=$(pending_snapshot_id)
        if [ -n "$acknowledged_snapshot" ];then
            json_get_var receipt_id diagnostics_request_id
            json_get_var receipt_accepted diagnostics_accepted
            json_get_var receipt_reason diagnostics_reason
            json_get_type receipt_type diagnostics_accepted
            if [ "$receipt_id" != "$acknowledged_snapshot" ] || [ "$receipt_type" != boolean ];then
                upload_failure diagnostic_receipt_unconfirmed;return 1
            fi
            case "$receipt_accepted" in
                1|true)snapshot_mark uploaded '' "$acknowledged_snapshot";;
                0|false)
                    case "$receipt_reason" in
                        storage_budget|diagnostic_storage_budget)receipt_reason=diagnostic_storage_budget;;
                        diagnostics_disabled|cloud_diagnostics_disabled);;
                        *)receipt_reason=diagnostic_storage_rejected;;
                    esac
                    snapshot_mark failed "$receipt_reason" "$acknowledged_snapshot";;
                *)upload_failure diagnostic_receipt_unconfirmed;return 1;;
            esac
        fi
        # Only suppress inventory after a locally sealed batch was acknowledged.
        # On restart an old pending batch may lack the current inventory.
        if [ "${sealed_inventory:-0}" = 1 ];then inventory_sent=1;fi
        sealed_inventory=0
        acknowledged_body_bytes=$((${acknowledged_body_bytes:-0}+body_bytes))
        if [ "$encoding" = gzip ] && number "$original_bytes" && [ "$original_bytes" -ge "$body_bytes" ];then
            acknowledged_body_bytes_saved=$((${acknowledged_body_bytes_saved:-0}+original_bytes-body_bytes))
        fi
        failed_uploads=$((failed_uploads-1));successful_uploads=$(( ${successful_uploads:-0} + 1 ))
        read -r acknowledged < "$STATE/pending.drops" && number "$acknowledged" || { upload_failure invalid_ack_state;return 1; }
        read -r current < "$STATE/dropped" && number "$current" || { upload_failure invalid_ack_state;return 1; }
        # A legacy interrupted acknowledgment may already have reduced the count.
        [ "$current" -ge "$acknowledged" ] || acknowledged=$current
        printf '%s\n' "$((current-acknowledged))" > "$STATE/ack.target.new" && mv "$STATE/ack.target.new" "$STATE/ack.target" || exit 1
        recover_ack || exit 1
        json_get_var supported_encoding telemetry_encoding
        telemetry_gzip=0;[ "$supported_encoding" != gzip ] || telemetry_gzip=1
        apply_remote_config;rm -f "$STATE/response"
        uptime_now;last_success=$uptime;last_error='';return 0
    fi
    # Compression rejection must not discard a valid pending batch.
    case "$encoding:$status" in gzip:400|gzip:413|gzip:415)
        telemetry_gzip=0
        rm -f "$STATE/response" "$STATE/transport-error"
        upload_failure compression_rejected
        return 1;;
    esac
    # Raw curl messages / response bodies are never sent to syslog or exposed in LuCI.
    case "$status" in
        400|413)
            snapshot_mark failed invalid_payload_discarded "$(pending_snapshot_id)"
            pending_count;add_drop "$pending_items"
            # Keep only a reason and count: retaining rejected bodies wastes the bounded buffer.
            printf '{"http_status":%s,"discarded_items":%s}\n' "$status" "$pending_items" > "$STATE/last-rejection.json"
            rm -f "$STATE/pending" "$STATE/pending.drops" "$STATE/snapshot.pending"
            last_error=invalid_payload_discarded;;
        credentials)last_error=credentials_unavailable;;401|403)last_error=authentication_rejected;;429)last_error=server_rate_limited;;*)last_error=upload_failed;;esac
    snapshot_mark retrying "$last_error" "$(pending_snapshot_id)"
    rm -f "$STATE/response" "$STATE/transport-error"
    return 1
}
pending_count() {
    pending_items=0;pending_log_items=0
    if [ -r "$STATE/pending" ] && parse_json_file "$STATE/pending";then
        if json_select samples 2>/dev/null;then json_get_keys item_keys;set -- $item_keys;pending_items=$#;json_select ..;fi
        if json_select logs 2>/dev/null;then json_get_keys item_keys;set -- $item_keys;pending_log_items=$#;json_select ..;fi
    fi
    pending_items=$((pending_items+pending_log_items));[ "$pending_items" -gt 0 ] || pending_items=1
}
purge_logs() {
    for log_file in "$STATE/queue/"*.c "$STATE/queue/"*.l;do
        [ -f "$log_file" ] || continue
        rm -f "$log_file";add_drop 1
    done
    rm -f "$STATE/logs/"*
    if [ -s "$STATE/pending" ];then
        pending_count
        if [ "$pending_log_items" -gt 0 ];then
            snapshot_mark failed privacy_policy_changed "$(pending_snapshot_id)"
            add_drop "$pending_items"
            rm -f "$STATE/pending" "$STATE/pending.drops" "$STATE/snapshot.pending"
        fi
    fi
}
upload_batch() { (upload_transport);finish_upload; }
upload_wait() {
    # The wire format admits at most 12 samples. Leave room for timing jitter,
    # even when the configured upload interval is longer than the queue capacity.
    local sample_budget
    scheduled_upload_interval=$upload_interval
    sample_budget=$((sample_interval * 10))
    [ "$scheduled_upload_interval" -le "$sample_budget" ] || scheduled_upload_interval=$sample_budget
}
backlog_upload_due() {
    [ -z "$upload_pid" ] && [ "${retry_delay:-0}" -eq 0 ] && [ ! -s "$STATE/pending" ] || return 1
    [ -n "$last_success" ] || return 1
    [ "$(($1 - ${last_success%%.*}))" -ge 16 ] || return 1
    local file count=0
    for file in "$STATE/queue/"*.s;do
        [ -f "$file" ] || continue
        count=$((count+1))
        [ "$count" -lt 10 ] || return 0
    done
    return 1
}
critical_upload_due() {
    [ -z "$upload_pid" ] && [ "${retry_delay:-0}" -eq 0 ] && [ ! -s "$STATE/pending" ] || return 1
    [ -n "$last_success" ] || return 1
    critical_found=0
    for critical_file in "$STATE/queue/"*.c;do
        [ -f "$critical_file" ] || continue
        critical_found=1;break
    done
    [ "$critical_found" -eq 1 ] || return 1
    awk -v now="$1" -v previous="$last_success" 'BEGIN {
        exit !(previous ~ /^[0-9]+([.][0-9]+)?$/ && now-previous>=15)
    }'
}
write_status() {
    local status_uptime status_rest
    read -r status_uptime status_rest < /proc/uptime
    json_init;json_add_string status_uptime_s "$status_uptime";json_add_boolean running 1;json_add_string version "$(agent_version)"
    json_add_string boot_id "$boot_id"
    json_add_int failed_uploads "${failed_uploads:-0}";json_add_int successful_uploads "${successful_uploads:-0}"
    set -- $(awk -v state="$STATE/parent-usage.previous" -f "$LIB/parent-usage.awk" "/proc/$$/stat" /proc/stat "/proc/$$/status" 2>/dev/null)
    case "$1" in ''|null)json_add_null parent_cpu_pct;;*)json_add_double parent_cpu_pct "$1";;esac
    case "$2" in ''|null)json_add_null parent_rss_kb;;*)json_add_int parent_rss_kb "$2";;esac
    case "$3" in ''|null)json_add_null parent_peak_rss_kb;;*)json_add_int parent_peak_rss_kb "$3";;esac
    json_add_string usage_scope 'agent parent only; CPU share of total machine; curl and collectors excluded'
    local agent_uptime agent_cpu agent_core agent_mem agent_memstate uptime rest agent_age
    if [ -s "$STATE/agent-usage" ] && read -r agent_uptime agent_cpu agent_core agent_mem agent_memstate < "$STATE/agent-usage";then
        uptime_now
        agent_age=$(awk -v now="$uptime" -v before="$agent_uptime" 'BEGIN{if(now>=before)printf "%.0f",now-before;else print "null"}')
        json_add_double service_usage_uptime_s "$agent_uptime"
        [ "$agent_age" = null ] || json_add_int service_usage_age_s "$agent_age"
        case "$agent_cpu" in null|'')json_add_null service_cpu_pct;;*)json_add_double service_cpu_pct "$agent_cpu";;esac
        case "$agent_mem" in null|'')json_add_null service_memory_bytes;;*)json_add_double service_memory_bytes "$agent_mem";;esac
        json_add_string service_memory_state "$agent_memstate"
    fi
    local measured_queue_bytes
    if measured_queue_bytes=$(queue_bytes);then json_add_int queue_bytes "$measured_queue_bytes";else json_add_null queue_bytes;fi
    json_add_int queue_limit_bytes "$queue_limit"
    json_add_boolean queue_maintenance_failed "${queue_maintenance_failed:-0}"
    local scope_queue scope_pending scope_logs scope_diag
    if [ -r "$STATE/scope-discard" ] && read -r scope_queue scope_pending scope_logs scope_diag < "$STATE/scope-discard" &&
       number "$scope_queue" && number "$scope_pending" && number "$scope_logs" && number "$scope_diag";then
        json_add_object scope_discard
        json_add_int queue_records "$scope_queue"
        json_add_int pending_batch "$scope_pending"
        json_add_int log_spool_files "$scope_logs"
        json_add_int diagnostic_state "$scope_diag"
        json_close_object
    fi
    read -r drops < "$STATE/dropped";json_add_int dropped_items "$drops"
    if [ -r "$STATE/log-dropped" ];then read -r log_dropped < "$STATE/log-dropped";json_add_int dropped_logs "$log_dropped";fi
    json_add_boolean pending "$([ -s "$STATE/pending" ] && echo 1 || echo 0)"
    json_add_string last_error "$last_error";json_add_string last_success_uptime_s "${last_success:-}"
    json_add_boolean clock_synced "$([ "$clock_synced" = true ] && echo 1 || echo 0)"
    json_add_boolean adaptive_sampling "${adaptive_active:-0}"
    json_add_string pressure_reason "${pressure_reason:-}"
    json_add_int effective_sample_interval "${effective_sample_interval:-$sample_interval}"
    json_add_boolean local_diagnostics_enabled "$([ "$diagnostics_enabled" = 1 ] && echo 1 || echo 0)"
    json_add_int local_sample_interval "${local_sample_interval:-$sample_interval}";json_add_int local_upload_interval "${local_upload_interval:-$upload_interval}"
    json_add_boolean cloud_diagnostics_enabled "${remote_diagnostics_enabled:-0}"
    json_add_int retry_s "$retry_delay";json_add_int sample_interval "$sample_interval";json_add_int upload_interval "$upload_interval";upload_wait;json_add_int effective_upload_interval "$scheduled_upload_interval"
    json_add_boolean logs_enabled "$logs_enabled";json_add_boolean privacy_addresses "$privacy_addresses"
    json_dump > "$STATE/status.base";attach_snapshot_status "$STATE/status.base" > "$STATE/status.new"
    mv "$STATE/status.new" "$STATE/status.json";rm -f "$STATE/status.base"
}
child_alive() {
    number "$1" || return 1
    [ -r "/proc/$1/stat" ] || return 1
    IFS= read -r proc_line < "/proc/$1/stat" || return 1
    proc_fields=${proc_line##*) };set -- $proc_fields
    [ "$2" = "$$" ] && [ "$1" != Z ] && [ "$1" != X ] && kill -0 "${proc_line%% *}" 2>/dev/null
}
terminate_roots() {
    child_roots="$*"
    # Freeze supervised roots before enumerating descendants, so stopped collectors cannot
    # spawn new writers while cleanup releases the lock to a replacement instance.
    owned_roots=''
    for child in $child_roots;do if child_alive "$child";then owned_roots="$owned_roots $child";kill -STOP "$child" 2>/dev/null;fi;done
    child_roots=$owned_roots
    tree=$(
        for stat_file in /proc/[0-9]*/stat;do
            { IFS= read -r stat_line < "$stat_file" && printf '%s\n' "$stat_line"; } 2>/dev/null
        done | awk -v roots="$child_roots" '
            {pid=$1;sub(/^.*\) /,"");parent[pid]=$2}
            END{n=split(roots,r," ");for(i=1;i<=n;i++)if(r[i]~/^[0-9]+$/)inside[r[i]]=1;
            for(pass=0;pass<16;pass++)for(k in parent)if(parent[k] in inside)inside[k]=1;
            for(k in inside)printf "%s ",k}'
    )
    [ -z "$child_roots$tree" ] || kill -KILL $child_roots $tree 2>/dev/null
    for child in $child_roots;do wait "$child" 2>/dev/null;done
}
cleanup() {
    terminate_children
    # An unsuccessful scope binding never owns the preceding scope's
    # diagnostics or transport state. Do not touch an active legacy publisher.
    if [ "${scope_bound:-0}" = 1 ];then
        snapshot_mark retrying telemetry_stopped "$(pending_snapshot_id)"
        rm -f "$STATE/logpipe" "$STATE/auth" "$STATE/pending.gz"
    fi
    rm -f "$STATE/lock/pid"
    rmdir "$STATE/lock" 2>/dev/null
}
terminate_children() {
    terminate_roots "$upload_pid" "$detail_pid" "$process_pid" "$wifi_pid" "$probe_pid" "$qdisc_pid" "$log_pid" "$logread_pid" "$tick_pid"
}
stop_logs() {
    terminate_roots "$log_pid" "$logread_pid" "$tick_pid"
    log_pid='';logread_pid='';tick_pid=''
    rm -f "$STATE/logpipe"
}
start_logs() {
    [ "$logs_enabled" = 1 ] || return
    rm -f "$STATE/logpipe" && mkfifo -m 600 "$STATE/logpipe" || { logs_enabled=0;return 1; }
    awk -v stream=1 -v spool="$STATE/logs" -v threshold="$log_severity" -v budget=100 \
        -v addresses="$privacy_addresses" -v dropfile="$STATE/log-dropped" -f "$LIB/logs.awk" < "$STATE/logpipe" &
    log_pid=$!
    TZ=UTC0 logread -f > "$STATE/logpipe" 2>/dev/null & logread_pid=$!
    (while sleep 5;do printf '__NICX_TICK__\n';done) > "$STATE/logpipe" & tick_pid=$!
}
# One private record per scheduled worker, no extra daemon or polling process.
# Exit failures are wrapper-level failures, not all unavailable submetrics.
observe_worker() (
    local name="$1" started finished runs=0 failures=0 old_start old_end old_rc rc
    case "$name" in detail|process|wifi|probe|qdisc);;*)return 2;;esac
    shift
    if [ -r "$STATE/worker-$name" ];then
        read -r runs failures old_start old_end old_rc < "$STATE/worker-$name"
    fi
    number "$runs" || runs=0;number "$failures" || failures=0
    uptime_now;started=$uptime
    "$@";rc=$?
    uptime_now;finished=$uptime
    [ "$rc" -eq 0 ] || failures=$((failures+1))
    printf '%s %s %s %s %s\n' "$((runs+1))" "$failures" "$started" "$finished" "$rc" > "$STATE/worker-$name.new" &&
        mv "$STATE/worker-$name.new" "$STATE/worker-$name"
    return "$rc"
)
worker_uptime_valid() {
    case "$1" in ''|*[!0-9.]*|.*|*.|*.*.*)return 1;;esac
    number "${1%%.*}"
}
collect_worker_health() (
    local name runs failures started finished rc pid launches due active unrecorded state
    uptime_now;local observed_seconds="${uptime%%.*}"
    json_init;json_add_object monitor_health;json_add_array workers
    for name in detail process wifi probe qdisc;do
        case "$name" in
            detail)pid=${detail_pid:-};launches=${detail_launches:-};due=${next_detail:-};;
            process)pid=${process_pid:-};launches=${process_launches:-};due=${next_process:-};;
            wifi)pid=${wifi_pid:-};launches=${wifi_launches:-};due=${next_wifi:-};;
            probe)pid=${probe_pid:-};launches=${probe_launches:-};due=${next_probe:-};;
            qdisc)pid=${qdisc_pid:-};launches=${qdisc_launches:-};due=${next_qdisc:-};;
        esac
        # Check liveness before reading the completion record. A run finishing
        # during this observation can only reduce the estimated missing count.
        active=0;state=unknown
        if child_alive "$pid";then active=1;state=running
        elif number "$due";then
            if [ "$due" -le "$observed_seconds" ];then state=due;else state=waiting;fi
        fi
        runs=;failures=;started=;finished=;rc=
        if [ -r "$STATE/worker-$name" ];then
            read -r runs failures started finished rc < "$STATE/worker-$name" || runs=
            if ! number "$runs" || ! number "$failures" || ! number "$rc" ||
               [ "$failures" -gt "$runs" ] || [ "$rc" -gt 255 ] ||
               ! worker_uptime_valid "$started" || ! worker_uptime_valid "$finished";then
                runs=;failures=;started=;finished=;rc=
            fi
        elif number "$launches";then
            runs=0;failures=0
        else
            # No scheduled state or completion observation available.
            continue
        fi
        json_add_object '';json_add_string name "$name";json_add_string state "$state"
        if number "$runs";then json_add_int completed "$runs";json_add_int exit_failures "$failures"
        else json_add_null completed;json_add_null exit_failures;fi
        if number "$rc";then json_add_int exit_code "$rc";json_add_double started_uptime_s "$started";json_add_double finished_uptime_s "$finished"
        else json_add_null exit_code;json_add_null started_uptime_s;json_add_null finished_uptime_s;fi
        if number "$due";then json_add_int next_due_uptime_s "$due";else json_add_null next_due_uptime_s;fi
        if number "$launches";then
            json_add_int launched "$launches"
            if number "$runs" && [ "$launches" -ge "$runs" ];then
                unrecorded=$((launches-runs-active))
                [ "$unrecorded" -ge 0 ] || unrecorded=0
                json_add_int unrecorded_runs "$unrecorded"
            else json_add_null unrecorded_runs;fi
        else json_add_null launched;json_add_null unrecorded_runs;fi
        json_close_object
    done
    json_close_array
    json_add_double attempted_body_bytes "${attempted_body_bytes:-0}"
    json_add_double acknowledged_body_bytes "${acknowledged_body_bytes:-0}"
    json_add_double acknowledged_body_bytes_saved "${acknowledged_body_bytes_saved:-0}"
    json_add_int successful_uploads "${successful_uploads:-0}"
    json_add_int failed_uploads "${failed_uploads:-0}"
    json_close_object;uptime_now;json_add_double monitor_health_uptime_s "$uptime"
    json_dump > "$STATE/monitor-health.new" &&
        mv "$STATE/monitor-health.new" "$STATE/monitor-health.json" && : > "$STATE/monitor-health.dirty"
)
# The queue, cached diagnostics and pending body belong to an endpoint/device
# pair. A legacy or incomplete marker cannot establish that ownership.
bind_state_scope() (
    local prior_endpoint='' prior_device='' discarded_queue=0 discarded_pending=0 discarded_logs=0 discarded_diag=0 file
    if [ -r "$STATE/scope" ];then
        { IFS= read -r prior_endpoint && IFS= read -r prior_device; } < "$STATE/scope" || prior_device=''
    fi
    if [ "$prior_endpoint" = "$endpoint" ] && [ "$prior_device" = "$device_id" ];then return 0;fi
    # Serialize against an in-progress local diagnostic request.
    snapshot_guard || return $?
    trap 'flock -u 7' EXIT
    # Local categories may overlap; never charge another identity's drops.
    for file in "$STATE/queue/"*.s "$STATE/queue/"*.c "$STATE/queue/"*.l;do
        [ ! -f "$file" ] || discarded_queue=$((discarded_queue+1))
    done
    [ ! -s "$STATE/pending" ] || discarded_pending=1
    for file in "$STATE/logs/"*;do
        [ ! -f "$file" ] || discarded_logs=$((discarded_logs+1))
    done
    if [ -s "$STATE/snapshot" ] || [ -s "$STATE/snapshot.pending" ] || [ -s "$STATE/snapshot-status.json" ];then discarded_diag=1;fi
    rm -f "$STATE/queue/"* "$STATE/logs/"* "$STATE/"*.json "$STATE/"*.dirty "$STATE/"*.consuming \
        "$STATE/"*.new "$STATE/"*.part "$STATE/pending" "$STATE/pending.drops" "$STATE/pending.gz" "$STATE/selected" \
        "$STATE/snapshot" "$STATE/snapshot.pending" "$STATE/snapshot-source."* "$STATE/response" \
        "$STATE/auth" "$STATE/transport-error" "$STATE/http.code" "$STATE/upload.done" \
        "$STATE/ack.target" "$STATE/log-dropped" "$STATE/device_id" "$STATE/package-dependencies.cache" "$STATE/packages.last" "$STATE/sqm-config.last" "$STATE/sqm-config.sent-at" || return 1
    # Preserve monotonic sequence across a same-boot endpoint change or switch
    # back to a previous identity; resetting it can collide with accepted rows.
    printf '0\n' > "$STATE/dropped" || return 1
    printf '%s %s %s %s\n' "$discarded_queue" "$discarded_pending" "$discarded_logs" "$discarded_diag" > "$STATE/scope-discard.new" &&
        mv "$STATE/scope-discard.new" "$STATE/scope-discard" || return 1
    printf '%s\n%s\n' "$endpoint" "$device_id" > "$STATE/scope.new" &&
        mv "$STATE/scope.new" "$STATE/scope"
)
wait_for_state_scope() {
    local attempt=0 rc
    while :;do
        if bind_state_scope;then return 0;else rc=$?;fi
        case "$rc" in 2|3);;*)return "$rc";;esac
        attempt=$((attempt+1))
        [ "$attempt" -lt 15 ] || return "$rc"
        sleep 1
    done
}
# A busy worker keeps its outstanding deadline. Schedule a new deadline
# only after actually launching a collection. The two expensive scans are
# mutually exclusive; when both are overdue, serve the older deadline first.
schedule_workers() {
    if ! child_alive "$detail_pid" && ! child_alive "$process_pid";then
        if [ "$now" -ge "$next_detail" ] &&
           { [ "$now" -lt "$next_process" ] || [ "$next_detail" -le "$next_process" ]; };then
            wait "$detail_pid" 2>/dev/null
            observe_worker detail collect_detail & detail_pid=$!;detail_launches=$((${detail_launches:-0}+1))
            set_cadence "$detail_interval" 3600;next_detail=$((now+scheduled_interval))
        elif [ "$now" -ge "$next_process" ];then
            wait "$process_pid" 2>/dev/null
            observe_worker process collect_processes & process_pid=$!;process_launches=$((${process_launches:-0}+1))
            set_cadence "$process_interval" 1800;next_process=$((now+scheduled_interval))
        fi
    fi
    if [ "$now" -ge "$next_wifi" ] && ! child_alive "$wifi_pid";then
        wait "$wifi_pid" 2>/dev/null
        observe_worker wifi collect_wifi & wifi_pid=$!;wifi_launches=$((${wifi_launches:-0}+1))
        set_cadence "$wifi_interval" 900;next_wifi=$((now+scheduled_interval))
    fi
    if [ "$now" -ge "$next_probe" ] && ! child_alive "$probe_pid";then
        wait "$probe_pid" 2>/dev/null
        observe_worker probe collect_connectivity & probe_pid=$!;probe_launches=$((${probe_launches:-0}+1))
        set_cadence 30 120;next_probe=$((now+scheduled_interval))
    fi
    if [ "$now" -ge "$next_qdisc" ] && ! child_alive "$qdisc_pid";then
        wait "$qdisc_pid" 2>/dev/null
        qdisc_interval=15
        [ ! -r "$STATE/qdisc.interval" ] || read -r qdisc_interval < "$STATE/qdisc.interval"
        case "$qdisc_interval" in 15|60);;*)qdisc_interval=15;;esac
        observe_worker qdisc collect_qdiscs & qdisc_pid=$!;qdisc_launches=$((${qdisc_launches:-0}+1))
        set_cadence "$qdisc_interval" 120;next_qdisc=$((now+scheduled_interval))
    fi
}

main() {
    init_state_dirs || exit 1
    # The kernel owns the lock even before the PID is published, and releases
    # it after the agent and any remaining children close their descriptors.
    # State-writing workers (including qdisc) intentionally inherit fd 9.
    # Releasing it earlier could let a replacement agent reset state while an
    # old worker is still publishing. Enrollment's service-control commands
    # are different: they must not inherit the enrollment owner's lock.
    exec 9>> "$STATE/agent.lock"
    flock -n 9 || exit 1
    agent_owner_alive "$STATE" && exit 1
    init_state || exit 1
    # Only the locked main process publishes queue records; discard interrupted copies.
    rm -f "$STATE/queue/"*.new "$STATE/queue-sizes" "$STATE/queue-evict" "$STATE/pending.gz" "$STATE/packages.last"
    mkdir -p "$STATE/lock" || exit 1
    scope_bound=0
    trap cleanup EXIT;trap 'exit 0' INT TERM
    echo $$ > "$STATE/lock/pid" || exit 1
    load_config
    [ "$enabled" = 1 ] && valid_endpoint "$endpoint" && valid_uuid "$device_id" || exit 1
    read -r boot_id < /proc/sys/kernel/random/boot_id
    rm -f "$STATE/cpu.previous" "$STATE/process-cpu.previous" "$STATE/process-cpu.previous.new" "$STATE/cpu-detail.previous" "$STATE/service-resources.previous" "$STATE/service-resources.previous.new" "$STATE/memory-activity.previous" "$STATE/memory-activity.previous.new" "$STATE/memory-activity.last" "$STATE/cake-tins.last" "$STATE/irq.previous" "$STATE/irq.previous.new" "$STATE/softnet.previous" "$STATE/softnet.previous.new" "$STATE/survey.previous" "$STATE/survey.previous.new" "$STATE/stations.previous" "$STATE/stations.previous.new" "$STATE/network.previous" "$STATE/network.previous.new" "$STATE/parent-usage.previous" "$STATE/agent-usage" "$STATE/agent-usage.new"
    if wait_for_state_scope;then :;else
        scope_result=$?
        case "$scope_result" in
            2)logger -t nicx-telemetry 'Legacy snapshot lock still present; wait for the publisher to finish or arrange an owner-approved reboot to clear abandoned volatile state.';;
            3)logger -t nicx-telemetry 'Snapshot publisher still busy; retry telemetry startup after it completes.';;
            *)logger -t nicx-telemetry 'Unable to bind runtime scope; check volatile state and available memory.';;
        esac
        exit 1
    fi
    scope_bound=1
    recover_sealed_selection && recover_ack || exit 1
    # Recovery must use the same lock as a local snapshot publisher.
    (
        if snapshot_guard;then
            if [ ! -s "$STATE/snapshot" ] && [ -z "$(pending_snapshot_id)" ];then
                snapshot_mark failed snapshot_interrupted "$(jsonfilter -i "$STATE/snapshot-status.json" -e '@.request_id' 2>/dev/null)"
            fi
            flock -u 7
        fi
    )
    # Recover a seal interrupted before its immutable body was committed.
    if [ -s "$STATE/snapshot.pending" ] && [ ! -s "$STATE/pending" ];then mv "$STATE/snapshot.pending" "$STATE/snapshot";fi
    if [ "$diagnostics_enabled" != 1 ];then
        if [ -s "$STATE/snapshot" ];then
            snapshot_mark failed diagnostics_disabled "$(jsonfilter -i "$STATE/snapshot" -e '@.request_id' 2>/dev/null)";rm -f "$STATE/snapshot"
        fi
        pending_diag_id=$(pending_snapshot_id)
        if [ -n "$pending_diag_id" ];then
            snapshot_mark failed diagnostics_disabled "$pending_diag_id";pending_count;add_drop "$pending_items"
            rm -f "$STATE/pending" "$STATE/pending.drops" "$STATE/snapshot.pending"
        fi
    fi
    remote_diagnostics_enabled=0
    prior_privacy=0;[ ! -r "$STATE/privacy_addresses" ] || read -r prior_privacy < "$STATE/privacy_addresses"
    if [ "$logs_enabled" = 0 ] || { [ "$prior_privacy" = 1 ] && [ "$privacy_addresses" = 0 ]; };then purge_logs;fi
    printf '%s\n' "$privacy_addresses" > "$STATE/privacy_addresses"
    # Worker summaries describe this agent session only.
    rm -f "$STATE"/worker-* "$STATE/monitor-health.json" "$STATE/monitor-health.dirty"
    finish_queue_maintenance || :
    attempted_body_bytes=0;acknowledged_body_bytes=0;acknowledged_body_bytes_saved=0;telemetry_gzip=0
    detail_launches=0;process_launches=0;wifi_launches=0;probe_launches=0;qdisc_launches=0
    collect_inventory
    observe_worker detail collect_detail & detail_pid=$!;detail_launches=$((${detail_launches:-0}+1))
    process_pid=;wifi_pid=;probe_pid=;qdisc_pid=
    start_logs
    uptime_now;now=${uptime%%.*}
    next_sample=0;next_wifi=$((now+5));next_process=$((now+2));next_detail=$((now+detail_interval));next_probe=$((now+8));next_qdisc=0;next_upload=0;next_status=0;next_health=0;retry_delay=0
    backoff=5;last_error='';last_success=''
    while :;do
        uptime_now;now=${uptime%%.*}
        schedule_workers
        if [ "$now" -ge "$next_health" ];then
            collect_worker_health
            set_cadence 60 240;next_health=$((now+scheduled_interval))
        fi
        [ "$now" -lt "$next_sample" ] || { collect_sample;next_sample=$((now+effective_sample_interval)); }
        import_logs
        if [ -n "$upload_pid" ] && ! child_alive "$upload_pid";then
            wait "$upload_pid" 2>/dev/null;upload_pid=''
            if finish_upload;then backoff=5;retry_delay=0;upload_wait;next_upload=$((now+scheduled_upload_interval))
            else
                read -r random_uuid < /proc/sys/kernel/random/uuid;random=${random_uuid%%-*};random=$((0x$random))
                retry_delay=$((backoff+random%(backoff/4+1)));next_upload=$((now+retry_delay))
                backoff=$((backoff*2));[ "$backoff" -le 900 ] || backoff=900
            fi
        fi
        if [ -z "$upload_pid" ] && { [ "$now" -ge "$next_upload" ] || critical_upload_due "$now" || { [ $((now % 5)) -eq 0 ] && backlog_upload_due "$now"; }; } && seal_batch;then
            rm -f "$STATE/upload.done"
            (upload_transport) & upload_pid=$!
        fi
        if [ "$now" -ge "$next_status" ];then write_status;next_status=$((now+10));fi
        sleep 1
    done
}
[ "${NICX_AGENT_LIBRARY_ONLY:-0}" = 1 ] || main "$@"
