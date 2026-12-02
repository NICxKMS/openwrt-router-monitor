#!/bin/bash
# Private test bus only. Never use the system logd socket.
set -euo pipefail
: "${NICX_QEMU:?}" "${NICX_TARGET_ROOT:?}" "${NICX_TARGET_UBUSD:?}" "${NICX_TARGET_UBUSD_LIBDIR:?}"
bin=${1:?target fixture}
if [[ $(id -u) != 0 && ${NICX_FIXTURE_USERNS:-} != 1 ]]; then
    exec unshare -Ur env NICX_FIXTURE_USERNS=1 bash "$0" "$bin"
fi
t=$(mktemp -d /tmp/nicx-log-fixture.XXXXXX)
daemon= server=
cleanup(){
    if [[ -n $server ]];then kill "$server" 2>/dev/null || :;wait "$server" 2>/dev/null || :;fi
    if [[ -n $daemon ]];then kill "$daemon" 2>/dev/null || :;wait "$daemon" 2>/dev/null || :;fi
    rm -rf -- "$t"
}
trap cleanup EXIT
mkdir "$t/acl" "$t/lib"
cp "$NICX_TARGET_UBUSD_LIBDIR/libblobmsg_json.so.20261103" "$t/lib/"
em=("$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH=/lib:/usr/lib)
"$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH="$t/lib:/lib:/usr/lib" "$NICX_TARGET_UBUSD" -A "$t/acl" -s "$t/bus" >"$t/daemon.log" 2>&1 &
daemon=$!
for i in $(seq 1 100);do [[ -S $t/bus ]]&&break;sleep .02;done
[[ -S $t/bus ]]||{ cat "$t/daemon.log";exit 1;}
"${em[@]}" "$bin" server "$t/bus" "$t/ready" >"$t/server.log" 2>&1 &
server=$!
for i in $(seq 1 100);do [[ -f $t/ready ]]&&break;sleep .02;done
[[ -f $t/ready ]]||{ cat "$t/server.log";exit 1;}
rc=0
timeout 5 "${em[@]}" "$bin" feed "$t/bus" >"$t/rows" || rc=$?
[[ $rc == 1 ]]||{ echo "unexpected feed exit $rc";cat "$t/server.log";exit 1;}
"${em[@]}" "$bin" check "$t/rows"
