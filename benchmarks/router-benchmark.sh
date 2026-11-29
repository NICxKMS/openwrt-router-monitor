#!/bin/sh
# Read-only measurement. Run manually on the actual router, once stopped, once running.
# sh router-benchmark.sh 120 baseline > /tmp/baseline.csv
# sh router-benchmark.sh 120 telemetry > /tmp/telemetry.csv
umask 077
seconds=${1:-120};label=${2:-telemetry}
case "$seconds" in ''|*[!0-9]*)echo 'duration must be 10..3600 seconds' >&2;exit 1;;esac
[ "$seconds" -ge 10 ] && [ "$seconds" -le 3600 ] || exit 1
case "$label" in ''|*[!a-zA-Z0-9_-]*)exit 1;;esac
printf '# label=%s; kernel=%s; hardware=%s; clock_ticks=%s\n' "$label" "$(uname -r)" "$(cat /tmp/sysinfo/model 2>/dev/null)" "$(getconf CLK_TCK 2>/dev/null || echo unknown)"
printf '# Tree ticks include reaped descendants; process exit races can affect samples. RSS sums shared pages; PSS is available only when every observed process reports it. Interface counters include other internet traffic.\n'
printf 'uptime_s,cpu_total_ticks,cpu_idle_ticks,mem_available_kb,agent_ticks,agent_rss_kb,queue_disk_kb,wan_device,wan_rx_bytes,wan_tx_bytes,usbwan_device,usbwan_rx_bytes,usbwan_tx_bytes,agent_identity,agent_pss_kb,agent_processes\n'
stop=$(( $(cut -d . -f 1 /proc/uptime) + seconds ))
while :;do
    read -r uptime rest < /proc/uptime
    now=${uptime%%.*};[ "$now" -lt "$stop" ] || break
    cpu=$(awk '/^cpu /{t=0;for(i=2;i<=9;i++)t+=$i;printf "%.0f,%.0f",t,$5+$6;exit}' /proc/stat)
    mem=$(awk '/^MemAvailable:/{print $2}' /proc/meminfo)
    root_pid=''
    if [ -r /tmp/nicx-telemetry/lock/pid ] && IFS= read -r observed_pid < /tmp/nicx-telemetry/lock/pid;then
        case "$observed_pid" in ''|*[!0-9]*);;*)root_pid=$observed_pid;;esac
    fi
    # Read each stat once; include reaped child CPU without assuming page size.
    # A live child is not counted in its parent's cutime/cstime until reaped.
    tree="none 0"
    if [ -n "$root_pid" ];then
    tree=$(awk -v root="$root_pid" '
        {pid=$1;sub(/^.*\) /,"");p[pid]=$2;t[pid]=$12+$13+$14+$15;start[pid]=$20;n++}
        END{
            if(root !~ /^[0-9]+$/ || !(root in p)){print "unknown";exit}
            inside[root]=1
            # Iterate to closure, bounded by the number of processes observed.
            for(pass=0;pass<n;pass++){changed=0;for(k in p)if(!(k in inside)&&p[k] in inside){inside[k]=1;changed=1}if(!changed)break}
            for(k in inside)ticks+=t[k]
            printf "%s:%s %.0f",root,start[root],ticks
            for(k in inside)printf " %s",k
            print ""
        }' /proc/[0-9]*/stat 2>/dev/null) || tree='unknown'
    fi
    set -- $tree
    identity=${1:-unknown};ticks=${2:-};if [ "$#" -ge 2 ];then shift 2;else set --;fi
    rss=0;pss=0;count=0;rss_ok=1;pss_ok=1
    for pid in "$@";do
        count=$((count+1))
        r=$(awk '/^VmRSS:/{print $2;exit}' "/proc/$pid/status" 2>/dev/null)
        case "$r" in ''|*[!0-9]*)rss_ok=0;;*)rss=$((rss+r));;esac
        # Optional PSS only; never enable kernel features or read process memory.
        if [ -r "/proc/$pid/smaps_rollup" ];then
            v=$(awk '/^Pss:/{print $2;exit}' "/proc/$pid/smaps_rollup" 2>/dev/null)
            case "$v" in ''|*[!0-9]*)pss_ok=0;;*)pss=$((pss+v));;esac
        else pss_ok=0;fi
    done
    [ "$rss_ok" = 1 ] || rss=''
    [ "$pss_ok" = 1 ] || pss=''
    if [ "$identity" != none ] && [ "$identity" != unknown ];then
        current=$(awk '{sub(/^.*\) /,"");print $20}' "/proc/$root_pid/stat" 2>/dev/null)
        [ "$identity" = "$root_pid:$current" ] || identity=unknown
    fi
    [ "$identity" != unknown ] || { ticks='';rss='';pss='';count=''; }
    process="$ticks,$rss"
    queue=$(du -sk /tmp/nicx-telemetry/queue 2>/dev/null | awk '{print $1}')
    printf '%s,%s,%s,%s,%s' "$uptime" "$cpu" "$mem" "$process" "${queue:-0}"
    for role in wan usbwan;do
        device=$(ubus call "network.interface.$role" status 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null)
        case "$device" in ''|*[!a-zA-Z0-9_.:-]*)printf ',,,';continue;;esac
        if [ -r "/sys/class/net/$device/statistics/rx_bytes" ];then
            read -r rx < "/sys/class/net/$device/statistics/rx_bytes"
            read -r tx < "/sys/class/net/$device/statistics/tx_bytes"
            printf ',%s,%s,%s' "$device" "$rx" "$tx"
        else printf ',,,';fi
    done
    printf ',%s,%s,%s\n' "$identity" "$pss" "$count";sleep 1
done
