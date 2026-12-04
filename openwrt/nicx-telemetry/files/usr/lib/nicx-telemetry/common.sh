#!/bin/sh
# BusyBox ash. No eval, no remote executable/configurable commands.
umask 077
LIB=${NICX_LIB:-/usr/lib/nicx-telemetry}
STATE=${NICX_STATE:-/tmp/nicx-telemetry}
CONFIG_DIR=${NICX_CONFIG_DIR:-/etc/nicx-telemetry}
credential="$CONFIG_DIR/token"

load_privacy_salt() {
    local file="$CONFIG_DIR/privacy-salt" salt
    [ -f "$file" ] && [ ! -L "$file" ] && command -v sha256sum >/dev/null || return 1
    [ "$(stat -c '%a:%u' "$file")" = "600:$(id -u)" ] || return 1
    IFS= read -r salt < "$file" && [ "${#salt}" -eq 64 ] || return 1
    case "$salt" in *[!a-f0-9]*) return 1;; esac
    printf '%s' "$salt"
}

init_state_dirs() {
    [ ! -L "$STATE" ] || return 1
    mkdir -p "$STATE" "$STATE/queue" "$STATE/logs" || return 1
    [ "$(stat -c %u "$STATE")" = "$(id -u)" ] || return 1
    chmod 700 "$STATE" "$STATE/queue" "$STATE/logs"
}
init_state() {
    init_state_dirs || return 1
    [ -f "$STATE/sequence" ] || echo 0 > "$STATE/sequence" || return 1
    [ -f "$STATE/dropped" ] || echo 0 > "$STATE/dropped"
}
number() { case "$1" in ''|*[!0-9]*|0?*) return 1;; esac; [ "${#1}" -le 9 ]; }
# Keep a stable lock inode for snapshot publication and scope binding.
# Legacy publishers do not hold this flock. A dead recorded PID cannot
# establish that their descendants have stopped writing. Fail closed, with
# a distinct reason so startup can wait for a live publisher or report the
# need for an owner-approved reboot to clear abandoned volatile state.
snapshot_guard() {
    exec 7>> "$STATE/snapshot.guard" || return 1
    flock -n 7 || return 3
    if [ -d "$STATE/snapshot.lock" ];then flock -u 7;return 2;fi
}
agent_owner_alive() {
    local owner
    [ -r "$1/lock/pid" ] && IFS= read -r owner < "$1/lock/pid" &&
        number "$owner" && [ "$owner" -gt 0 ] && kill -0 "$owner" 2>/dev/null
}
clamp() { if number "$1" && [ "$1" -ge "$2" ] && [ "$1" -le "$3" ]; then echo "$1";else echo "$4";fi; }
uget() { uci -q get "nicx-telemetry.main.$1" 2>/dev/null; }
# Read-only configuration policy for V2 management. No settings conversion.
# Existing configured V2 devices can use their ordinary lifecycle; first
# configuration must be explicitly disabled.
v2_configuration_error() {
    if [ "$(uget protocol_version)" != 2 ];then
        printf '%s\n' v2_fresh_configuration_required
    elif [ -z "$(uget device_id)" ] && [ "$(uget enabled)" != 0 ];then
        printf '%s\n' v2_binding_requires_disabled
    fi
}
saved_log_consent() {
    local value section rc
    if value=$(uget logs_enabled);then [ "$value" = 1 ];return;fi
    section=$(uci -q show nicx-telemetry.main 2>/dev/null) || return 1
    printf '%s\n' "$section" | grep -qx 'nicx-telemetry.main=telemetry' || return 1
    printf '%s\n' "$section" | grep -q '^nicx-telemetry\.main\.logs_enabled='
    rc=$?;[ "$rc" = 1 ]
}
load_config() {
    enabled=$(uget enabled); endpoint=$(uget endpoint); device_id=$(uget device_id)
}
valid_endpoint() {
    # HTTPS origin only: no user info, path, query, IP literals, shell syntax or redirects.
    printf '%s\n' "$1" | awk 'NR!=1{exit 1} length($0)>253{exit 1} !/^https:\/\/[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z][a-zA-Z0-9.-]*$/{exit 1} /\.\.|localhost/{exit 1}'
}
valid_uuid() { printf '%s\n' "$1" | awk 'NR!=1{exit 1} length($0)!=36 || $0!~/^[0-9a-fA-F-]+$/ || substr($0,9,1)!="-" || substr($0,14,1)!="-" || substr($0,19,1)!="-" || substr($0,24,1)!="-"{exit 1}'; }
parse_json_file() {
    # jshn -r puts the entire JSON on argv, which could contain enrollment credentials.
    # -R reads a private file and also allows checking parser failure before eval in jshn.sh.
    jshn -R "$1" >/dev/null 2>&1 || return 1
    json_load_file "$1"
}
parse_json() {
    json_tmp=$(mktemp "$STATE/json.XXXXXX") || return 1
    printf '%s' "$1" > "$json_tmp"
    parse_json_file "$json_tmp";json_result=$?
    rm -f "$json_tmp"
    return "$json_result"
}
make_curl_config() {
    [ -f "$credential" ] && [ ! -L "$credential" ] || return 1
    [ "$(stat -c '%a:%u' "$credential")" = "600:$(id -u)" ] || return 1
    local secret bound_endpoint bound_device
    {
        IFS= read -r secret || return 1
        # Enrolled credentials are tied to the router identity confirmed by the Worker.
        IFS= read -r bound_endpoint && IFS= read -r bound_device || return 1
        [ -n "$bound_endpoint" ] && [ -n "$bound_device" ] &&
            [ "$bound_endpoint" = "$endpoint" ] && [ "$bound_device" = "$device_id" ] || return 1
    } < "$credential"
    # Token formats from Worker use hex or base64url. Fixed allowlist prevents curl config injection.
    case "$secret" in ''|*[!a-zA-Z0-9_-]*)unset secret;return 1;;esac
    [ "${#secret}" -ge 43 ] && [ "${#secret}" -le 128 ] || { unset secret;return 1; }
    printf 'header = "Authorization: Bearer %s"\n' "$secret" > "$1" && chmod 600 "$1"
}
# Ordinary UCI reads do not see the private transaction save directory,
# but they can see the default pending delta. Refuse an ambiguous view of
# the saved configuration rather than treating pending edits as committed.
# No state or configuration is changed by this policy check.
channel_rpc_error() {
    local pending saved saved_device saved_enabled
    if [ ! -r "$LIB/channel.sh" ];then
        printf '%s\n' v2_channel_metadata_unavailable;return
    fi
    . "$LIB/channel.sh"
    if ! channel_read_version "$LIB/version";then
        printf '%s\n' v2_channel_metadata_unavailable;return
    fi
    if ! pending=$(uci -q changes nicx-telemetry 2>/dev/null) || [ -n "$pending" ];then
        printf '%s\n' v2_channel_config_pending;return
    fi
    saved=$(uget endpoint);saved_device=$(uget device_id);saved_enabled=$(uget enabled)
    if ! pending=$(uci -q changes nicx-telemetry 2>/dev/null) || [ -n "$pending" ];then
        printf '%s\n' v2_channel_config_pending;return
    fi
    channel_request_error "$1" "$saved" "$saved_device" "$saved_enabled" "$2" "$3" "$4"
}
# Verify the fixed destination without credentials or inherited environment.
# The same native helper is used by the daemon's asynchronous identity gate.
channel_identity_ready() {
    local environment
    case "$1" in
        https://beta.router.nicx.me) environment=beta;;
        https://router.nicx.me) environment=production;;
        *) return 1;;
    esac
    # This read-only helper and its timeout watchdog must not retain
    # either RPC lock after the owning process exits.
    env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C timeout 15 "$LIB/nicx-http" --environment "$environment" 8>&- 9>&- >/dev/null 2>&1
}
# RPC management transport only. The native daemon uploads through its
# own asynchronous identity gate, not this synchronous helper.
https() {
    # Credentials reside in a private config file, never curl arguments.
    valid_endpoint "$endpoint" || return 1
    [ -z "$(channel_rpc_error "$rpc_method" "$endpoint" "$device_id" "$replace_device_id")" ] || return 1
    channel_identity_ready "$endpoint" || return 1
    [ -z "$(channel_rpc_error "$rpc_method" "$endpoint" "$device_id" "$replace_device_id")" ] || return 1
    exec curl --disable --silent --show-error --proto '=https' --tlsv1.2 --connect-timeout 8 --max-time 20 \
        --max-filesize 16384 --max-redirs 0 --proxy '' --noproxy '*' --config "$STATE/auth" \
        --header "Content-Type: ${transport_content_type:-application/json}" --output "$STATE/response" \
        --write-out '%{http_code}' "$@" 2> "$STATE/transport-error"
}
