#!/bin/sh
# Cache slow collectors separately. Every external diagnostic has a timeout and size bound.
agent_version() {
    local version
    if [ -r "$LIB/version" ] && IFS= read -r version < "$LIB/version";then
        case "$version" in ''|*[!a-zA-Z0-9_.+~-]*)printf 'unknown';;*)printf '%s' "$version";;esac
    else printf 'unknown';fi
}
collect_network() {
    local logical device index link changes rx tx status rc seen_devices="" discovery_failed=0
    : > "$STATE/network.input" || return 1
    set --
    for logical in wan usbwan lan;do
        # Retain the ubus exit status instead of treating a failed pipe as
        # an absent interface. A missing ubus object returns status 4.
        if status=$(set -o pipefail; timeout -k 1 2 ubus call "network.interface.$logical" status 2>/dev/null | head -c 8193);then
            if [ "${#status}" -le 8192 ] &&
               device=$(printf '%s' "$status" | jsonfilter -e '@.l3_device' 2>/dev/null);then
                case "$device" in ''|.|..|*[!a-zA-Z0-9_.:-]*)device='';;esac
                if [ -n "$device" ] && [ "${#device}" -le 15 ];then
                    set -- "$@" "$logical" "$device";continue
                fi
            fi
            # A successful down-interface reply is not a discovery failure.
            if [ "${#status}" -le 8192 ] &&
               [ "$(printf '%s' "$status" | jsonfilter -e '@.up' 2>/dev/null)" = false ];then continue;fi
        else
            rc=$?
            [ "$rc" != 4 ] || continue
        fi
        [ "$logical" = lan ] || discovery_failed=1
    done
    uptime_now
    while [ "$#" -gt 0 ];do
        logical=$1;device=$2;shift 2
        [ -r "/sys/class/net/$device/ifindex" ] || { [ "$logical" = lan ] || discovery_failed=1;continue; }
        read -r index < "/sys/class/net/$device/ifindex" || { [ "$logical" = lan ] || discovery_failed=1;continue; }
        link=unknown;changes=unknown
        [ ! -r "/sys/class/net/$device/iflink" ] || read -r link < "/sys/class/net/$device/iflink"
        [ ! -r "/sys/class/net/$device/carrier_changes" ] || read -r changes < "/sys/class/net/$device/carrier_changes"
        index="$index:$link:$changes"
        read -r rx < "/sys/class/net/$device/statistics/rx_bytes" || { [ "$logical" = lan ] || discovery_failed=1;continue; }
        read -r tx < "/sys/class/net/$device/statistics/tx_bytes" || { [ "$logical" = lan ] || discovery_failed=1;continue; }
        case "$rx" in ''|*[!0-9]*)[ "$logical" = lan ] || discovery_failed=1;continue;;esac
        case "$tx" in ''|*[!0-9]*)[ "$logical" = lan ] || discovery_failed=1;continue;;esac
        # Avoid double counting an accidental shared WAN/USB device.
        case " $seen_devices " in *" $device "*)continue;;esac
        seen_devices="$seen_devices $device"
        printf '%s %s %s %s %s %s\n' "$device" "$logical" "$index" "$uptime" "$rx" "$tx" >> "$STATE/network.input"
    done
    # RPC snapshots may read this cache while the next sample refreshes it.
    if awk -v v2="${network_v2:-0}" -v discovery_failed="$discovery_failed" -v state="$STATE/network.previous" -f "$LIB/network.awk" "$STATE/network.input" > "$STATE/network.new" &&
       mv "$STATE/network.previous.new" "$STATE/network.previous" &&
       mv "$STATE/network.new" "$STATE/network.json";then
        return 0
    fi
    # Never publish the preceding sample's deltas at a new timestamp.
    rm -f "$STATE/network.previous" "$STATE/network.previous.new"
    printf '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}\n' > "$STATE/network.new" &&
        mv "$STATE/network.new" "$STATE/network.json"
}
collect_service_roots() (
    # procd output contains command arguments: keep it local, private and bounded.
    # Only validated service names, PIDs and package ownership leave this collector.
    : > "$STATE/service-roots"
    if ! (ulimit -f 128; timeout -k 1 3 ubus call service list '{}') > "$STATE/service-roots.raw" 2>/dev/null;then
        rm -f "$STATE/service-roots.raw";exit 0
    fi
    trap 'rm -f "$STATE/service-roots.raw"' EXIT
    parse_json_file "$STATE/service-roots.raw" || exit 0
    json_get_keys services
    count=0
    for service in $services;do
        case "$service" in ''|*[!a-zA-Z0-9_.:+@-]*)continue;;esac
        [ "${#service}" -le 80 ] || continue
        count=$((count+1));[ "$count" -le 96 ] || break
        json_select "$service" || continue
        if json_select instances 2>/dev/null;then
            json_get_keys instances
            for instance in $instances;do
                json_select "$instance" || continue
                json_get_var pid pid
                if number "$pid" && [ "$pid" -gt 1 ];then printf '%s %s -\n' "$pid" "$service" >> "$STATE/service-roots";fi
                json_select ..
            done
            json_select ..
        fi
        json_select ..
    done
    # One APK database traversal for all known service init scripts, not per PID.
    if command -v apk >/dev/null && [ -s "$STATE/service-roots" ];then
        set --
        for service in $(awk '{print $2}' "$STATE/service-roots" | sort -u);do
            [ ! -f "/etc/init.d/$service" ] || set -- "$@" "/etc/init.d/$service"
        done
        if [ "$#" -gt 0 ];then
            timeout -k 1 3 apk info -W "$@" 2>/dev/null | head -c 16384 > "$STATE/service-owners"
            awk 'FILENAME==ARGV[1] {if($2=="is"&&$3=="owned"&&$4=="by"&&$5~/^[A-Za-z0-9_.:+@~-]+$/){name=$1;sub(/^.*\//,"",name);pkg[name]=$5}next} {if($2 in pkg)$3=pkg[$2];print}' "$STATE/service-owners" "$STATE/service-roots" > "$STATE/service-roots.new"
            mv "$STATE/service-roots.new" "$STATE/service-roots";rm -f "$STATE/service-owners"
        fi
    fi
)
collect_native_services() (
    local proc="${1:-/proc}" root="${2:-/sys/fs/cgroup}" fragment
    : > "$STATE/agent-usage.new"
    if [ -r "$root/cgroup.controllers" ] &&
       timeout -k 1 4 awk -v proc="$proc" -v root="$root" -v self_pid="$$" -v self_file="$STATE/agent-usage.new" -v state="$STATE/service-resources.previous" -f "$LIB/service-resources.awk" "$STATE/service-roots" > "$STATE/service-resources.raw" 2>/dev/null &&
       [ -s "$STATE/service-resources.raw" ] && [ "$(wc -c < "$STATE/service-resources.raw")" -le 11000 ];then
        mv "$STATE/service-resources.previous.new" "$STATE/service-resources.previous"
        read -r fragment < "$STATE/service-resources.raw"
        uptime_now
        printf '%s,"service_resources_uptime_s":%s}\n' "${fragment%\}}" "$uptime" > "$STATE/service-resources.new"
    else
        rm -f "$STATE/service-resources.previous" "$STATE/service-resources.previous.new"
        : > "$STATE/agent-usage.new"
        uptime_now
        printf '{"service_resources":{"scope":"procd_parent","rows":[],"agent_membership_verified":false,"reason":"unavailable_or_timeout"},"service_resources_uptime_s":%s}\n' "$uptime" > "$STATE/service-resources.new"
    fi
    mv "$STATE/agent-usage.new" "$STATE/agent-usage"
    mv "$STATE/service-resources.new" "$STATE/service-resources.json";: > "$STATE/service-resources.dirty"
    rm -f "$STATE/service-resources.raw"
)
# Fresh APK ownership is still resolved by collect_service_roots.
# Cache only the derived dependency graph for larger installed databases.
# A content digest, not file timestamps, identifies the source.
collect_package_dependencies() (
    local db="${1:-/lib/apk/db/installed}" size digest after owners cached_digest cached_owners fragment
    local cache="$STATE/package-dependencies.cache"
    : > "$STATE/packages.new" || exit 1
    if [ -r "$db" ] && [ -s "$STATE/service-roots" ];then
        size=$(wc -c < "$db") || size=4194305
        if number "$size" && [ "$size" -le 4194304 ];then
            digest=''
            # Small databases are cheaper to parse directly.
            if [ "$size" -ge 131072 ];then
                digest=$(timeout -k 1 3 sha256sum "$db" 2>/dev/null) || digest=''
                digest=${digest%% *}
                [ "${#digest}" -eq 64 ] || digest=''
                case "$digest" in *[!0-9a-f]*)digest='';;esac
                owners=$(set -o pipefail; LC_ALL=C awk '$3!="-" {print $3}' "$STATE/service-roots" | LC_ALL=C sort -u | tr '\n' ' ') || digest=''
            fi
            if [ -n "$digest" ] && [ -s "$cache" ] &&
               { IFS= read -r cached_digest && IFS= read -r cached_owners && IFS= read -r fragment; } < "$cache" &&
               [ "v2:$digest" = "$cached_digest" ] && [ "$owners" = "$cached_owners" ] && [ -n "$fragment" ];then
                printf '%s\n' "$fragment" > "$STATE/packages.new" || exit 1
            elif timeout -k 1 3 awk -f "$LIB/package-dependencies.awk" "$db" "$STATE/service-roots" > "$STATE/packages.new" 2>/dev/null &&
                 [ -s "$STATE/packages.new" ] && [ "$(wc -c < "$STATE/packages.new")" -le 11000 ];then
                [ ! -e "$cache" ] || rm -f "$cache"
                if [ -n "$digest" ];then
                    after=$(timeout -k 1 3 sha256sum "$db" 2>/dev/null) || after=''
                    if [ "${after%% *}" = "$digest" ];then
                        IFS= read -r fragment < "$STATE/packages.new"
                        if printf '%s\n%s\n%s\n' "v2:$digest" "$owners" "$fragment" > "$cache.new";then
                            mv "$cache.new" "$cache"
                        fi
                    else
                        # The source changed during parsing; don't publish mixed metadata.
                        rm -f "$STATE/packages.new"
                    fi
                fi
            else
                rm -f "$STATE/packages.new" "$cache"
            fi
        else
            rm -f "$cache"
        fi
    else
        rm -f "$cache"
    fi
    if [ ! -s "$STATE/packages.new" ];then
        printf '{"package_dependencies":[],"package_dependency_omitted":null}\n' > "$STATE/packages.new" || exit 1
    fi
    [ ! -e "$cache.new" ] || rm -f "$cache.new"
    # The package graph is structural metadata, not a sampled counter.
    # Keep detecting changes on every scan; avoid repeating identical graphs.
    # Retain dirty state on a skipped publication and periodically re-emit to
    # recover from lost samples and keep bounded historical lookback useful.
    local last='' graph_stamp
    uptime_now;graph_stamp=${uptime%%.*}
    [ ! -r "$STATE/packages.last" ] || read -r last < "$STATE/packages.last"
    if number "$graph_stamp" && number "$last" && [ "$graph_stamp" -ge "$last" ] &&
       [ $((graph_stamp-last)) -lt 300 ] && cmp -s "$STATE/packages.new" "$STATE/packages.json";then
        rm -f "$STATE/packages.new"
        exit 0
    fi
    if mv "$STATE/packages.new" "$STATE/packages.json" && : > "$STATE/packages.dirty";then
        printf '%s\n' "$graph_stamp" > "$STATE/packages.last"
    fi
)

# One bounded reader, no pipeline or unbounded list of rates.
collect_process_cpu() {
    local proc="${1:-/proc}" previous="$STATE/process-cpu.previous"
    [ ! -e "$previous.new" ] || rm -f "$previous.new"
    if LC_ALL=C timeout -k 1 3 awk -v direct=1 -v state="$previous" -v coverage_file="${process_cpu_coverage_file:-}" -f "$LIB/process-cpu.awk" "$proc/stat" "$proc/"[0-9]*/stat > "$STATE/process-cpu.input" 2>/dev/null &&
       [ -s "$previous.new" ] && mv "$previous.new" "$previous";then
        return 0
    fi
    # A timeout can leave a partial baseline. Reset rather than calculating a
    # misleading interval from it (or publishing incomplete task rankings).
    rm -f "$previous" "$previous.new"
    : > "$STATE/process-cpu.input"
}

collect_processes() {
    local cpu pid name fragment read_pss=1
    # Avoid expensive smaps walks under memory or CPU pressure; RSS still collected.
    [ "${adaptive_active:-0}" != 1 ] || read_pss=0
    collect_service_roots
    collect_native_services
    collect_package_dependencies
    if ! timeout -k 1 6 awk -v read_pss="$read_pss" -v max_bytes=10500 -f "$LIB/process-memory.awk" "$STATE/service-roots" /proc/[0-9]*/status > "$STATE/process-memory.json" 2>/dev/null &&
       ! timeout -k 1 2 awk -v read_pss=0 -v max_bytes=10500 -f "$LIB/process-memory.awk" "$STATE/service-roots" /proc/[0-9]*/status > "$STATE/process-memory.json" 2>/dev/null;then
        printf '{"process_accounting":{"reason":"scan timed out or unavailable"},"process_groups":[],"processes":[]}\n' > "$STATE/process-memory.json"
    fi
    if [ "$1" = memory_only ];then
        uptime_now
        read -r fragment < "$STATE/process-memory.json"
        printf '%s,"processes_uptime_s":%s}\n' "${fragment%\}}" "$uptime" > "$STATE/process.new"
        mv "$STATE/process.new" "$STATE/process.json";: > "$STATE/process.dirty"
        rm -f "$STATE/service-roots" "$STATE/process-memory.json"
        return
    fi
    collect_process_cpu
    json_init;json_add_array processes_cpu
    while read -r cpu pid name; do
        json_add_object '';json_add_string name "$name";json_add_int pid "$pid";json_add_double cpu_pct "$cpu";json_close_object
    done < "$STATE/process-cpu.input"
    json_close_array;uptime_now;json_add_double processes_uptime_s "$uptime"
    json_dump > "$STATE/process.cpu"
    read -r fragment < "$STATE/process-memory.json"
    printf '%s,' "${fragment%\}}" > "$STATE/process.new"
    read -r fragment < "$STATE/process.cpu"
    printf '%s\n' "${fragment#\{}" >> "$STATE/process.new"
    mv "$STATE/process.new" "$STATE/process.json";: > "$STATE/process.dirty"
    rm -f "$STATE/service-roots" "$STATE/process-memory.json" "$STATE/process.cpu"
}
detect_policy_services() {
    firewall_active=unknown;firewall_check=nft_unavailable
    if command -v nft >/dev/null;then
        # firewall4 applies rules then exits; daemon process existence is not its health.
        # Discard the ruleset entirely; bound only the diagnostic error and runtime.
        (ulimit -f 4;LC_ALL=C timeout -k 1 2 nft list table inet fw4 >/dev/null 2> "$STATE/firewall.error")
        nft_result=$?
        if [ "$nft_result" -eq 0 ];then firewall_active=1;firewall_check=nft_table_present
        else
            firewall_check=nft_query_unknown
            case "$nft_result" in
                1|2)if head -c 1024 "$STATE/firewall.error" | awk 'index($0,"No such file or directory"){missing=1}END{exit !missing}';then
                    firewall_active=0;firewall_check=nft_table_absent
                fi;;
            esac
        fi
        rm -f "$STATE/firewall.error"
    fi
    # Verified AdBlock Fast procd data API. No configuration, domain, error-message
    # or resolver data is retained. An absent/unrecognized API never means down.
    adblock_status=$(timeout -k 1 2 ubus call service list '{"name":"adblock-fast"}' 2>/dev/null | head -c 8192 | jsonfilter -e '@["adblock-fast"].data.status' 2>/dev/null)
    adblock_active=unknown;adblock_check=procd_status_unavailable
    case "$adblock_status" in
        statusSuccess)adblock_active=1;adblock_check=procd_status_success;;
        statusStopped)adblock_active=0;adblock_check=procd_status_stopped;;
        statusFail)adblock_active=0;adblock_check=procd_status_failed;;
        statusStarting|statusRestarting|statusForceReloading|statusDownloading|statusProcessing|statusTriggerBootWait|statusTriggerStartWait)adblock_check=procd_status_transition;;
    esac
    unset adblock_status
}
procd_service_status() {
    local service="$1" status running
    if ! (ulimit -f 16;timeout -k 1 2 ubus call service list "{\"name\":\"$service\"}") > "$STATE/service-status" 2>/dev/null;then
        rm -f "$STATE/service-status"
        return 1
    fi
    status=$(cat "$STATE/service-status");rm -f "$STATE/service-status"
    [ "${#status}" -le 8192 ] || return 1
    if printf '%s' "$status" | awk '{gsub(/[[:space:]]/,"");out=out $0} END{exit out!="{}"}';then
        printf 'false\n'
        return
    fi
    running=$(printf '%s' "$status" | jsonfilter -e "@['$service'].instances[*].running" 2>/dev/null) || return 1
    printf '%s\n' "$running" | awk '
        $0=="true"{running=1}
        $0=="false"{stopped=1}
        END{if(running)print "true";else if(stopped)print "false";else exit 1}
    '
}
. "$LIB/system-detail.sh"
. "$LIB/routing-status.sh"

# Read-only, limited to observed network IRQs and network interface queue masks.
# No affinity setting, debugfs mount, or offload changes.
collect_steering() (
    local proc="${1:-/proc}" sys="${2:-/sys}" irq value field path iface queue count=0 scanned=0 limit=48
    json_init;json_add_object steering
    json_add_array irqs
    # IRQ numbers come from the allowlisted parsed hardware report.
    for irq in $(awk -F '[:,]' '{for(i=1;i<NF;i++)if($i~/"irq"$/ && $(i+1)~/^[0-9]+$/)print $(i+1)}' "$STATE/irq.json");do
        number "$irq" || continue
        json_add_object '';json_add_int irq "$irq"
        for field in smp_affinity_list effective_affinity_list;do
            value=
            [ -r "$proc/irq/$irq/$field" ] && read -r value < "$proc/irq/$irq/$field"
            case "$value" in ''|*[!0-9,-]*)continue;;esac
            [ "${#value}" -le 128 ] && json_add_string "$field" "$value"
        done
        json_close_object
    done
    json_close_array
    json_add_array queues
    for path in "$sys"/class/net/*/queues/rx-*/rps_cpus "$sys"/class/net/*/queues/tx-*/xps_cpus;do
        [ -r "$path" ] || continue
        scanned=$((scanned+1))
        [ "$count" -lt "$limit" ] || continue
        field=${path##*/};queue=${path%/*};queue=${queue##*/};iface=${path%/queues/*};iface=${iface##*/}
        case "$iface:$queue" in *[!a-zA-Z0-9_.:-]*)continue;;esac
        [ "${#iface}" -le 15 ] && [ "${#queue}" -le 16 ] || continue
        read -r value < "$path" || continue
        case "$value" in ''|*[!0-9a-fA-F,]*)continue;;esac
        [ "${#value}" -le 128 ] || continue
        count=$((count+1))
        json_add_object '';json_add_string interface "$iface";json_add_string queue "$queue"
        json_add_string "$field" "$value";json_close_object
    done
    json_close_array;json_add_int queue_files_seen "$scanned";json_add_int queue_files_reported "$count"
    json_close_object;uptime_now;json_add_double steering_uptime_s "$uptime"
    json_dump
)
# Standard netdev error counters, not driver-specific CRC or acceleration metrics.
collect_link_errors() (
    local proc="${1:-/proc}" sys="${2:-/sys}" status=query_failed total name re rd rf te td tf col tc kind carrier speed duplex
    json_init;json_add_object link_errors
    if [ -r "$proc/net/dev" ] && timeout -k 1 2 awk -f "$LIB/link-errors.awk" "$proc/net/dev" > "$STATE/link-errors.input";then
        status=observed
        total=$(wc -l < "$STATE/link-errors.input");json_add_int total_interfaces "$total"
        json_add_array rows
        head -n 12 "$STATE/link-errors.input" > "$STATE/link-errors.selected"
        while read -r name re rd rf te td tf col tc;do
            json_add_object '';json_add_string interface "$name"
            json_add_string rx_errors "$re";json_add_string rx_dropped "$rd";json_add_string rx_fifo "$rf"
            json_add_string tx_errors "$te";json_add_string tx_dropped "$td";json_add_string tx_fifo "$tf"
            json_add_string collisions "$col";json_add_string tx_carrier_errors "$tc"
            kind=;carrier=;speed=;duplex=
            [ ! -r "$sys/class/net/$name/type" ] || read -r kind < "$sys/class/net/$name/type"
            if [ "$kind" = 1 ] && [ -e "$sys/class/net/$name/device" ] && [ ! -e "$sys/class/net/$name/phy80211" ] && [ ! -d "$sys/class/net/$name/wireless" ];then
                json_add_boolean device_backed_ethernet 1
                [ ! -r "$sys/class/net/$name/carrier" ] || read -r carrier < "$sys/class/net/$name/carrier" 2>/dev/null
                case "$carrier" in 0|1)json_add_boolean carrier "$carrier";;esac
                if [ "$carrier" = 1 ];then
                    [ ! -r "$sys/class/net/$name/speed" ] || read -r speed < "$sys/class/net/$name/speed" 2>/dev/null
                    number "$speed" && [ "$speed" -gt 0 ] && json_add_int speed_mbps "$speed"
                    [ ! -r "$sys/class/net/$name/duplex" ] || read -r duplex < "$sys/class/net/$name/duplex" 2>/dev/null
                    case "$duplex" in full|half)json_add_string duplex "$duplex";;esac
                fi
            fi
            json_close_object
        done < "$STATE/link-errors.selected"
        json_close_array
    fi
    rm -f "$STATE/link-errors.input" "$STATE/link-errors.selected"
    json_add_string status "$status";json_close_object;uptime_now;json_add_double link_errors_uptime_s "$uptime"
    json_dump > "$STATE/link-errors.new" && mv "$STATE/link-errors.new" "$STATE/link-errors.json" && : > "$STATE/link-errors.dirty"
)
collect_hardware_detail() {
    local fragment irq_time conntrack
    uptime_now;irq_time=$uptime
    : > "$STATE/irq.previous.new"
    if [ -r /proc/interrupts ] && timeout -k 1 2 awk -v state="$STATE/irq.previous" -v now="$irq_time" -f "$LIB/irq-detail.awk" /proc/interrupts > "$STATE/irq.json";then
        [ ! -f "$STATE/irq.previous.new" ] || mv "$STATE/irq.previous.new" "$STATE/irq.previous"
    else rm -f "$STATE/irq.previous" "$STATE/irq.previous.new";printf '{"irq_rows":[]}\n' > "$STATE/irq.json";fi
    conntrack=null
    if [ -r /proc/net/stat/nf_conntrack ];then
        conntrack=$(timeout -k 1 2 awk -f "$LIB/conntrack.awk" /proc/net/stat/nf_conntrack) || conntrack=null
        [ -n "$conntrack" ] || conntrack=null
    fi
    read -r fragment < "$STATE/irq.json";uptime_now
    printf '{"hardware":%s,"conntrack_events":%s,"hardware_uptime_s":%s}\n' "$fragment" "$conntrack" "$uptime" > "$STATE/hardware.new"
    mv "$STATE/hardware.new" "$STATE/hardware.json";: > "$STATE/hardware.dirty"
    if collect_steering > "$STATE/steering.new" && [ -s "$STATE/steering.new" ] && [ "$(wc -c < "$STATE/steering.new")" -le 8000 ];then
        mv "$STATE/steering.new" "$STATE/steering.json";: > "$STATE/steering.dirty"
    else
        uptime_now
        printf '{"steering":{"reason":"unavailable_or_oversize","irqs":[],"queues":[]},"steering_uptime_s":%s}\n' "$uptime" > "$STATE/steering.new"
        mv "$STATE/steering.new" "$STATE/steering.json";: > "$STATE/steering.dirty"
    fi
}
# The text representation may round backlog bytes. Read structured counters
# only when needed and use them only for the same identifiable queue reading.
collect_exact_qdisc_backlogs() (
    local tc_path="$1" keys key kind dev handle root parent bytes packets backlog qlen attachment field field_type scanned=0 valid
    (ulimit -f 64;LC_ALL=C timeout 3 "$tc_path" -j -s qdisc show) > "$STATE/qdisc.structured" 2>/dev/null || exit 1
    [ "$(wc -c < "$STATE/qdisc.structured")" -le 65536 ] || exit 1
    { printf '{"queues":';cat "$STATE/qdisc.structured";printf '}\n'; } > "$STATE/qdisc.wrapped" || exit 1
    parse_json_file "$STATE/qdisc.wrapped" || exit 1
    json_select queues || exit 1
    json_get_keys keys
    for key in $keys;do
        scanned=$((scanned+1));[ "$scanned" -le 256 ] || break
        json_select "$key" || continue
        json_get_vars kind dev handle root parent bytes packets backlog qlen
        valid=1
        for field in bytes packets backlog qlen;do
            json_get_type field_type "$field"
            [ "$field_type" = int ] || valid=0
        done
        json_select ..
        [ "$valid" = 1 ] || continue
        case "$kind" in cake|fq_codel);;*)continue;;esac
        case "$dev" in ''|*[!a-zA-Z0-9_.:-]*)continue;;esac
        case "$handle" in ''|*[!0-9a-fA-F:]*)continue;;esac
        if [ "$root" = 1 ];then attachment=root;elif [ -n "$parent" ];then attachment=parent;else continue;fi
        case "$bytes:$packets:$backlog:$qlen" in *[!0-9:]*|:*|*::*|*:)continue;;esac
        printf '%s %s %s %s %s %s %s %s\n' "$kind" "$dev" "$handle" "$attachment" "$bytes" "$packets" "$qlen" "$backlog"
    done
)
# Sample the actual kernel shaper, regardless of which SQM controller changes it.
# Independent worker: never blocks the normal sample loop or calls controller commands.
collect_qdiscs() (
    local qdisc=null reason=unavailable tc_path tins=null last now
    # BusyBox ash may prefer its minimal tc applet over installed iproute2 tc.
    tc_path=$(which tc 2>/dev/null)
    if [ -n "$tc_path" ] && [ -x "$tc_path" ];then
        reason=query_failed
        if (ulimit -f 64;LC_ALL=C timeout -k 1 3 "$tc_path" -s qdisc show) > "$STATE/qdisc.raw" 2>/dev/null;then
            : > "$STATE/qdisc.backlogs"
            if grep -Eq '(^|[[:space:]])backlog[[:space:]]+[0-9]+(\.[0-9]+)?[KMGTP]b[[:space:]]+[0-9]+p' "$STATE/qdisc.raw";then
                collect_exact_qdisc_backlogs "$tc_path" > "$STATE/qdisc.backlogs" || : > "$STATE/qdisc.backlogs"
            fi
            qdisc=$(awk -v backlog_path="$STATE/qdisc.backlogs" -f "$LIB/qdisc-detail.awk" "$STATE/qdisc.raw") || qdisc=null
            rm -f "$STATE/qdisc.backlogs" "$STATE/qdisc.structured" "$STATE/qdisc.wrapped"
            [ -n "$qdisc" ] || qdisc=null
            [ "$qdisc" = null ] || reason=observed
        fi
    fi
    # Reuse the same capture; detailed tin totals are slower to limit storage.
    uptime_now;now=${uptime%%.*};last=
    [ ! -r "$STATE/cake-tins.last" ] || read -r last < "$STATE/cake-tins.last"
    set_cadence 60 240
    if ! number "$last" || [ "$now" -lt "$last" ] || [ $((now-last)) -ge "$scheduled_interval" ];then
        if [ "$reason" = observed ];then
            tins=$(awk -f "$LIB/cake-tins.awk" "$STATE/qdisc.raw") || tins=null
            [ -n "$tins" ] || tins=null
        fi
        printf '{"cake_tins":%s,"cake_tins_uptime_s":%s}\n' "$tins" "$uptime" > "$STATE/cake-tins.new"
        if [ "$(wc -c < "$STATE/cake-tins.new")" -gt 8000 ];then
            printf '{"cake_tins":null,"cake_tins_uptime_s":%s}\n' "$uptime" > "$STATE/cake-tins.new"
        fi
        mv "$STATE/cake-tins.new" "$STATE/cake-tins.json";: > "$STATE/cake-tins.dirty"
        printf '%s\n' "$now" > "$STATE/cake-tins.last"
    fi
    rm -f "$STATE/qdisc.raw"
    uptime_now
    printf '{"qdiscs":%s,"qdisc_status":"%s","qdisc_uptime_s":%s}\n' "$qdisc" "$reason" "$uptime" > "$STATE/qdisc.new"
    if [ "$(wc -c < "$STATE/qdisc.new")" -gt 8000 ];then
        printf '{"qdiscs":null,"qdisc_status":"oversize","qdisc_uptime_s":%s}\n' "$uptime" > "$STATE/qdisc.new"
        qdisc=null
    fi
    mv "$STATE/qdisc.new" "$STATE/qdisc.json";: > "$STATE/qdisc.dirty"
    # Avoid frequent subprocesses on routers without active supported queues.
    case "$qdisc" in null|'[]')printf '60\n';;*)printf '15\n';;esac > "$STATE/qdisc.interval.new"
    mv "$STATE/qdisc.interval.new" "$STATE/qdisc.interval"
)
# SQM baseline, independent of actual tc state and external controller limits.
collect_sqm_config() (
    local config=null status=query_failed
    if ! command -v uci >/dev/null;then
        status=unavailable
    elif (ulimit -f 16;LC_ALL=C timeout -k 1 2 uci -q show sqm) > "$STATE/sqm-config.raw" 2>/dev/null;then
        config=$(awk -f "$LIB/sqm-config.awk" "$STATE/sqm-config.raw") || config=null
        [ -n "$config" ] || config=null
        [ "$config" = null ] || status=observed
    fi
    rm -f "$STATE/sqm-config.raw"
    local stamp last=''
    uptime_now;stamp=${uptime%%.*}
    printf '{"sqm_config":%s,"sqm_config_status":"%s"}\n' "$config" "$status" > "$STATE/sqm-config.structural.new" || exit 1
    [ ! -r "$STATE/sqm-config.sent-at" ] || read -r last < "$STATE/sqm-config.sent-at"
    if number "$stamp" && number "$last" && [ "$stamp" -ge "$last" ] &&
       [ $((stamp-last)) -lt 1800 ] && cmp -s "$STATE/sqm-config.structural.new" "$STATE/sqm-config.last";then
        rm -f "$STATE/sqm-config.structural.new";exit 0
    fi
    printf '{"sqm_config":%s,"sqm_config_status":"%s","sqm_config_uptime_s":%s}\n' "$config" "$status" "$uptime" > "$STATE/sqm-config.new" &&
        mv "$STATE/sqm-config.new" "$STATE/sqm-config.json" && : > "$STATE/sqm-config.dirty" &&
        mv "$STATE/sqm-config.structural.new" "$STATE/sqm-config.last" &&
        printf '%s\n' "$stamp" > "$STATE/sqm-config.sent-at"
)
# Local opt-in only. Credentials never appear in UCI, command arguments or reports.
collect_adguard_stats() (
    local port status=disabled raw="$STATE/adguard-private.new" auth="$CONFIG_DIR/adguard.netrc" code queries blocked avg
    trap 'rm -f "$raw"' EXIT
    json_init;json_add_object adguard_stats
    if [ "$(uget adguard_stats_enabled)" = 1 ];then
        status=invalid_configuration
        port=$(uget adguard_stats_port)
        if number "$port" && [ "$port" -ge 1 ] && [ "$port" -le 65535 ];then
            set --
            if [ -e "$auth" ] || [ -L "$auth" ];then
                if [ -f "$auth" ] && [ ! -L "$auth" ] && [ "$(stat -c '%a:%u' "$auth")" = "600:$(id -u)" ] && [ "$(wc -c < "$auth")" -le 4096 ];then
                    set -- --netrc-file "$auth"
                else
                    port=
                fi
            fi
            if [ -n "$port" ];then
                status=query_failed
                # -q must be first; ignore curlrc and proxies, never follow redirects.
                code=$( (ulimit -f 32; curl -q --silent --noproxy '*' --proto '=http' --connect-timeout 2 --max-time 4 --max-filesize 32768 --output "$raw" --write-out '%{http_code}' "$@" "http://127.0.0.1:$port/control/stats?recent=3600000") 2>/dev/null)
                if [ "$?" -eq 0 ] && [ "$code" = 200 ] && [ -s "$raw" ] && [ "$(wc -c < "$raw")" -le 32768 ];then
                    status=invalid_response
                    # Select fixed root-level fields only, not the raw JSON or top lists.
                    queries=$(jsonfilter -i "$raw" -e '@.num_dns_queries' 2>/dev/null)
                    blocked=$(jsonfilter -i "$raw" -e '@.num_blocked_filtering' 2>/dev/null)
                    avg=$(jsonfilter -i "$raw" -e '@.avg_processing_time' 2>/dev/null)
                    if number "$queries" && number "$blocked" && [ "$blocked" -le "$queries" ];then
                        status=observed
                        json_add_int queries "$queries";json_add_int blocked_filtering "$blocked"
                        json_add_int requested_window_s 3600
                        if [ "$queries" -gt 0 ];then
                            json_add_double blocked_pct "$(awk -v b="$blocked" -v q="$queries" 'BEGIN{printf "%.3f",100*b/q}')"
                            avg=$(printf '%s' "$avg" | awk 'NR==1 && /^[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$/ && length($0)<=24 && $0+0>=0 && $0+0<=3600{printf "%.3f",$0*1000}')
                            [ -z "$avg" ] || json_add_double average_processing_ms "$avg"
                        fi
                    fi
                elif [ "$code" = 401 ] || [ "$code" = 403 ];then
                    status=authentication_required
                fi
            fi
        fi
    fi
    rm -f "$raw"
    json_add_string status "$status";json_close_object;uptime_now
    json_add_double adguard_stats_uptime_s "$uptime"
    json_dump > "$STATE/adguard-stats.new" && mv "$STATE/adguard-stats.new" "$STATE/adguard-stats.json" && : > "$STATE/adguard-stats.dirty"
)
# OpenWrt stores the IANA zone in zonename; its POSIX TZ string is not
# necessarily an IANA identifier. Refresh with the slow detail collector.
collect_router_timezone() {
    local zone
    zone=$(uci -q get 'system.@system[0].zonename' 2>/dev/null) || zone=''
    case "$zone" in ''|*[!a-zA-Z0-9_+/-]*)zone='';;esac
    [ "${#zone}" -le 80 ] || zone=''
    printf '%s\n' "$zone" > "$STATE/router-timezone.new"
    mv "$STATE/router-timezone.new" "$STATE/router-timezone"
}
# Only allowlisted running kernel flags are retained; never export /proc/config.gz.
collect_kernel_flags() {
    : > "$STATE/kernel-flags"
    [ -r /proc/config.gz ] || return 0
    timeout -k 1 2 zcat /proc/config.gz 2>/dev/null | head -c 524288 | awk '
        function wanted(k){return k~/^(PROC_PAGE_MONITOR|PSI|MEMCG|SLUB_DEBUG|CPU_FREQ_STAT|TASKSTATS|TASK_DELAY_ACCT|SCHEDSTATS|MEM_ALLOC_PROFILING|IRQ_TIME_ACCOUNTING|NET_FLOW_LIMIT)$/}
        /^CONFIG_[A-Z0-9_]+=[ymn]$/{split($0,a,"=");k=substr(a[1],8);if(wanted(k))print k,a[2]}
        /^# CONFIG_[A-Z0-9_]+ is not set$/{k=substr($2,8);if(wanted(k))print k,"n"}
    ' > "$STATE/kernel-flags"
}
kernel_flag() { awk -v key="$1" '$1==key{print $2;exit}' "$STATE/kernel-flags" 2>/dev/null; }
interface_state() {
    local path="$1" flag="$2"
    if [ -r "$path" ];then printf 'interface_exposed'
    elif [ -e "$path" ];then printf 'permission_unavailable'
    elif [ "$flag" = n ];then printf 'not_compiled'
    elif [ "$flag" = y ] || [ "$flag" = m ];then printf 'interface_unavailable'
    else printf 'unknown';fi
}
runtime_switch_state() {
    local path="$1" flag="$2" value
    if [ -r "$path" ] && read -r value < "$path";then
        case "$value" in 0)printf 'inactive';;1)printf 'active';;*)printf 'unknown';;esac
    else interface_state "$path" "$flag";fi
}
collect_kernel_capabilities() (
    local proc="${1:-/proc}" cg="${2:-/sys/fs/cgroup}" option key path flag state fragment previous now entry
    [ -f "$STATE/kernel-flags" ] || : > "$STATE/kernel-flags"
    json_init;json_add_object kernel_capabilities
    for entry in 'pss:PROC_PAGE_MONITOR:self/smaps_rollup' 'psi:PSI:pressure/cpu' 'slab:SLUB_DEBUG:slabinfo' 'allocation_profiling:MEM_ALLOC_PROFILING:allocinfo';do
        key=${entry%%:*};option=${entry#*:};path=${option#*:};option=${option%%:*};flag=$(kernel_flag "$option")
        state=$(interface_state "$proc/$path" "$flag")
        # A successful bounded read establishes basic availability for cheap interfaces.
        case "$key:$state" in
            allocation_profiling:interface_exposed)
                state=$(runtime_switch_state "$proc/sys/vm/mem_profiling" "$flag");;
            pss:interface_exposed)
                if timeout -k 1 2 awk '/^Pss:[[:space:]]+[0-9]+[[:space:]]+kB/{ok=1}END{exit !ok}' "$proc/$path" 2>/dev/null;then state=active;else state=temporarily_unavailable;fi;;
            psi:interface_exposed)
                if timeout -k 1 2 awk '/^some avg10=[0-9.]+ avg60=[0-9.]+ avg300=[0-9.]+ total=[0-9]+$/{ok=1}END{exit !ok}' "$proc/$path" 2>/dev/null;then state=active;else state=temporarily_unavailable;fi;;
            allocation_profiling:interface_unavailable)
                # In normal never mode allocinfo is absent despite the compiled capability.
                if [ "$flag" = y ] && [ -r "$proc/sys/vm/mem_profiling" ] && [ "$(cat "$proc/sys/vm/mem_profiling" 2>/dev/null)" = 0 ];then state=inactive;fi;;
        esac
        json_add_object "$key";json_add_string compiled "${flag:-unknown}";json_add_string state "$state";json_close_object
    done
    for entry in 'task_delay: TASK_DELAY_ACCT' 'scheduler_stats: SCHEDSTATS';do
        key=${entry%%:*};option=${entry#*: };flag=$(kernel_flag "$option")
        case "$key" in task_delay)path=task_delayacct;;*)path=sched_schedstats;;esac
        state=$(runtime_switch_state "$proc/sys/kernel/$path" "$flag")
        json_add_object "$key";json_add_string compiled "${flag:-unknown}";json_add_string state "$state";json_close_object
    done
    flag=$(kernel_flag MEMCG);state=unknown
    if [ -r "$cg/cgroup.controllers" ];then
        if grep -qw memory "$cg/cgroup.controllers";then
            if [ ! -r "$cg/services/cgroup.subtree_control" ];then state=unknown
            elif grep -qw memory "$cg/services/cgroup.subtree_control" 2>/dev/null;then state=interface_exposed
            else state=inactive;fi
        else state=interface_unavailable;fi
    elif [ "$flag" = n ];then state=not_compiled;fi
    json_add_object service_memory;json_add_string compiled "${flag:-unknown}";json_add_string state "$state";json_close_object
    json_close_object;json_dump > "$STATE/kernel-capabilities.raw"
    uptime_now;now=${uptime%%.*};previous=0
    [ ! -r "$STATE/kernel-capabilities.sent-at" ] || read -r previous < "$STATE/kernel-capabilities.sent-at"
    number "$previous" || previous=0
    # Infrequent re-announcement recovers from lost queue records or latest cache eviction.
    if ! cmp -s "$STATE/kernel-capabilities.raw" "$STATE/kernel-capabilities.last" || [ $((now-previous)) -ge 1800 ];then
        read -r fragment < "$STATE/kernel-capabilities.raw"
        printf '%s,"kernel_capabilities_uptime_s":%s}\n' "${fragment%\}}" "$uptime" > "$STATE/kernel-capabilities.new"
        mv "$STATE/kernel-capabilities.new" "$STATE/kernel-capabilities.json"
        mv "$STATE/kernel-capabilities.raw" "$STATE/kernel-capabilities.last"
        printf '%s\n' "$now" > "$STATE/kernel-capabilities.sent-at"
        : > "$STATE/kernel-capabilities.dirty"
    fi
    rm -f "$STATE/kernel-capabilities.raw"
)
collect_detail() {
    collect_kernel_capabilities
    collect_router_timezone
    detect_policy_services
    json_init
    json_add_object memory
    json_add_object vmstat
    while read -r key value;do
        case "$key" in pgfault|pgmajfault|pswpin|pswpout|oom_kill|pgscan_kswapd|pgsteal_kswapd|pgscan_direct|pgsteal_direct|allocstall_*|compact_fail|compact_success|workingset_refault_anon|workingset_refault_file)json_add_string "$key" "$value";;esac
    done < /proc/vmstat
    json_close_object
    json_add_object psi
    for kind in cpu memory io;do
        [ -r "/proc/pressure/$kind" ] || continue
        json_add_object "$kind"
        while read -r pressure rest;do
            case "$pressure" in some|full);;*)continue;;esac
            json_add_object "$pressure"
            for pair in $rest;do
                key=${pair%%=*};value=${pair#*=}
                case "$value" in ''|*[!0-9.]* )continue;;esac
                case "$key" in avg10|avg60|avg300)json_add_double "$key" "$value";;total)json_add_string "$key" "$value";;esac
            done
            json_close_object
        done < "/proc/pressure/$kind"
        json_close_object
    done
    json_close_object
    collect_memory_diagnostics /proc /sys
    json_close_object
    collect_cpu_diagnostics /proc /sys
    json_add_array thermal
    count=0
    for path in /sys/class/thermal/thermal_zone*/temp;do
        [ -r "$path" ] || continue
        count=$((count+1));[ "$count" -le 16 ] || break
        read -r temp < "$path";case "$temp" in ''|*[!0-9-]*)continue;;esac
        temp_c=$(awk -v t="$temp" 'BEGIN{if(t>=-40000 && t<=150000)printf "%.1f",t/1000;else print "null"}')
        [ "$temp_c" = null ] && continue
        zone=${path%/temp};zone=${zone##*/}
        json_add_object '';json_add_string name "$zone";json_add_double temp_c "$temp_c";json_close_object
    done
    json_close_array
    json_add_object storage
    for mount in overlay tmp;do
        [ -d "/$mount" ] || continue
        set -- $(df -k "/$mount" 2>/dev/null | awk 'NR==2{print $2,$3,$4}')
        [ "$#" -eq 3 ] || continue
        json_add_object "$mount";json_add_int total_kb "$1";json_add_int used_kb "$2";json_add_int available_kb "$3";json_close_object
    done
    json_close_object
    json_add_object firewall
    for field in count max;do
        path="/proc/sys/net/netfilter/nf_conntrack_$field"
        [ -r "$path" ] || continue
        read -r value < "$path";number "$value" && json_add_int "conntrack_$field" "$value"
    done
    for key in flow_offloading flow_offloading_hw;do
        value=$(uci -q get "firewall.@defaults[0].$key")
        json_add_boolean "$key" "$([ "$value" = 1 ] && echo 1 || echo 0)"
    done
    json_close_object
    json_add_object services
    # Existence/running status only; do not export service command lines or config.
    for service in dnsmasq odhcpd sysntpd https-dns-proxy adguardhome hostapd rpcd network uhttpd;do
        [ -x "/etc/init.d/$service" ] || continue
        case "$(procd_service_status "$service")" in
            true)json_add_boolean "$service" 1;;
            false)json_add_boolean "$service" 0;;
            *)json_add_null "$service";;
        esac
    done
    case "$firewall_active" in 0|1)json_add_boolean firewall "$firewall_active";;*)json_add_null firewall;;esac
    case "$adblock_active" in 0|1)json_add_boolean adblock-fast "$adblock_active";;*)json_add_null adblock-fast;;esac
    json_close_object
    json_add_object service_checks
    json_add_string firewall "$firewall_check";json_add_string adblock-fast "$adblock_check"
    json_close_object
    json_add_object capabilities
    json_add_string psi "$([ -d /proc/pressure ] && echo available || echo unavailable)"
    json_add_string wifi "$(command -v iw >/dev/null && echo available || echo 'unavailable: install iw')"
    json_add_string debugfs 'on demand: fixed Qualcomm files only; never mounted or modified'
    json_add_string ppe 'on demand: Qualcomm PPE/EDMA diagnostic snapshots; runtime support required'
    json_add_string dns_counters 'unavailable: no stable dnsmasq counter ABI without query logging'
    json_add_string dns_queries 'disabled: privacy policy'
    json_close_object
    uptime_now;json_add_double detail_uptime_s "$uptime"
    json_dump > "$STATE/detail.new"
    mv "$STATE/detail.new" "$STATE/detail.json";: > "$STATE/detail.dirty"
    collect_hardware_detail
    collect_link_errors
    collect_routing_status
    collect_sqm_config
    collect_adguard_stats
}
collect_inventory() {
    collect_kernel_flags
    rm -f "$STATE/kernel-capabilities.last" "$STATE/kernel-capabilities.sent-at" "$STATE/sqm-config.last" "$STATE/sqm-config.sent-at"
    collect_router_timezone
    board=$(timeout -k 1 2 ubus call system board 2>/dev/null | head -c 8192)
    json_init;json_add_string agent_version "$(agent_version)"
    for key in model kernel release.version release.revision release.target release.description;do
        value=$(jsonfilter -s "$board" -e "@.$key" 2>/dev/null | head -c 256)
        json_add_string "${key##*.}" "$value"
    done
    if [ -r /rom/etc/jidu6111-build ];then
        while IFS='=' read -r key value;do
            case "$value" in ''|*[!a-f0-9]*)continue;;esac
            case "$key:${#value}" in source_commit:40|build_id:32)json_add_string "$key" "$value";;esac
        done < /rom/etc/jidu6111-build
    fi
    if [ -r /sys/firmware/devicetree/base/soc@0/wifi@c000000/status ];then
        case "$(tr -d '\000' < /sys/firmware/devicetree/base/soc@0/wifi@c000000/status)" in
            okay)json_add_string radio_profile dual-band;;disabled)json_add_string radio_profile wcss-off;;
        esac
    fi
    json_add_object kernel_config
    while read -r key value;do json_add_string "$key" "$value";done < "$STATE/kernel-flags"
    json_close_object
    json_dump > "$STATE/inventory.json"
    unset board value
}
# Preserve the iw exit status even when bounding its output through a pipe.
# A failed or truncated dump is not a successful empty observation.
wifi_capture() {
    local limit="$1" status size
    shift
    rm -f "$STATE/iw.status"
    ( timeout -k 1 2 iw "$@" 2>/dev/null; echo "$?" > "$STATE/iw.status" ) | head -c "$((limit+1))" > "$STATE/iw.raw"
    read -r status < "$STATE/iw.status" || return 1
    size=$(wc -c < "$STATE/iw.raw")
    [ "$status" = 0 ] && [ "$size" -le "$limit" ]
}
collect_wifi() (
    local privacy_salt station_ok ifindex survey_index station_time sys="${1:-/sys}"
    trap 'rm -f "$STATE/iw.raw" "$STATE/iw.status" "$STATE/stations.input" "$STATE/stations.anonymized" "$STATE/stations.interval" "$STATE/stations.previous.new" "$STATE/survey.previous.new"' EXIT
    : > "$STATE/survey.previous.new"
    : > "$STATE/stations.previous.new"
    if ! command -v iw >/dev/null || ! wifi_capture 8192 dev; then
        rm -f "$STATE/survey.previous" "$STATE/stations.previous"
        uptime_now
        printf '{"wifi":{"radios":[],"available":false},"wifi_uptime_s":%s}\n' "$uptime" > "$STATE/wifi.new"
        mv "$STATE/wifi.new" "$STATE/wifi.json";: > "$STATE/wifi.dirty";return
    fi
    awk '$1=="Interface" && $2~/^[a-zA-Z0-9_.:-]+$/ && length($2)<=15 && $2!="." && $2!=".." && !seen[$2]++{print $2}' "$STATE/iw.raw" > "$STATE/wifi.interfaces"
    interface_count=$(wc -l < "$STATE/wifi.interfaces")
    head -n 4 "$STATE/wifi.interfaces" > "$STATE/wifi.interfaces.new"
    mv "$STATE/wifi.interfaces.new" "$STATE/wifi.interfaces"
    json_init;json_add_object wifi;json_add_boolean available 1
    json_add_boolean interfaces_complete "$([ "$interface_count" -le 4 ] && echo 1 || echo 0)"
    country=$(timeout -k 1 2 iw reg get 2>/dev/null | awk '/^country [A-Z][A-Z]:/{sub(":","",$2);print $2;exit}')
    [ -z "$country" ] || json_add_string country "$country"
    json_add_array radios
    client_budget=24;phy_budget=8
    privacy_salt=$(load_privacy_salt) || privacy_salt=
    while read -r interface;do
        station_ok=0
        : > "$STATE/stations.input"
        if wifi_capture 32768 dev "$interface" station dump; then
        station_ok=1
        awk -f "$LIB/wifi-stations.awk" "$STATE/iw.raw" > "$STATE/stations.input" || { station_ok=0;: > "$STATE/stations.input"; }
        fi
        uptime_now;station_time=$uptime
        ifindex=
        [ ! -r "$sys/class/net/$interface/ifindex" ] || read -r ifindex < "$sys/class/net/$interface/ifindex"
        stations=$(wc -l < "$STATE/stations.input")
        signal=$(awk '$2!="-"{n++;s+=$2}END{if(n)print s/n;else print "null"}' "$STATE/stations.input")
        json_add_object '';json_add_string name "$interface"
        json_add_boolean stations_available "$station_ok"
        [ "$station_ok" = 0 ] || json_add_int stations "$stations"
        signal_samples=$(awk '$2!="-" {n++} END{print n+0}' "$STATE/stations.input")
        [ "$station_ok" = 0 ] || json_add_int signal_samples "$signal_samples"
        timeout -k 1 2 iw dev "$interface" info 2>/dev/null | awk '/channel [0-9]+ /{gsub(/[(),]/," ");for(i=1;i<=NF;i++){if($i=="MHz" && i>1 && !seen++){print "frequency",$(i-1)}if($i=="width:")print "width_mhz",$(i+1)}}' > "$STATE/radio.input"
        while read -r key value;do case "$value" in ''|*[!0-9]*)continue;;esac;json_add_int "$key" "$value";done < "$STATE/radio.input"
        [ "$signal" = null ] || json_add_double signal_avg_dbm "$signal"
        : > "$STATE/stations.anonymized"
        while read -r mac sig rx tx retries failed rxrate txrate connected rxphy txphy;do
            [ "$client_budget" -gt 0 ] || break
            [ -n "$privacy_salt" ] || break
            # Secret prefix plus suffix; no raw MAC in the interval baseline.
            client_id=$(printf '%s%s%s' "$privacy_salt" "$mac" "$privacy_salt" | sha256sum)
            client_id=${client_id%% *}
            case "$client_id" in ''|*[!a-f0-9]*)continue;;esac
            [ "${#client_id}" -eq 64 ] || continue
            client_budget=$((client_budget-1))
            printf '%s %s %s %s %s %s %s %s %s %s %s\n' "${client_id%????????????????????????????????}" "$sig" "$rx" "$tx" "$retries" "$failed" "$rxrate" "$txrate" "$connected" "$rxphy" "$txphy" >> "$STATE/stations.anonymized"
        done < "$STATE/stations.input"
        awk -v iface="$interface" -v idx="$ifindex" -v now="$station_time" -v state="$STATE/stations.previous" -v nextstate="$STATE/stations.previous.new" -f "$LIB/wifi-client-interval.awk" "$STATE/stations.anonymized" > "$STATE/stations.interval"
        json_add_array clients
        while read -r client_id sig rx tx retries failed rxrate txrate connected rxphy txphy window dr dt dretry dfailed;do
            json_add_object '';json_add_string client_id "$client_id"
            [ "$sig" = - ] || json_add_int signal_dbm "$sig"
            [ "$rx" = - ] || json_add_string rx_bytes "$rx"
            [ "$tx" = - ] || json_add_string tx_bytes "$tx"
            [ "$retries" = - ] || json_add_string tx_retries "$retries"
            [ "$failed" = - ] || json_add_string tx_failed "$failed"
            [ "$rxrate" = - ] || json_add_double rx_rate_mbps "$rxrate"
            [ "$txrate" = - ] || json_add_double tx_rate_mbps "$txrate"
            [ "$connected" = - ] || json_add_string connected_s "$connected"
            if [ "$phy_budget" -gt 0 ] && { [ "$rxphy" != - ] || [ "$txphy" != - ]; };then
                [ "$rxphy" = - ] || json_add_string rx_phy "$rxphy"
                [ "$txphy" = - ] || json_add_string tx_phy "$txphy"
                phy_budget=$((phy_budget-1))
            fi
            if [ "$window" != - ];then
                json_add_double interval_s "$window"
                [ "$dr" = - ] || json_add_string rx_bytes_delta "$dr"
                [ "$dt" = - ] || json_add_string tx_bytes_delta "$dt"
                [ "$dretry" = - ] || json_add_string tx_retries_delta "$dretry"
                [ "$dfailed" = - ] || json_add_string tx_failed_delta "$dfailed"
            fi
            json_close_object
        done < "$STATE/stations.interval"
        json_close_array
        survey_index=
        [ ! -r "$sys/class/net/$interface/ifindex" ] || read -r survey_index < "$sys/class/net/$interface/ifindex"
        if wifi_capture 8192 dev "$interface" survey dump; then
        awk '
        function decimal(v){if(v!~/^[0-9]+$/)return "";sub(/^0+/,"",v);if(v=="")v="0";return length(v)<20||(length(v)==20&&("x" v)<="x18446744073709551615")?v:""}
        /frequency:/{active=($0~/in use/);if(active)print "frequency",$2}
        active && /channel active time:/{v=decimal($4);if(v!="")print "active_ms",v}
        active && /channel busy time:/{v=decimal($4);if(v!="")print "busy_ms",v}
        active && /noise:/{print "noise_dbm",$2}' "$STATE/iw.raw" > "$STATE/survey.input"
        else
            : > "$STATE/survey.input"
        fi
        ifindex=
        [ ! -r "$sys/class/net/$interface/ifindex" ] || read -r ifindex < "$sys/class/net/$interface/ifindex"
        if [ -z "$survey_index" ] || [ "$survey_index" != "$ifindex" ];then
            ifindex=;: > "$STATE/survey.input"
        fi
        json_add_object survey
        while read -r key value;do
            case "$key" in
                active_ms|busy_ms) case "$value" in ''|*[!0-9]*)continue;;esac;json_add_string "$key" "$value";;
                frequency) case "$value" in ''|*[!0-9]*)continue;;esac;json_add_int "$key" "$value";;
                noise_dbm) case "$value" in -[0-9]|-[0-9][0-9]|-1[0-2][0-9]|0) [ "$value" -ge -127 ] && json_add_int "$key" "$value";;esac;;
            esac
        done < "$STATE/survey.input"
        # Require a stable interface identity and channel, valid counters and a real time window.
        uptime_now
        if [ -n "$ifindex" ]; then
            result=$(awk -v iface="$interface" -v idx="$ifindex" -v now="$uptime" -v state="$STATE/survey.previous" -v nextstate="$STATE/survey.previous.new" -f "$LIB/wifi-survey.awk" "$STATE/survey.input")
            if [ -n "$result" ]; then
                set -- $result
                json_add_double window_s "$1";json_add_double interval_busy_pct "$2"
            fi
        fi
        json_close_object;json_close_object
    done < "$STATE/wifi.interfaces"
    json_close_array;json_add_int phy_detail_limit 8;json_add_int phy_detail_reported "$((8-phy_budget))";json_close_object;uptime_now;json_add_double wifi_uptime_s "$uptime";json_dump > "$STATE/wifi.new";mv "$STATE/wifi.new" "$STATE/wifi.json";: > "$STATE/wifi.dirty"
    mv "$STATE/stations.previous.new" "$STATE/stations.previous"
    mv "$STATE/survey.previous.new" "$STATE/survey.previous"
)
collect_connectivity() (
    local family target tool rc start elapsed
    json_init;json_add_object connectivity
    if [ "$(uget probes_enabled)" != 1 ];then
        json_add_string reason 'optional probes disabled'
    else
        for family in ipv4 ipv6 gateway;do
            case "$family" in
                ipv4)target=$(uget probe_ipv4);target=${target:-1.1.1.1};case "$target" in *[!0-9.]*|'')continue;;esac;tool=ping;;
                ipv6)target=$(uget probe_ipv6);target=${target:-2606:4700:4700::1111};case "$target" in *[!a-fA-F0-9:]*|'')continue;;esac;tool=ping6;;
                gateway)target=$(ip -4 route show default 2>/dev/null | awk 'NR==1{print $3}');case "$target" in *[!0-9.]*|'')continue;;esac;tool=ping;;
            esac
            command -v "$tool" >/dev/null || continue
            LC_ALL=C timeout -k 1 5 "$tool" -n -c 2 -W 1 "$target" > "$STATE/probe.input" 2>/dev/null;rc=$?
            uptime_now
            json_add_object "$family";json_add_double observation_uptime_s "$uptime"
            set -- $(awk -f "$LIB/ping-summary.awk" "$STATE/probe.input")
            if { [ "$rc" -eq 0 ] || [ "$rc" -eq 1 ]; } && [ "$#" -eq 6 ] && [ "$1" != unknown ];then
                json_add_boolean available 1
                if [ "$1" = reachable ];then json_add_boolean reachable 1;else json_add_boolean reachable 0;fi
                json_add_int packets_sent "$2";json_add_int packets_received "$3";json_add_double loss_pct "$4"
                [ "$5" = - ] || json_add_double latency_ms "$5"
                [ "$6" = - ] || json_add_double jitter_ms "$6"
            else
                json_add_boolean available 0
                json_add_string reason 'probe_failed_or_incomplete'
            fi
            json_close_object
        done
        # No user/domain queries: fixed public health name only.
        if command -v nslookup >/dev/null;then
            uptime_now;start=$uptime
            timeout -k 1 3 nslookup example.com >/dev/null 2>&1;rc=$?
            uptime_now;elapsed=$(awk -v a="$start" -v b="$uptime" 'BEGIN{print (b-a)*1000}')
            json_add_object dns;json_add_double observation_uptime_s "$uptime"
            case "$rc" in
                0)json_add_boolean available 1;json_add_boolean reachable 1;json_add_double latency_ms "$elapsed";;
                1|124|143)json_add_boolean available 1;json_add_boolean reachable 0;;
                *)json_add_boolean available 0;json_add_string reason 'probe_failed_or_incomplete';;
            esac
            json_close_object
        fi
        json_add_string interpretation 'Reachability hints; ICMP may be filtered; DNS includes local caching; spread is max minus min of two successful replies.'
    fi
    rm -f "$STATE/probe.input"
    json_close_object;uptime_now;json_add_double connectivity_uptime_s "$uptime";json_dump > "$STATE/connectivity.new";mv "$STATE/connectivity.new" "$STATE/connectivity.json";: > "$STATE/connectivity.dirty"
)
# Sample cheap pressure and VM counters at a separate adaptive cadence.
# The ordinary sample loop owns this baseline; no second daemon or blocking slow walk.
collect_memory_activity() (
    local proc="${1:-/proc}" sys="${2:-/sys}" now
    uptime_now;now=${uptime%%.*}
    if timeout -k 1 2 awk -v proc="$proc" -v state="$STATE/memory-activity.previous" -v uptime="$uptime" -f "$LIB/memory-activity.awk" "$sys"/block/zram[0-9]*/mm_stat > "$STATE/memory-activity.new" 2>/dev/null &&
       [ -s "$STATE/memory-activity.new" ] && [ "$(wc -c < "$STATE/memory-activity.new")" -le 7000 ];then
        mv "$STATE/memory-activity.previous.new" "$STATE/memory-activity.previous"
    else
        rm -f "$STATE/memory-activity.previous" "$STATE/memory-activity.previous.new"
        printf '{"memory_activity":{"uptime_s":%s,"window_s":null,"reason":"unavailable_or_timeout"}}\n' "$uptime" > "$STATE/memory-activity.new"
    fi
    mv "$STATE/memory-activity.new" "$STATE/memory-activity.json";: > "$STATE/memory-activity.dirty"
    printf '%s\n' "$now" > "$STATE/memory-activity.last"
)
# Cheap software backlog observation; no debugfs, ethtool subprocess or tuning.
collect_softnet() (
    local proc="${1:-/proc}" irq_path flow_limit_supported
    uptime_now
    flow_limit_supported=$(kernel_flag NET_FLOW_LIMIT)
    irq_path="$proc/softirqs"
    [ -r "$irq_path" ] || irq_path=/dev/null
    if [ -r "$proc/net/softnet_stat" ] &&
       timeout -k 1 2 awk -v state="$STATE/softnet.previous" -v now="$uptime" -v softirq_path="$irq_path" -v flow_limit_supported="$flow_limit_supported" -f "$LIB/softnet.awk" "$proc/net/softnet_stat" "$irq_path" > "$STATE/softnet.new" 2>/dev/null &&
       [ -s "$STATE/softnet.new" ] && [ "$(wc -c < "$STATE/softnet.new")" -le 5000 ];then
        mv "$STATE/softnet.previous.new" "$STATE/softnet.previous"
    else
        rm -f "$STATE/softnet.previous" "$STATE/softnet.previous.new"
        printf '{"softnet":{"uptime_s":%s,"window_s":null,"cores":[],"reason":"unavailable_or_timeout"}}\n' "$uptime" > "$STATE/softnet.new"
    fi
    mv "$STATE/softnet.new" "$STATE/softnet.json";: > "$STATE/softnet.dirty"
)
collect_sample() {
    local cpu_uptime cpu_fragment base_sample_size activity_now activity_last activity_cadence sample_uptime observation_key storage_size base_storage_size fragment_storage admission memory_fragment available_kb total_kb
    uptime_now;cpu_uptime=$uptime
    awk -v state="$STATE/cpu.previous" -v uptime="$cpu_uptime" -f "$LIB/cpu.awk" /proc/stat > "$STATE/cpu.json"
    awk -f "$LIB/memory.awk" /proc/meminfo > "$STATE/memory.json"
    activity_now=${cpu_uptime%%.*};activity_last=
    [ ! -r "$STATE/memory-activity.last" ] || read -r activity_last < "$STATE/memory-activity.last"
    set_cadence 30 120;activity_cadence=$scheduled_interval
    if ! number "$activity_last" || [ "$activity_now" -lt "$activity_last" ] || [ $((activity_now-activity_last)) -ge "$activity_cadence" ];then
        collect_memory_activity
        collect_softnet
    fi
    collect_network || return 1
    sample_uptime=$uptime
    clock_now
    read -r load rest < /proc/loadavg
    temp=null
    [ -r /sys/class/thermal/thermal_zone0/temp ] && temp=$(awk '{if($1>=-40000 && $1<=150000)print $1/1000;else print "null"}' /sys/class/thermal/thermal_zone0/temp)
    next_seq
    printf '{"seq":%s,"uptime_s":%s,"observed_at":%s,"load1":%s,"temp_c":%s,' "$seq" "$uptime" "$observed_at" "$load" "$temp" > "$STATE/sample"
    read -r memory_fragment < "$STATE/memory.json"
    fragment=${memory_fragment#\{};fragment=${fragment%\}};printf '%s,' "$fragment" >> "$STATE/sample"
    read -r fragment < "$STATE/network.json"
    fragment=${fragment#\{};fragment=${fragment%\}};printf '%s,' "$fragment" >> "$STATE/sample"
    # Reuse the same CPU reading for the top-level gauge and detailed modes.
    # cpu.awk always emits cpu_pct first, followed by the bounded CPU object.
    read -r cpu_fragment < "$STATE/cpu.json"
    cpu=${cpu_fragment%%,*};cpu=${cpu#*:}
    case "$cpu_fragment" in
        '{"cpu_pct":'*',"'*'}')printf '"cpu_pct":%s,"detail":{"cpu":{%s,"cpu_uptime_s":%s,' "$cpu" "${cpu_fragment#*,}" "$cpu_uptime" >> "$STATE/sample";;
        *)cpu=null;printf '"cpu_pct":null,"detail":{"cpu":null,"cpu_uptime_s":null,' >> "$STATE/sample";;
    esac
    # memory.awk emits at most seven fixed numeric/null gauges. When all
    # seven are present, use the existing cloud storage marker on the wire.
    # The full object remains necessary for partial/unknown observations.
    case "$memory_fragment" in
        *null*)printf '"meminfo":%s\n' "$memory_fragment";;
        *,*,*,*,*,*,*)printf '"meminfo":{"_from_sample_columns":true}\n';;
        *)printf '"meminfo":%s\n' "$memory_fragment";;
    esac >> "$STATE/sample"
    # Alert duration and freshness checks need the locally effective collection cadence.
    # Keep it in the base sample even when extended collector data exceeds its bound.
    set_cadence 30 120;connectivity_cadence=$scheduled_interval
    set_cadence "${detail_interval:-300}" 3600;detail_cadence=$scheduled_interval
    sample_upload=${upload_interval:-60};sample_cap=$((${sample_interval:-10} * 10));[ "$sample_upload" -le "$sample_cap" ] || sample_upload=$sample_cap
    printf ',"cadence":{"sample_s":%s,"connectivity_s":%s,"detail_s":%s,"upload_s":%s}' \
        "${effective_sample_interval:-${sample_interval:-10}}" "$connectivity_cadence" "$detail_cadence" "$sample_upload" >> "$STATE/sample"
    local router_zone
    router_zone=''
    if [ -r "$STATE/router-timezone" ];then IFS= read -r router_zone < "$STATE/router-timezone" || router_zone='';fi
    case "$router_zone" in ''|*[!a-zA-Z0-9_+/-]*)printf ',"router_timezone":null' >> "$STATE/sample";;
        *)printf ',"router_timezone":"%s"' "$router_zone" >> "$STATE/sample";;
    esac
    # Fit each slow snapshot independently. A large snapshot is retried on the
    # next sample rather than discarding unrelated collectors. Use a conservative
    # wire limit to leave JSONB formatting headroom.
    sample_size=$(wc -c < "$STATE/sample");base_sample_size=$sample_size
    # Bound both compact bytes and the estimated expanded JSONB text size.
    # The database limit applies to detail, not unrelated top-level fields.
        storage_size=$(json_budget_bytes "$STATE/sample" 1) || { add_drop 1;return 1; }
    base_storage_size=$storage_size
    # Rotate the first eligible collector once per core sample. A continuous
    # stream of earlier groups must not indefinitely crowd out a larger group.
    # The cursor is parent-local, independent of log/queue sequence increments.
    local sparse_groups sparse_offset
    sparse_groups='monitor-health qdisc kernel-capabilities memory-activity softnet detail process service-resources wifi connectivity sqm-config adguard-stats cake-tins link-errors routing-status hardware steering packages'
    set -- $sparse_groups
    sparse_offset=${sparse_cursor:-0}
    [ "$sparse_offset" -lt "$#" ] || sparse_offset=0
    sparse_cursor=$(( (sparse_offset+1) % $# ))
    while [ "$sparse_offset" -gt 0 ];do
        set -- "$@" "$1";shift
        sparse_offset=$((sparse_offset-1))
    done
    for part in "$@";do
        [ -f "$STATE/$part.dirty" ] && [ -s "$STATE/$part.json" ] && mv "$STATE/$part.dirty" "$STATE/$part.consuming" 2>/dev/null || continue
        read -r fragment < "$STATE/$part.json";fragment=${fragment#\{};fragment=${fragment%\}}
        # Background observations may finish after the core sample timestamp.
        # All timestamped sparse groups must preserve causal ordering.
        case "$part" in
            monitor-health)observation_key=monitor_health_uptime_s;;
            qdisc)observation_key=qdisc_uptime_s;;
            cake-tins)observation_key=cake_tins_uptime_s;;
            kernel-capabilities)observation_key=kernel_capabilities_uptime_s;;
            detail)observation_key=detail_uptime_s;;
            process)observation_key=processes_uptime_s;;
            service-resources)observation_key=service_resources_uptime_s;;
            wifi)observation_key=wifi_uptime_s;;
            connectivity)observation_key=connectivity_uptime_s;;
            sqm-config)observation_key=sqm_config_uptime_s;;
            adguard-stats)observation_key=adguard_stats_uptime_s;;
            link-errors)observation_key=link_errors_uptime_s;;
            routing-status)observation_key=routing_status_uptime_s;;
            hardware)observation_key=hardware_uptime_s;;
            steering)observation_key=steering_uptime_s;;
            *)observation_key='';;
        esac
        # One pass checks observation ordering and storage cost on exactly the
        # generation read above. No second file read or separate timestamp awk.
        admission=$(printf '%s\n' "$fragment" | LC_ALL=C awk -v key="$observation_key" -v uptime="$sample_uptime" -f "$LIB/sparse-admission.awk") || {
            : > "$STATE/$part.dirty";continue
        }
        set -- $admission
        case "$1" in
            future): > "$STATE/$part.dirty";continue;;
            invalid)add_drop 1;continue;;
            ready)size=$2;fragment_storage=$3;;
            *): > "$STATE/$part.dirty";continue;;
        esac
        if [ "$size" -gt 12500 ] || [ $((base_sample_size+size+4)) -gt 13500 ] || [ $((base_storage_size+fragment_storage+4)) -gt 16000 ];then
            add_drop 1
        elif [ $((sample_size+size+4)) -le 13500 ] && [ $((storage_size+fragment_storage+4)) -le 16000 ];then
            printf ',%s' "$fragment" >> "$STATE/sample"
            sample_size=$((sample_size+size+1));storage_size=$((storage_size+fragment_storage+2))
        else
            : > "$STATE/$part.dirty"
        fi
    done
    printf '}}\n' >> "$STATE/sample"
    if ! enqueue s "$STATE/sample";then
        # Keep sparse observations eligible when the queue publication fails.
        for part in $sparse_groups;do
            [ ! -e "$STATE/$part.consuming" ] || : > "$STATE/$part.dirty"
        done
    fi
    # The compact memory object contains only numeric/null allowlisted keys.
    # Reuse it rather than parsing the same file again for pressure accounting.
    available_kb=${memory_fragment#*\"mem_available_kb\":}
    available_kb=${available_kb%%[,\}]*}
    total_kb=${memory_fragment#*\"mem_total_kb\":}
    total_kb=${total_kb%%[,\}]*}
    number "$available_kb" || available_kb=0
    number "$total_kb" || total_kb=0
    pressure_update "$cpu" "$available_kb" "$total_kb" "${bytes:-0}" "$queue_limit"
    set --
    for part in monitor-health qdisc kernel-capabilities memory-activity softnet detail process service-resources wifi connectivity sqm-config adguard-stats cake-tins link-errors routing-status hardware steering packages;do
        [ ! -f "$STATE/$part.consuming" ] || set -- "$@" "$STATE/$part.consuming"
    done
    [ "$#" -eq 0 ] || rm -f "$@"
}
