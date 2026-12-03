#!/bin/sh
# Read-only measurement. Run manually on the actual router, once stopped, once running.
# sh router-benchmark.sh 120 baseline > /tmp/baseline.csv
# sh router-benchmark.sh 120 telemetry native > /tmp/telemetry.csv
# Fixed production /proc root; parameterized functions permit private fixtures.
# The daemon does not change its comm or executable. A named but unreadable,
# deleted, or ambiguous candidate is unknown, never a stopped baseline.
proc_start() {
    awk -v expected="$2" '{pid=$1;sub(/^.*\) /,"");if(pid==expected && $20~/^[0-9]+$/)print $20}' "$1/$2/stat" 2>/dev/null
}
native_identity() {
    local proc="$1" f pid line exe start found='' scanned=0
    [ -d "$proc" ] && [ -r "$proc" ] && [ -x "$proc" ] || { echo unknown;return; }
    for f in "$proc"/[0-9]*/stat;do
        [ -e "$f" ] || continue
        scanned=$((scanned+1));[ "$scanned" -le 4096 ] || { echo unknown;return; }
        IFS= read -r line < "$f" 2>/dev/null || { [ ! -e "$f" ] && continue;echo unknown;return; }
        case "$line" in *" (nicx-daemon) "*) ;; *) continue;; esac
        pid=${f%/stat};pid=${pid##*/}
        case "$pid" in ''|*[!0-9]*) echo unknown;return;;esac
        exe=$(readlink "$proc/$pid/exe" 2>/dev/null) || { echo unknown;return; }
        [ "$exe" = /usr/lib/nicx-telemetry/nicx-daemon ] || { echo unknown;return; }
        start=$(proc_start "$proc" "$pid") || { echo unknown;return; }
        [ -n "$start" ] && [ -z "$found" ] || { echo unknown;return; }
        found="$pid:$start"
    done
    printf '%s\n' "${found:-none}"
}
# Read a single process snapshot, with identity for every descendant. A raced
# or reused child invalidates the sample, rather than attributing unrelated RAM.
tree_snapshot() {
    local proc="$1" root="$2" result
    result=$(awk -v root="$root" '
        {pid=$1;sub(/^.*\) /,"");if(pid!~/^[0-9]+$/||$2!~/^[0-9]+$/||$20!~/^[0-9]+$/||++n>4096){bad=1;next}
         p[pid]=$2;t[pid]=$12+$13+$14+$15;start[pid]=$20}
        END{
            if(bad || root !~ /^[0-9]+$/ || !(root in p)){print "unknown";exit}
            inside[root]=1
            for(pass=0;pass<n;pass++){changed=0;for(k in p)if(!(k in inside)&&p[k] in inside){inside[k]=1;changed=1}if(!changed)break}
            for(k in inside)ticks+=t[k]
            printf "%s:%s %.0f",root,start[root],ticks
            for(k in inside)printf " %s:%s",k,start[k]
            print ""
        }' "$proc"/[0-9]*/stat 2>/dev/null) || result=unknown
    printf '%s\n' "$result"
}
allocation_snapshot() {
    local root="$1" active="$2" spool="$3" require="$4" allocation
    if [ ! -e "$root" ];then
        if [ "$require" = yes ];then printf ',,\n';else printf '0,0,0\n';fi
    elif allocation=$(du -k "$root" 2>/dev/null);then
        printf '%s\n' "$allocation" | awk -v root="$root" -v active="$active" -v spool="$spool" -v require="$require" '
            $2==root{total=$1;found=1}$2==active{selected=$1;have_selected=1}$2==spool{queue=$1;have_queue=1}
            END{if(!found)print ",,";else printf "%s,%s,%s\n",(have_queue?queue:(require=="yes"?"":0)),(have_selected?selected:(require=="yes"?"":0)),total}'
    else printf ',,\n';fi
}
# end benchmark helper functions
umask 077
seconds=${1:-120};label=${2:-telemetry};protocol=${3:-v1}
state_root=${NICX_BENCH_STATE:-/tmp/nicx-telemetry}
case "$protocol" in v1)selected_state="$state_root";queue_path="$state_root/queue";;v2)selected_state="$state_root/v2";queue_path="$selected_state/spool";;native)selected_state="$state_root/native-v2/active";queue_path="$selected_state/spool";;*)echo "protocol must be v1, v2 or native" >&2;exit 1;;esac
case "$seconds" in ''|*[!0-9]*)echo 'duration must be 10..3600 seconds' >&2;exit 1;;esac
[ "$seconds" -ge 10 ] && [ "$seconds" -le 3600 ] || exit 1
case "$label" in ''|*[!a-zA-Z0-9_-]*)exit 1;;esac
printf '# label=%s; kernel=%s; hardware=%s; clock_ticks=%s; selected_protocol=%s\n' "$label" "$(uname -r)" "$(cat /tmp/sysinfo/model 2>/dev/null)" "$(getconf CLK_TCK 2>/dev/null || echo unknown)" "$protocol"
printf '# Tree ticks include reaped descendants; process exit races can affect samples. RSS sums shared pages; PSS is available only when every observed process reports it. Interface counters include other internet traffic.\n'
printf 'uptime_s,cpu_total_ticks,cpu_idle_ticks,mem_available_kb,agent_ticks,agent_rss_kb,queue_disk_kb,wan_device,wan_rx_bytes,wan_tx_bytes,usbwan_device,usbwan_rx_bytes,usbwan_tx_bytes,agent_identity,agent_pss_kb,agent_processes,selected_protocol,observed_protocol,selected_state_disk_kb,total_state_disk_kb\n'
stop=$(( $(cut -d . -f 1 /proc/uptime) + seconds ))
while :;do
    read -r uptime rest < /proc/uptime
    now=${uptime%%.*};[ "$now" -lt "$stop" ] || break
    cpu=$(awk '/^cpu /{t=0;for(i=2;i<=9;i++)t+=$i;printf "%.0f,%.0f",t,$5+$6;exit}' /proc/stat)
    mem=$(awk '/^MemAvailable:/{print $2}' /proc/meminfo)
    root_pid=''
    if [ -r "$state_root/lock/pid" ] && IFS= read -r observed_pid < "$state_root/lock/pid";then
        case "$observed_pid" in ''|*[!0-9]*);;*)root_pid=$observed_pid;;esac
    fi
    native_before=$(native_identity /proc)
    # A shell PID marker can remain after its process exits. A native daemon
    # and a live shell marker together are ambiguous; never label as stopped.
    if [ "$native_before" = unknown ];then
        tree=unknown
    elif [ "$native_before" != none ];then
        if [ -n "$root_pid" ] && [ -e "/proc/$root_pid/stat" ];then tree=unknown
        else root_pid=${native_before%:*};tree=$(tree_snapshot /proc "$root_pid");fi
    elif [ -n "$root_pid" ];then
        tree=$(tree_snapshot /proc "$root_pid")
    else tree="none 0";fi
    set -- $tree
    identity=${1:-unknown};ticks=${2:-};if [ "$#" -ge 2 ];then shift 2;else set --;fi
    rss=0;pss=0;count=0;rss_ok=1;pss_ok=1
    for member in "$@";do
        pid=${member%:*};start=${member#*:}
        count=$((count+1))
        r=$(awk '/^VmRSS:/{print $2;exit}' "/proc/$pid/status" 2>/dev/null)
        case "$r" in ''|*[!0-9]*)rss_ok=0;;*)rss=$((rss+r));;esac
        # Optional PSS only; never enable kernel features or read process memory.
        if [ -r "/proc/$pid/smaps_rollup" ];then
            v=$(awk '/^Pss:/{print $2;exit}' "/proc/$pid/smaps_rollup" 2>/dev/null)
            case "$v" in ''|*[!0-9]*)pss_ok=0;;*)pss=$((pss+v));;esac
        else pss_ok=0;fi
        [ "$(proc_start /proc "$pid")" = "$start" ] || identity=unknown
    done
    [ "$rss_ok" = 1 ] || rss=''
    [ "$pss_ok" = 1 ] || pss=''
    if [ "$identity" != none ] && [ "$identity" != unknown ];then
        current=$(proc_start /proc "$root_pid")
        [ "$identity" = "$root_pid:$current" ] || identity=unknown
    fi
    native_after=$(native_identity /proc)
    [ "$native_before" = "$native_after" ] || identity=unknown
    if [ "$native_before" != none ] && [ "$native_before" != unknown ];then
        [ "$identity" = "$native_before" ] || identity=unknown
    fi
    [ "$identity" != unknown ] || { ticks='';rss='';pss='';count=''; }
    observed=none
    if [ "$identity" = unknown ];then observed=unknown
    elif [ "$identity" != none ];then
        # Match the running script, not possibly stale status.json. Never
        # print raw command lines or credentials.
        if [ "$native_before" = "$identity" ];then observed=native
        elif tr '\000' '\n' < "/proc/$root_pid/cmdline" 2>/dev/null | grep -Fxq /usr/lib/nicx-telemetry/agent-v2.sh;then observed=v2
        elif tr '\000' '\n' < "/proc/$root_pid/cmdline" 2>/dev/null | grep -Fxq /usr/lib/nicx-telemetry/agent.sh;then observed=v1
        else observed=unknown;fi
        if [ "$observed" != "$protocol" ];then identity=unknown;ticks='';rss='';pss='';count='';fi
    fi
    process="$ticks,$rss"
    # A single complete du traversal measures allocated blocks for both
    # the active protocol's spool and the entire shared RAM namespace.
    # Failure or a raced traversal stays missing, not a fabricated zero.
    require=no
    if [ "$protocol" = native ] && [ "$observed" != none ];then require=yes;fi
    allocation=$(allocation_snapshot "$state_root" "$selected_state" "$queue_path" "$require")
    IFS=, read -r queue selected_kb total_kb <<EOF
$allocation
EOF
    printf '%s,%s,%s,%s,%s' "$uptime" "$cpu" "$mem" "$process" "$queue"
    for role in wan usbwan;do
        device=$(ubus call "network.interface.$role" status 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null)
        case "$device" in ''|*[!a-zA-Z0-9_.:-]*)printf ',,,';continue;;esac
        if [ -r "/sys/class/net/$device/statistics/rx_bytes" ];then
            read -r rx < "/sys/class/net/$device/statistics/rx_bytes"
            read -r tx < "/sys/class/net/$device/statistics/tx_bytes"
            printf ',%s,%s,%s' "$device" "$rx" "$tx"
        else printf ',,,';fi
    done
    printf ',%s,%s,%s,%s,%s,%s,%s\n' "$identity" "$pss" "$count" "$protocol" "$observed" "$selected_kb" "$total_kb";sleep 1
done
