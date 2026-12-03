#!/bin/sh
# Exercise the real init script with a private procd/UCI call recorder.
set -eu
. "${1:?init script}"
trace=
diagnostics=0
running=0 signal_rc=0
record() { trace="$trace$*;"; }
logger() {
    [ "$1" = -t ] && [ "$2" = nicx-telemetry ] || exit 1
    case "$3" in *"requires fresh V2 configuration"*"keep telemetry disabled"*) ;; *) exit 1;; esac
    diagnostics=$((diagnostics+1))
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
config_get() { eval "$1=\$fixture_protocol"; }
fixture_enabled=1 fixture_protocol=2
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
trace=; diagnostics=0; fixture_enabled=0; start_service
[ -z "$trace" ]
reload_service
[ "$trace" = 'stop;' ] && [ "$diagnostics" = 0 ]
trace=; service_triggers
[ "$trace" = 'trigger nicx-telemetry;' ]
echo 'PASS procd native-only selection, in-place reload, disable, explicit diagnostic for refused legacy/absent/invalid protocol and trigger'
