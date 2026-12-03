#!/bin/bash
# Private local ubus fixture only. The collector uses the signed root,
# the mock daemon may use an explicitly supplied staged dependency.
set -euo pipefail
: "${NICX_QEMU:?}" "${NICX_TARGET_ROOT:?}" "${NICX_TARGET_UBUSD:?}" "${NICX_TARGET_UBUSD_LIBDIR:?}"
bin=${1:?target discovery-test binary}
if [[ $(id -u) != 0 && ${NICX_FIXTURE_USERNS:-} != 1 ]]; then
  exec unshare -Ur env NICX_FIXTURE_USERNS=1 bash "$0" "$@"
fi
t=$(mktemp -d /tmp/nicx-discovery-fixture.XXXXXX)
daemon= server=
cleanup(){
  if [[ -n $server ]];then kill "$server" 2>/dev/null || :;wait "$server" 2>/dev/null || :;fi
  if [[ -n $daemon ]];then kill "$daemon" 2>/dev/null || :;wait "$daemon" 2>/dev/null || :;fi
  rm -rf -- "$t"
}
trap cleanup EXIT
mkdir "$t/acl" "$t/net" "$t/lib"
# Do not modify the signed runtime root or use staged libraries to test
# the collector. Only ubusd's extra dependency is copied.
cp "$NICX_TARGET_UBUSD_LIBDIR/libblobmsg_json.so.20261103" "$t/lib/"
for n in eth0 usb0;do
  mkdir -p "$t/net/$n/statistics"
  [[ $n == eth0 ]] && id=1 || id=2
  printf '%s\n' "$id" > "$t/net/$n/ifindex"
  printf '%s\n' "$id" > "$t/net/$n/iflink"
  printf '0\n' > "$t/net/$n/carrier_changes"
  printf '9007199254740993\n' > "$t/net/$n/statistics/rx_bytes"
  printf '0\n' > "$t/net/$n/statistics/tx_bytes"
done
em=("$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH=/lib:/usr/lib)
"$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH="$t/lib:/lib:/usr/lib" "$NICX_TARGET_UBUSD" -A "$t/acl" -s "$t/bus" > "$t/daemon.log" 2>&1 &
daemon=$!
for i in $(seq 1 100);do [[ -S $t/bus ]] && break; sleep .02;done
[[ -S $t/bus ]] || { cat "$t/daemon.log";exit 1; }
if [[ $# == 3 ]];then mode=slow-server;fi
"${em[@]}" "$bin" "${mode:-server}" "$t/bus" "$t/ready" > "$t/server.log" 2>&1 &
server=$!
for i in $(seq 1 100);do [[ -f $t/ready ]] && break; sleep .02;done
[[ -f $t/ready ]] || { cat "$t/server.log";exit 1; }
if [[ $# == 3 ]];then
  timeout 15 "${em[@]}" "$2" "$3" "$t/bus" "$t/net"
else
  timeout 10 "${em[@]}" "$bin" client "$t/bus" "$t/net"
fi
