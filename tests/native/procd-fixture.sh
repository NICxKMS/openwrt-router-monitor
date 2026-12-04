#!/bin/sh
# Exercise the real init script with a private procd/UCI call recorder.
set -eu
. "${1:?init script}"
trace=
diagnostics=0 channel_diagnostics=0
running=0 signal_rc=0
record() { trace="$trace$*;"; }
logger() {
    [ "$1" = -t ] && [ "$2" = nicx-telemetry ] || exit 1
    case "$3" in
        *"requires fresh V2 configuration"*"keep telemetry disabled"*) diagnostics=$((diagnostics+1));;
        *"Package channel or saved endpoint is incompatible"*"keep telemetry disabled"*) channel_diagnostics=$((channel_diagnostics+1));;
        *) exit 1;;
    esac
}
config_load() { [ "$1" = nicx-telemetry ]; }
procd_open_instance() { record "open $*"; }
procd_set_param() { record "param $*"; }
procd_close_instance() { record close; }
procd_add_reload_trigger() { record "trigger $*"; }
procd_running() { [ "$*" = 'nicx-telemetry native' ] && [ "$running" = 1 ]; }
procd_send_signal() { record "signal $*"; return "$signal_rc"; }
stop() { record stop; }
start() { start_service; }
# local variables in OpenWrt's config_get are assigned in the caller.
config_get_bool() { eval "$1=\$fixture_enabled"; }
config_get() {
    case "$3" in
        protocol_version) eval "$1=\$fixture_protocol";;
        endpoint) eval "$1=\$fixture_endpoint";;
        device_id) eval "$1=\$fixture_device";;
        *) exit 1;;
    esac
}
# Load the actual policy helper from this source tree; no production file
# reads, UCI writes or service execution in the fixture.
. "$(dirname "$1")/../../usr/lib/nicx-telemetry/channel.sh"
load_package_channel() { channel_parse_version "$fixture_version"; }
fixture_enabled=1 fixture_protocol=2 fixture_version=2.0.0_beta1-r1
fixture_endpoint=https://beta.router.nicx.me
fixture_device=11111111-1111-4111-8111-111111111111
start_service
case "$trace" in 'open native;param command /usr/lib/nicx-telemetry/nicx-daemon;'*';close;') ;; *) exit 1;; esac
case "$trace" in *'param file'*|*agent-v2.sh*) exit 1;; esac
trace=; running=1; reload_service
[ "$trace" = 'signal nicx-telemetry native HUP;' ]
trace=; signal_rc=1
if reload_service; then exit 1; fi
[ "$trace" = 'signal nicx-telemetry native HUP;' ]
trace=; running=0; signal_rc=0; reload_service
case "$trace" in 'stop;open native;'*) ;; *) exit 1;; esac
for fixture_protocol in 1 '' 9; do
    trace=; diagnostics=0; if reload_service; then exit 1; fi
    [ "$trace" = 'stop;' ] && [ "$diagnostics" = 1 ]
    trace=; diagnostics=0; if start_service; then exit 1; fi
    [ -z "$trace" ] && [ "$diagnostics" = 1 ]
done
fixture_protocol=2
for fixture_version in 2.0.0_alpha1-r1 2.0.1_beta2-r1; do
    trace=; start_service
    case "$trace" in 'open native;'*) ;; *) exit 1;; esac
done
for fixture_version in 2.0.0-r1 malformed; do
    trace=; channel_diagnostics=0
    if start_service; then exit 1; fi
    [ -z "$trace" ] && [ "$channel_diagnostics" = 1 ]
    trace=; channel_diagnostics=0
    if reload_service; then exit 1; fi
    [ "$trace" = 'stop;' ] && [ "$channel_diagnostics" = 1 ]
done
fixture_version=2.0.0-r1 fixture_endpoint=https://router.nicx.me
trace=; start_service
case "$trace" in 'open native;'*) ;; *) exit 1;; esac
trace=; diagnostics=0; fixture_enabled=0; start_service
[ -z "$trace" ]
reload_service
[ "$trace" = 'stop;' ] && [ "$diagnostics" = 0 ]
trace=; service_triggers
[ "$trace" = 'trigger nicx-telemetry;' ]
echo 'PASS procd native-only selection, in-place reload, disable, explicit diagnostic for refused legacy/absent/invalid protocol channel startup/reload guard and trigger'
