# Explicit local RPC only. No automatic polling, mounting, or writing debugfs.
collect_qualcomm_snapshot() (
    local kind="$1" root="${2:-/sys/kernel/debug/ppe}" files parser path name result sep='' work size parsed started used=0
    case "$kind" in
        edma)files='rx_ring_stats tx_ring_stats err_stats';parser=edma-snapshot.awk;root="$root/edma/stats";;
        ppe)files='bm parse port_rx vlan_rx l2_forward cpu_code vlan_tx port_tx qm';parser=ppe-snapshot.awk;;
        *)return 2;;
    esac
    work=$(mktemp -d "$STATE/qualcomm.XXXXXX") || return 1
    trap 'rm -rf "$work"' EXIT
    trap 'exit 1' INT TERM
    uptime_now
    started=${uptime%%.*}
    printf '{"started_uptime_s":%s,"sources":{' "$uptime"
    for name in $files;do
        path="$root/$name"
        result='{"status":"unavailable","rows":[]}'
        uptime_now
        if [ "$(( ${uptime%%.*} - started ))" -ge 8 ];then
            result='{"status":"deadline_exceeded","rows":[]}'
        elif [ -r "$path" ];then
            # Bound even a dense table. Failed or truncated reads are not parsed.
            result='{"status":"read_failed_or_oversize","rows":[]}'
            if (ulimit -f 32; LC_ALL=C timeout -k 1 2 cat "$path") > "$work/raw" 2>/dev/null;then
                size=$(wc -c < "$work/raw")
                if [ "$size" -le 16384 ];then
                    parsed=$(LC_ALL=C awk -v source="$name" -f "$LIB/$parser" "$work/raw") && [ -n "$parsed" ] && result=$parsed
                fi
            fi
        fi
        # Reserve space for every remaining source and the enclosing JSON.
        if [ "$((used + ${#result}))" -gt 11000 ];then
            result='{"status":"report_budget_exceeded","rows":[]}'
        fi
        used=$((used + ${#result} + ${#name} + 4))
        printf '%s"%s":%s' "$sep" "$name" "$result";sep=,
    done
    uptime_now
    printf '},"finished_uptime_s":%s}\n' "$uptime"
)
