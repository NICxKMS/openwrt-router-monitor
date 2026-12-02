# netifd runtime state, not policy routing decisions or reachability.
# Parse privately; only fixed fields, no addresses, routing rules or config.
routing_rows() (
    parse_json_file "$1" || exit 1
    json_get_type array_type interface
    [ "$array_type" = array ] && json_select interface || exit 1
    json_get_keys items
    for item in $items;do
        json_select "$item" || exit 1
        json_get_vars interface proto up pending available uptime l3_device
        # A configured default route reported by netifd is not proof that the
        # main routing table or any marked packet selects this interface.
        default4=-;default6=-
        json_get_type route_type route
        if [ "$route_type" = array ] && json_select route;then
            default4=0;default6=0
            json_get_keys route_items
            for route_item in $route_items;do
                json_select "$route_item" || exit 1
                json_get_vars target mask
                if [ "$mask" = 0 ];then
                    case "$target" in 0.0.0.0)default4=1;;::)default6=1;;esac
                fi
                json_select ..
            done
            json_select ..
        fi
        json_select ..
        case "$interface" in ''|.|..|*[!a-zA-Z0-9_.:-]*)continue;;esac
        [ "${#interface}" -le 32 ] || continue
        case "$proto" in static|dhcp|dhcpv6|pppoe|wireguard|wwan|qmi|mbim|ncm|3g|pptp|l2tp|6in4|6rd|dslite|none);;*)proto=other;;esac
        case "$l3_device" in ''|.|..|*[!a-zA-Z0-9_.:-]*)l3_device=-;;esac
        [ "${#l3_device}" -le 15 ] || l3_device=-
        # Only report uplink candidates and native WireGuard interfaces.
        # Arbitrary other logical names need not be exported.
        case "$interface" in wan|wan6|usbwan|usbwan6)priority=0;;*)
            if [ "$proto" = wireguard ];then priority=1;elif [ "$default4" = 1 ] || [ "$default6" = 1 ];then priority=2;else continue;fi;;
        esac
        case "$up" in 0|1);;*)up=-;;esac
        case "$pending" in 0|1);;*)pending=-;;esac
        case "$available" in 0|1);;*)available=-;;esac
        number "$uptime" && [ "$up" = 1 ] || uptime=-
        printf '%s %s %s %s %s %s %s %s %s %s\n' "$priority" "$interface" "$proto" "$up" "$pending" "$available" "$uptime" "$l3_device" "$default4" "$default6"
    done
)
collect_routing_status() (
    local work status=query_failed total priority name proto up pending available age dev default4 default6 wg_path wg_budget=4 wg_state peers ever never recent youngest now=0
    work=$(mktemp -d "$STATE/routing.XXXXXX") || return 1
    trap 'rm -rf "$work"' EXIT
    trap 'exit 1' INT TERM
    # Avoid unrestricted netifd dumps; no private raw data leaves this directory.
    if (ulimit -f 64; timeout -k 1 3 ubus call network.interface dump) > "$work/netifd" 2>/dev/null &&
       [ "$(wc -c < "$work/netifd")" -le 32768 ] &&
       routing_rows "$work/netifd" > "$work/rows";then
        status=observed
    else
        : > "$work/rows"
    fi
    rm -f "$work/netifd"
    total=$(wc -l < "$work/rows")
    LC_ALL=C sort -k1,1 -k2,2 "$work/rows" | head -n 12 > "$work/selected"
    wg_path=$(which wg 2>/dev/null)
    json_init;json_add_object routing_status;json_add_string status "$status";json_add_int total_interfaces "$total"
    json_add_array rows
    while read -r priority name proto up pending available age dev default4 default6;do
        json_add_object '';json_add_string interface "$name";json_add_string protocol "$proto"
        [ "$up" = - ] || json_add_boolean up "$up"
        [ "$pending" = - ] || json_add_boolean pending "$pending"
        [ "$available" = - ] || json_add_boolean available "$available"
        [ "$age" = - ] || json_add_int uptime_s "$age"
        [ "$dev" = - ] || json_add_string device "$dev"
        [ "$default4" = - ] || json_add_boolean default_ipv4 "$default4"
        [ "$default6" = - ] || json_add_boolean default_ipv6 "$default6"
        if [ "$proto" = wireguard ];then
            wg_state=unavailable
            if [ "$up" = 1 ] && [ "$dev" != - ] && [ "$dev" != all ] && [ "$dev" != interfaces ] && [ -n "$wg_path" ] && [ -x "$wg_path" ] && [ "$wg_budget" -gt 0 ];then
                wg_budget=$((wg_budget-1));wg_state=query_failed
                # Never use wg show dump (contains private keys), endpoints or allowed-ips.
                if (ulimit -f 32; LC_ALL=C timeout -k 1 2 "$wg_path" show "$dev" latest-handshakes) > "$work/wg" 2>/dev/null &&
                   [ "$(wc -c < "$work/wg")" -le 16384 ];then
                    clock_now;now=0
                    [ "$clock_synced" != true ] || now=$(date +%s)
                    if summary=$(awk -v now="$now" -f "$LIB/wg-handshakes.awk" "$work/wg");then
                        set -- $summary
                        if [ "$#" -eq 5 ];then
                            wg_state=observed
                            json_add_int peers "$1";json_add_int peers_ever_handshaken "$2";json_add_int peers_never_handshaken "$3"
                            [ "$4" = - ] || json_add_int peers_recent_handshake "$4"
                            [ "$5" = - ] || json_add_double youngest_handshake_age_s "$5"
                        fi
                    fi
                fi
                rm -f "$work/wg"
            fi
            json_add_string handshake_status "$wg_state"
        fi
        json_close_object
    done < "$work/selected"
    json_close_array;json_close_object;uptime_now;json_add_double routing_status_uptime_s "$uptime"
    json_dump > "$STATE/routing-status.new" && mv "$STATE/routing-status.new" "$STATE/routing-status.json" && : > "$STATE/routing-status.dirty"
)
