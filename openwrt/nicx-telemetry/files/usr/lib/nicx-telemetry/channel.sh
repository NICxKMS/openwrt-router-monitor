#!/bin/sh
# Package channel policy: read-only, no credentials, no network, no UCI writes.
# Canonical V2 version; no arbitrary origins or version fallback.
channel_number() {
    case "$1" in ''|*[!0-9]*|0?*) return 1;;esac
    [ "${#1}" -le 9 ]
}
channel_parse_version() {
    release_channel=unknown target_environment=unknown expected_origin=
    local rest minor patch suffix stage digits
    case "$1" in 2.*) rest=${1#2.};;*) return 1;;esac
    minor=${rest%%.*}
    channel_number "$minor" || return 1
    [ "$minor" != "$rest" ] || return 1
    rest=${rest#*.}
    patch=${rest%%[_-]*}
    channel_number "$patch" || return 1
    suffix=${rest#"$patch"}
    case "$suffix" in
        -r1) release_channel=stable;;
        _alpha*-r1|_beta*-r1)
            suffix=${suffix#_}
            case "$suffix" in
                alpha*) stage=alpha;digits=${suffix#alpha};;
                beta*) stage=beta;digits=${suffix#beta};;
            esac
            digits=${digits%-r1}
            channel_number "$digits" || return 1
            [ "$stage" != beta ] || [ "$digits" != 0 ] || return 1
            release_channel=$stage
            ;;
        *) return 1;;
    esac
    if [ "$release_channel" = stable ];then
        target_environment=production expected_origin=https://router.nicx.me
    else
        target_environment=beta expected_origin=https://beta.router.nicx.me
    fi
}

# Only the signed-package installed metadata is authoritative, not UCI.
# init/rpcd run as root; require their effective ownership, exact mode and link count.
# The explicit path argument is used by the pure local file fixture.
channel_read_version() {
    release_channel=unknown target_environment=unknown expected_origin=
    local path=$1 version size meta
    [ -f "$path" ] && [ ! -L "$path" ] || return 1
    meta=$(stat -c '%u:%a:%h:%s' "$path" 2>/dev/null) || return 1
    case "$meta" in "$(id -u)":644:1:*) size=${meta##*:};;*) return 1;;esac
    case "$size" in ''|*[!0-9]*) return 1;;esac
    [ "$size" -gt 0 ] && [ "$size" -le 64 ] || return 1
    IFS= read -r version < "$path" || return 1
    [ "$size" -eq "$((${#version}+1))" ] || return 1
    channel_parse_version "$version"
}

channel_installed() {
    channel_read_version /usr/lib/nicx-telemetry/version
}

# No inference about the actual credential, migrated data or upload readiness.
# Inputs are the committed local configuration; never alter any of them here.
channel_config_state() {
    if [ -z "$expected_origin" ];then
        printf '%s\n' unknown
    elif [ "$1" != 2 ] || { [ "$2" != 0 ] && [ "$2" != 1 ]; };then
        printf '%s\n' invalid_config
    elif [ -n "$3" ] && [ "$3" != "$expected_origin" ];then
        printf '%s\n' switch_required
    elif [ -z "$3" ] || [ -z "$4" ];then
        if [ "$2" = 0 ];then printf '%s\n' needs_binding
        else printf '%s\n' invalid_config;fi
    else
        printf '%s\n' configured
    fi
}

# Local policy only. The existing native scope and credential verification
# still apply. An explicit disabled same-device bind is the only operation
# that may select the other canonical destination; it cannot retire a
# source scope. The operator must reconcile source data before that bind.
channel_request_error() {
    local method=$1 saved=$2 saved_device=$3 enabled=$4 requested=$5 requested_device=$6 replacement=$7
    if [ -z "$expected_origin" ];then
        printf '%s\n' v2_channel_metadata_unavailable
    elif [ "$requested" != "$expected_origin" ];then
        printf '%s\n' v2_channel_origin_mismatch
    elif [ -n "$saved" ] && [ "$saved" != "$expected_origin" ];then
        case "$saved" in
            https://beta.router.nicx.me|https://router.nicx.me)
                [ "$method" = bind_v2 ] && [ "$enabled" = 0 ] &&
                    [ -n "$saved_device" ] && [ "$requested_device" = "$saved_device" ] &&
                    [ -z "$replacement" ] && return 0
                ;;
        esac
        printf '%s\n' v2_channel_switch_required
    elif [ -z "$saved" ] && [ "$enabled" != 0 ];then
        printf '%s\n' v2_channel_switch_required
    fi
}
