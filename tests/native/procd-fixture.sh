#!/bin/sh
# Exercise the real init script with a private procd/UCI call recorder.
set -eu
. "${1:?init script}"
trace=
running=0 signal_rc=0
record() { trace="$trace$*;"; }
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
trace=; fixture_protocol=1; reload_service
case "$trace" in 'stop;open legacy;param command /usr/lib/nicx-telemetry/agent.sh;'*';close;') ;; *) exit 1;; esac
trace=; fixture_protocol=9
if reload_service; then exit 1; fi
[ "$trace" = 'stop;' ]
trace=; if start_service; then exit 1; fi
[ -z "$trace" ]
trace=; fixture_enabled=0; start_service
[ -z "$trace" ]
reload_service
[ "$trace" = 'stop;' ]
trace=; service_triggers
[ "$trace" = 'trigger nicx-telemetry;' ]
echo 'PASS procd instance selection, in-place reload, disable, transition, failure and trigger'
